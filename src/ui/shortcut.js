// Pure shortcut parsing and start/stop decisions; no DOM access.

const DEFAULT_HOLD_MS = 400

/** @typedef {{ key: string, ctrl: boolean, alt: boolean, shift: boolean, meta: boolean }} Shortcut */

const MODIFIER_ALIASES = {
  ctrl: 'ctrl', control: 'ctrl',
  alt: 'alt', option: 'alt',
  shift: 'shift',
  meta: 'meta', cmd: 'meta', command: 'meta',
}

/** @param {string} name @returns {string | null} a KeyboardEvent.code value */
function keyNameToCode(name) {
  if (/^[a-z]$/i.test(name)) return `Key${name.toUpperCase()}`
  if (/^[0-9]$/.test(name)) return `Digit${name}`
  if (/^space$/i.test(name)) return 'Space'
  if (/^f([1-9]|1\d|2[0-4])$/i.test(name)) return name.toUpperCase()
  if (/^[A-Za-z][A-Za-z0-9]*$/.test(name)) return name // raw KeyboardEvent.code
  return null
}

/**
 * @param {string} text e.g. "Ctrl+Shift+Space"
 * @returns {Shortcut | null}
 */
export function parseShortcut(text) {
  if (typeof text !== 'string') return null
  const parts = text.split('+').map((part) => part.trim())
  const mods = { ctrl: false, alt: false, shift: false, meta: false }
  let key = null
  for (const part of parts) {
    if (part === '') return null
    const modifier = MODIFIER_ALIASES[part.toLowerCase()]
    if (modifier) {
      mods[modifier] = true
      continue
    }
    if (key !== null) return null
    key = keyNameToCode(part)
    if (key === null) return null
  }
  return key === null ? null : { key, ...mods }
}

/**
 * @param {{ code: string, ctrlKey: boolean, altKey: boolean, shiftKey: boolean, metaKey: boolean }} event
 * @param {Shortcut | null} shortcut
 */
export function matchesShortcut(event, shortcut) {
  if (!shortcut) return false
  return (
    event.code === shortcut.key &&
    Boolean(event.ctrlKey) === shortcut.ctrl &&
    Boolean(event.altKey) === shortcut.alt &&
    Boolean(event.shiftKey) === shortcut.shift &&
    Boolean(event.metaKey) === shortcut.meta
  )
}

export class ShortcutController {
  /**
   * @param {{
   *   shortcut: Shortcut | null,
   *   mode: 'auto' | 'toggle' | 'hold',
   *   onStart: () => void, onStop: () => void, onCancel: () => void,
   *   now?: () => number, holdMs?: number,
   * }} options
   */
  constructor({ shortcut, mode, onStart, onStop, onCancel, now = Date.now, holdMs = DEFAULT_HOLD_MS }) {
    this.shortcut = shortcut
    this.mode = mode
    this.onStart = onStart
    this.onStop = onStop
    this.onCancel = onCancel
    this.now = now
    this.holdMs = holdMs
    this.isRecording = false
    this.pressStartedAt = null // set only when a keydown started the recording
  }

  /** @param {boolean} isRecording */
  setRecording(isRecording) {
    this.isRecording = isRecording
    this.pressStartedAt = null
  }

  /**
   * Drops the held-press state without calling any callback. The app calls it
   * on window blur so a stale keyup cannot act later.
   */
  reset() {
    this.pressStartedAt = null
  }

  /**
   * A non-repeat shortcut keydown while recording stops it in every mode (in
   * hold mode this is the recovery from a lost keyup). Auto-repeat is ignored.
   * @param {object} event event-like: { code, repeat, ctrlKey, altKey, shiftKey, metaKey }
   * @param {{ allowStart?: boolean }} [options] allowStart: the target is a text field
   * @returns {boolean} true when handled (caller should preventDefault)
   */
  keydown(event, { allowStart = true } = {}) {
    if (event.code === 'Escape') return this.#cancel()
    if (!matchesShortcut(event, this.shortcut)) return false
    if (event.repeat) return this.isRecording || allowStart
    if (this.isRecording) {
      // A fresh press while recording always stops it, in every mode. In hold
      // mode this recovers from a lost keyup or a mic-started recording.
      this.#stop()
      return true
    }
    if (!allowStart) return false
    this.isRecording = true
    this.pressStartedAt = this.now()
    this.onStart()
    return true
  }

  /** @returns {boolean} true when handled */
  keyup(event) {
    if (!this.shortcut || event.code !== this.shortcut.key) return false
    const startedAt = this.pressStartedAt
    if (startedAt === null || !this.isRecording) return false
    this.pressStartedAt = null
    if (this.mode === 'toggle') return false
    if (this.mode === 'auto' && this.now() - startedAt < this.holdMs) return false
    this.#stop()
    return true
  }

  #cancel() {
    if (!this.isRecording) return false
    this.isRecording = false
    this.pressStartedAt = null
    this.onCancel()
    return true
  }

  #stop() {
    this.isRecording = false
    this.pressStartedAt = null
    this.onStop()
  }
}
