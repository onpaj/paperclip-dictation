/**
 * One shared Parakeet model (speech to text) and one shared Silero model
 * (voice activity), loaded on first use and unloaded when idle. Decodes run
 * one at a time, in arrival order.
 */
import { TranscribeModel } from 'transcribe-cpp';
import { DictationError } from '../shared/errors.js';
import { disposeSafely } from './dispose.js';

const MS_PER_MINUTE = 60_000;
const VAD_SESSION_THREADS = 1;
const AUTO_LANGUAGE = 'auto';
const SILENT_LOGGER = Object.freeze({ warn() {} });

/** @typedef {import('./config.js').Config} Config */
/** @typedef {import('./models.js').ModelStore} ModelStore */
/**
 * @typedef {object} VadStream what a session gets: a Silero stream it must dispose when it ends
 * @property {(pcm: Float32Array) => Promise<{ probs: number[] }>} streamFeed
 * @property {() => Promise<{ probs: number[] }>} streamFlush
 * @property {() => void} dispose
 */

export class Recognizer {
  #models;
  #config;
  #load;
  #now;
  #logger;

  /** @type {Promise<{ parakeet: string, vad: string }> | null} */
  #paths = null;
  /** @type {{ model: any, session: any, threads: number } | null} */
  #asr = null;
  /** @type {Promise<any> | null} */
  #vadModel = null;
  /** The Silero model once loaded, so unloading can dispose it at once. */
  #vadLoaded = null;
  /** Open VAD sessions and decodes not yet answered; the models stay loaded while above 0. */
  #users = 0;
  #queue = Promise.resolve();
  #lastCall = 0;
  /** @type {ReturnType<typeof setTimeout> | null} */
  #idleTimer = null;

  /**
   * @param {{
   *   models: Pick<ModelStore, 'ensure' | 'status'>,
   *   config: () => Config,
   *   load?: (path: string, options?: object) => Promise<any>,
   *   now?: () => number,
   *   logger?: import('./dispose.js').WarnLogger,
   * }} options
   */
  constructor({
    models, config, load = (path, options) => TranscribeModel.load(path, options), now = Date.now, logger = SILENT_LOGGER,
  }) {
    this.#models = models;
    this.#config = config;
    this.#load = load;
    this.#now = now;
    this.#logger = logger;
  }

  /**
   * Opens a Silero stream for one dictation session.
   * @returns {Promise<{ vad: VadStream, frameSamples: number }>}
   * @throws {DictationError} model-downloading, model-failed
   */
  async createVad() {
    this.#acquire();
    try {
      const model = await this.#loadVadModel();
      const session = model.createVadSession({ nThreads: VAD_SESSION_THREADS });
      return { vad: this.#releasedOnDispose(session), frameSamples: model.vadInfo.frameSamples };
    } catch (error) {
      this.#release();
      throw error;
    }
  }

  /**
   * Decodes one phrase after every earlier call has finished.
   * @param {Float32Array} pcm 16 kHz mono samples
   * @param {{ signal?: AbortSignal }} [options] an aborted signal skips the decode if it has not started
   * @returns {Promise<string>}
   */
  transcribe(pcm, { signal } = {}) {
    this.#acquire();
    const run = this.#queue.then(() => {
      signal?.throwIfAborted();
      return this.#decode(pcm);
    });
    this.#queue = run.catch(() => {});
    return run.finally(() => this.#release());
  }

  /** Unloads both models now (worker shutdown). */
  dispose() {
    this.#clearIdleTimer();
    this.#unload();
  }

  /** @param {Float32Array} pcm */
  async #decode(pcm) {
    const { threads, language } = this.#config();
    const asr = await this.#asrFor(threads);
    const options = language === AUTO_LANGUAGE ? {} : { language };
    const { text } = await asr.session.run(pcm, options);
    return text.trim();
  }

  /** @param {number} threads */
  async #asrFor(threads) {
    if (this.#asr && this.#asr.threads !== threads) this.#unloadAsr();
    if (this.#asr) return this.#asr;
    const { parakeet } = await this.#readyPaths();
    const model = await this.#load(parakeet);
    try {
      this.#asr = { model, session: model.createSession({ nThreads: threads }), threads };
    } catch (error) {
      disposeSafely(model, this.#logger);
      throw error;
    }
    return this.#asr;
  }

  #loadVadModel() {
    if (!this.#vadModel) {
      this.#vadModel = this.#readyPaths()
        .then(({ vad }) => this.#load(vad, { backend: 'cpu' }))
        .then((model) => {
          this.#vadLoaded = model;
          return model;
        })
        .catch((error) => {
          this.#vadModel = null;
          throw error;
        });
    }
    return this.#vadModel;
  }

  /** Model file paths, once the download is complete. */
  #readyPaths() {
    const { state } = this.#models.status;
    if (!this.#paths && state === 'error') return Promise.reject(new DictationError('model-failed'));
    if (!this.#paths && state !== 'ready') return Promise.reject(new DictationError('model-downloading'));
    if (!this.#paths) {
      this.#paths = this.#models.ensure().catch(() => {
        this.#paths = null;
        throw new DictationError('model-failed');
      });
    }
    return this.#paths;
  }

  /** @param {any} session */
  #releasedOnDispose(session) {
    let isOpen = true;
    return {
      streamFeed: (pcm) => session.streamFeed(pcm),
      streamFlush: () => session.streamFlush(),
      dispose: () => {
        if (!isOpen) return;
        isOpen = false;
        try {
          disposeSafely(session, this.#logger);
        } finally {
          this.#release();
        }
      },
    };
  }

  #acquire() {
    this.#users += 1;
    this.#lastCall = this.#now();
    this.#clearIdleTimer();
  }

  #release() {
    this.#users -= 1;
    this.#lastCall = this.#now();
    if (this.#users === 0) this.#scheduleUnload();
  }

  #scheduleUnload() {
    this.#clearIdleTimer();
    const keepMs = this.#config().keepLoadedMinutes * MS_PER_MINUTE;
    const remaining = Math.max(0, this.#lastCall + keepMs - this.#now());
    this.#idleTimer = setTimeout(() => {
      this.#idleTimer = null;
      if (this.#users > 0) return;
      if (this.#now() - this.#lastCall < this.#config().keepLoadedMinutes * MS_PER_MINUTE) {
        this.#scheduleUnload();
        return;
      }
      this.#unload();
    }, remaining);
    this.#idleTimer.unref?.();
  }

  #clearIdleTimer() {
    if (this.#idleTimer) clearTimeout(this.#idleTimer);
    this.#idleTimer = null;
  }

  #unload() {
    this.#unloadAsr();
    const vadModel = this.#vadLoaded;
    this.#vadModel = null;
    this.#vadLoaded = null;
    disposeSafely(vadModel, this.#logger);
  }

  #unloadAsr() {
    if (!this.#asr) return;
    const { model, session } = this.#asr;
    this.#asr = null;
    disposeSafely(session, this.#logger);
    disposeSafely(model, this.#logger);
  }
}
