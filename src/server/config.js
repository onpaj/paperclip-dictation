import { parseTerms } from './text.js';

/** @typedef {import('./text.js').Term} Term */
/**
 * @typedef {object} Config
 * @property {string} shortcut
 * @property {'auto'|'toggle'|'hold'} shortcutMode
 * @property {number} stopAfterSilenceSeconds
 * @property {string} language
 * @property {number} threads
 * @property {number} keepLoadedMinutes
 * @property {boolean} removeFillers
 * @property {Term[]} terms
 */

export const SHORTCUT_MODES = ['auto', 'toggle', 'hold'];

export const LANGUAGES = [
  'auto',
  ...'bg hr cs da nl en et fi fr de el hu it lv lt mt pl pt ro sk sl es sv ru uk'.split(' '),
];

export const DEFAULTS = Object.freeze({
  shortcut: 'Ctrl+Shift+Space',
  shortcutMode: 'auto',
  stopAfterSilenceSeconds: 60,
  language: 'auto',
  threads: 4,
  keepLoadedMinutes: 15,
  removeFillers: true,
});

export const LIMITS = Object.freeze({
  stopAfterSilenceSeconds: { min: 0, max: 600 },
  threads: { min: 1, max: 16 },
  keepLoadedMinutes: { min: 0, max: 1440 },
});

/** Below the range or not a number: default. Above the range: the maximum. */
function resolveNumber(value, key) {
  const { min, max } = LIMITS[key];
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min) return DEFAULTS[key];
  return Math.min(Math.round(value), max);
}

function resolveEnum(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback;
}

/**
 * Turns raw plugin settings (possibly missing or partial) into a typed Config.
 * @param {unknown} raw
 * @returns {Config}
 */
export function resolveConfig(raw) {
  const source = raw !== null && typeof raw === 'object' ? /** @type {Record<string, unknown>} */ (raw) : {};
  const shortcut = typeof source.shortcut === 'string' ? source.shortcut.trim() : '';
  return {
    shortcut: shortcut || DEFAULTS.shortcut,
    shortcutMode: resolveEnum(source.shortcutMode, SHORTCUT_MODES, DEFAULTS.shortcutMode),
    stopAfterSilenceSeconds: resolveNumber(source.stopAfterSilenceSeconds, 'stopAfterSilenceSeconds'),
    language: resolveEnum(source.language, LANGUAGES, DEFAULTS.language),
    threads: resolveNumber(source.threads, 'threads'),
    keepLoadedMinutes: resolveNumber(source.keepLoadedMinutes, 'keepLoadedMinutes'),
    removeFillers: typeof source.removeFillers === 'boolean' ? source.removeFillers : DEFAULTS.removeFillers,
    terms: parseTerms(typeof source.terms === 'string' ? source.terms : ''),
  };
}

/**
 * The part of the config the browser needs.
 * @param {Config} config
 */
export function clientSettings(config) {
  return {
    shortcut: config.shortcut,
    shortcutMode: config.shortcutMode,
    stopAfterSilenceSeconds: config.stopAfterSilenceSeconds,
  };
}
