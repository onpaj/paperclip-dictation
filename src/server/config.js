import { parseTerms } from './text.js';
import { isUsableShortcut } from '../shared/shortcut-parse.js';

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
 * @property {string | null} invalidShortcut the shortcut setting that was replaced by the default, for the caller to log; null when valid or empty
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

/** Longest term list the settings accept; above 200 also makes Paperclip show a multi-line field. */
export const TERMS_MAX_LENGTH = 20_000;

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
 * An empty or unusable shortcut gives the default; an unusable one is also reported.
 * @param {unknown} value
 * @returns {{ shortcut: string, invalidShortcut: string | null }}
 */
function resolveShortcut(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === '') return { shortcut: DEFAULTS.shortcut, invalidShortcut: null };
  if (!isUsableShortcut(text)) return { shortcut: DEFAULTS.shortcut, invalidShortcut: text };
  return { shortcut: text, invalidShortcut: null };
}

/**
 * Turns raw plugin settings (possibly missing or partial) into a typed Config.
 * @param {unknown} raw
 * @returns {Config}
 */
export function resolveConfig(raw) {
  const source = raw !== null && typeof raw === 'object' ? /** @type {Record<string, unknown>} */ (raw) : {};
  const { shortcut, invalidShortcut } = resolveShortcut(source.shortcut);
  return {
    shortcut,
    shortcutMode: resolveEnum(source.shortcutMode, SHORTCUT_MODES, DEFAULTS.shortcutMode),
    stopAfterSilenceSeconds: resolveNumber(source.stopAfterSilenceSeconds, 'stopAfterSilenceSeconds'),
    language: resolveEnum(source.language, LANGUAGES, DEFAULTS.language),
    threads: resolveNumber(source.threads, 'threads'),
    keepLoadedMinutes: resolveNumber(source.keepLoadedMinutes, 'keepLoadedMinutes'),
    removeFillers: typeof source.removeFillers === 'boolean' ? source.removeFillers : DEFAULTS.removeFillers,
    terms: parseTerms(typeof source.terms === 'string' ? source.terms : ''),
    invalidShortcut,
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
