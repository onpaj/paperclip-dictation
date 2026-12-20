/**
 * The worker's action handlers: settings, status, feed, finish and cancel.
 * They validate params, refresh the cached config (on settings, status and the
 * seq 0 feed; other calls use the cached one), and turn errors into
 * `{ error: code }` answers. Logs carry codes and messages, never audio or text.
 */
import { clientSettings, resolveConfig } from './config.js';
import { isDictationError } from '../shared/errors.js';

export const MAX_SESSION_ID_LENGTH = 64;
export const MAX_AUDIO_CHARS = 64 * 1024;

/** @typedef {import('./config.js').Config} Config */
/** @typedef {import('./sessions.js').Logger} Logger */
/**
 * @typedef {object} ConfigSource
 * @property {() => Config} current the config from the last refresh (defaults before the first)
 * @property {() => Promise<Config>} refresh reads the host config again
 */
/**
 * @typedef {object} HandlerDeps
 * @property {ConfigSource} config
 * @property {{ readonly status: import('./models.js').ModelStatus }} models
 * @property {{ retryIfFailed(): void }} keeper restarts a failed model download
 * @property {Pick<import('./sessions.js').SessionManager, 'feed' | 'finish' | 'cancel'>} sessions
 * @property {Logger} logger
 */

/**
 * Caches the resolved config so synchronous readers (recognizer, sessions) see
 * the value of the latest action. A failing read gives defaults, logged once.
 * @param {{ read: () => Promise<unknown>, logger: Logger }} options
 * @returns {ConfigSource}
 */
export function createConfigSource({ read, logger }) {
  let latest = resolveConfig(undefined);
  let hasLoggedFailure = false;
  const loggedShortcuts = new Set();
  /** @param {Config} config */
  const logInvalidShortcut = ({ invalidShortcut }) => {
    if (invalidShortcut === null || loggedShortcuts.has(invalidShortcut)) return;
    loggedShortcuts.add(invalidShortcut);
    logger.warn('dictation shortcut setting is not a valid shortcut; using the default', { code: 'invalid-shortcut' });
  };
  return {
    current: () => latest,
    async refresh() {
      try {
        latest = resolveConfig(await read());
        logInvalidShortcut(latest);
      } catch (error) {
        latest = resolveConfig(undefined);
        if (!hasLoggedFailure) {
          hasLoggedFailure = true;
          logger.warn('dictation config could not be read; using defaults', { message: error?.message });
        }
      }
      return latest;
    },
  };
}

const isRecord = (value) => value !== null && typeof value === 'object';
const isCount = (value) => Number.isInteger(value) && value >= 0;
const isSessionId = (value) => typeof value === 'string' && value.length > 0 && value.length <= MAX_SESSION_ID_LENGTH;
const isAudio = (value) => isRecord(value) && typeof value.value === 'string' && value.value.length <= MAX_AUDIO_CHARS;

/** Param checks per action; each returns the params to pass on, or null when invalid. */
const VALIDATORS = {
  feed: (params) =>
    isRecord(params) && isSessionId(params.sessionId) && isCount(params.seq) && isAudio(params.audio)
      ? { sessionId: params.sessionId, seq: params.seq, audio: { value: params.audio.value } }
      : null,
  finish: (params) =>
    isRecord(params) && isSessionId(params.sessionId) && isCount(params.chunks)
      ? { sessionId: params.sessionId, chunks: params.chunks }
      : null,
  cancel: (params) => (isRecord(params) && isSessionId(params.sessionId) ? { sessionId: params.sessionId } : null),
};

const BAD_REQUEST = Object.freeze({ error: 'bad-request' });

/**
 * @param {HandlerDeps} deps
 * @returns {Record<'settings' | 'status' | 'feed' | 'finish' | 'cancel', (params: unknown) => Promise<object>>}
 */
export function createHandlers({ config, models, keeper, sessions, logger }) {
  /** @param {string} action @param {unknown} error */
  const toAnswer = (action, error) => {
    if (isDictationError(error)) {
      const code = /** @type {any} */ (error).code;
      return code === 'model-downloading' ? { error: code, percent: models.status.percent } : { error: code };
    }
    logger.error('dictation action failed', { action, code: error?.code ?? error?.name, message: error?.message });
    return { ...BAD_REQUEST };
  };

  /**
   * Wraps a handler body: validate, refresh config when asked, run, map errors.
   * @param {string} action
   * @param {(params: any) => Promise<object> | object} run
   * @param {(params: any) => boolean} [shouldRefresh] whether this call reads the host config again
   */
  const handler = (action, run, shouldRefresh = () => false) => async (params) => {
    const validate = VALIDATORS[action];
    const checked = validate ? validate(params) : params;
    if (validate && checked === null) {
      logger.warn('dictation action rejected', { action, code: 'bad-request' });
      return { ...BAD_REQUEST };
    }
    if (shouldRefresh(checked)) await config.refresh();
    try {
      return await run(checked);
    } catch (error) {
      return toAnswer(action, error);
    }
  };

  const always = () => true;

  return {
    settings: handler('settings', () => clientSettings(config.current()), always),
    status: handler(
      'status',
      () => {
        keeper.retryIfFailed();
        const { state, percent } = models.status;
        return { state, percent };
      },
      always,
    ),
    feed: handler(
      'feed',
      (params) => {
        keeper.retryIfFailed();
        return sessions.feed(params);
      },
      (params) => params.seq === 0,
    ),
    finish: handler('finish', (params) => sessions.finish(params)),
    cancel: handler('cancel', (params) => {
      sessions.cancel(params);
      return {};
    }),
  };
}
