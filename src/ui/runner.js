// Keeps at most one dictation running and checks the model before it starts.
import { setButtonState } from './composer.js'
import { messageFor } from './messages.js'
import { DictationSession } from './session.js'

/**
 * @typedef {import('./session.js').Action} Action
 * @typedef {import('./session.js').Actions & { settings: Action, status: Action }} UiActions
 * @typedef {{ session: DictationSession | null, button: Element | null }} Entry
 */

/**
 * The message to show instead of recording, or null when the model is ready.
 * @param {UiActions} actions
 */
async function modelProblem(actions) {
  let status
  try {
    status = await actions.status({})
  } catch {
    return messageFor('unreachable')
  }
  if (status?.error) return messageFor(status.error)
  if (status?.state === 'downloading') return messageFor('model-downloading', { percent: status.percent })
  if (status?.state === 'error') return messageFor('model-failed')
  return null
}

export class DictationRunner {
  /** @type {Entry | null} */
  #active = null

  /**
   * @param {{ actions: UiActions, bubble: ReturnType<typeof import('./bubble.js').createBubble>, onIdle: () => void }} options
   *   onIdle runs when the dictation has ended, however it ended
   */
  constructor({ actions, bubble, onIdle }) {
    this.actions = actions
    this.bubble = bubble
    this.onIdle = onIdle
  }

  get isActive() {
    return this.#active !== null
  }

  /**
   * Starts a dictation into `field` unless one is running or the model is not ready.
   * @param {HTMLElement} field
   * @param {Element | null} button the composer mic that started it, if any
   * @param {{ stopAfterSilenceSeconds: number }} settings
   */
  async begin(field, button, settings) {
    if (this.#active) return
    /** @type {Entry} */
    const entry = { session: null, button }
    this.#active = entry
    if (button) setButtonState(button, 'working')
    const problem = await modelProblem(this.actions)
    if (this.#active !== entry) return
    if (problem) {
      this.bubble.showMessage({ field, text: problem })
      this.#onState(entry, 'idle')
      return
    }
    const { actions, bubble } = this
    entry.session = new DictationSession({
      actions, field, bubble, settings, onStateChange: (state) => this.#onState(entry, state),
    })
    await entry.session.start()
  }

  stop() {
    const entry = this.#active
    if (entry?.session) entry.session.stop()
    else if (entry) this.#onState(entry, 'idle')
  }

  cancel() {
    const entry = this.#active
    if (entry?.session) entry.session.cancel()
    else if (entry) this.#onState(entry, 'idle')
  }

  /** @param {Entry} entry @param {import('./session.js').SessionState} state */
  #onState(entry, state) {
    if (entry.button) setButtonState(entry.button, state)
    if (state !== 'idle' || this.#active !== entry) return
    this.#active = null
    this.onIdle()
  }
}
