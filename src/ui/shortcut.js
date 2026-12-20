// Pure shortcut parsing and start/stop decisions; no DOM access.
import { parseShortcut } from '../shared/shortcut-parse.js'

const DEFAULT_HOLD_MS = 400

/** @typedef {import('../shared/shortcut-parse.js').Shortcut} Shortcut */

export { parseShortcut }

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
