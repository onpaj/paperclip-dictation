/** Parses shortcut settings like "Ctrl+Shift+Space"; pure, used by the worker and the UI. */

/** @typedef {{ key: string, ctrl: boolean, alt: boolean, shift: boolean, meta: boolean }} Shortcut */

const MODIFIER_ALIASES = Object.freeze({
  ctrl: 'ctrl', control: 'ctrl',
  alt: 'alt', option: 'alt',
  shift: 'shift',
  meta: 'meta', cmd: 'meta', command: 'meta',
});

/** @param {string} name @returns {string | null} a KeyboardEvent.code value */
function keyNameToCode(name) {
  if (/^[a-z]$/i.test(name)) return `Key${name.toUpperCase()}`;
  if (/^[0-9]$/.test(name)) return `Digit${name}`;
  if (/^space$/i.test(name)) return 'Space';
  if (/^escape$/i.test(name)) return 'Escape';
  if (/^f([1-9]|1\d|2[0-4])$/i.test(name)) return name.toUpperCase();
  if (/^[A-Za-z][A-Za-z0-9]*$/.test(name)) return name; // raw KeyboardEvent.code
  return null;
}

/**
 * @param {unknown} text e.g. "Ctrl+Shift+Space"
 * @returns {Shortcut | null} null when the text is not a shortcut
 */
export function parseShortcut(text) {
  if (typeof text !== 'string') return null;
  const parts = text.split('+').map((part) => part.trim());
  const mods = { ctrl: false, alt: false, shift: false, meta: false };
  let key = null;
  for (const part of parts) {
    if (part === '') return null;
    const modifier = MODIFIER_ALIASES[part.toLowerCase()];
    if (modifier) {
      mods[modifier] = true;
      continue;
    }
    if (key !== null) return null;
    key = keyNameToCode(part);
    if (key === null) return null;
  }
  return key === null ? null : { key, ...mods };
}

/**
 * True when the shortcut can start a dictation: it parses, and its key is not
 * Escape, which always cancels.
 * @param {unknown} text
 */
export function isUsableShortcut(text) {
  const shortcut = parseShortcut(text);
  return shortcut !== null && shortcut.key !== 'Escape';
}
