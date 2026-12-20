// Keeps at most one dictation running and checks the page and the model before it starts.
import { setButtonState } from './composer.js'
import { messageFor } from './messages.js'
import { DictationSession } from './session.js'

/**
 * @typedef {import('./session.js').Action} Action
 * @typedef {import('./session.js').Actions & { settings: Action, status: Action }} UiActions
 * @typedef {{ session: { start(): Promise<void>, stop(): unknown, cancel(): void } | null, button: Element | null, field: HTMLElement }} Entry
 * @typedef {{ isSecureContext?: boolean, navigator?: { mediaDevices?: unknown } }} Environment
 */

/** The microphone API exists only on secure pages (HTTPS or localhost). @param {Environment} environment */
const canCapture = (environment) => environment.isSecureContext !== false && Boolean(environment.navigator?.mediaDevices)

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
   * @param {{
   *   actions: UiActions,
   *   bubble: ReturnType<typeof import('./bubble.js').createBubble>,
   *   onIdle: () => void,
   *   environment?: Environment,
   *   createSession?: (options: ConstructorParameters<typeof DictationSession>[0]) => Entry['session'],
   * }} options onIdle runs when the dictation has ended, however it ended
   */
  constructor({ actions, bubble, onIdle, environment = globalThis, createSession = (options) => new DictationSession(options) }) {
    this.actions = actions
    this.bubble = bubble
    this.onIdle = onIdle
    this.environment = environment
    this.createSession = createSession
  }

  get isActive() {
    return this.#active !== null
  }

  /**
   * Starts a dictation into `field` unless one is running or the page or model is not ready.
   * Any failure ends idle with a message.
   * @param {HTMLElement} field
   * @param {Element | null} button the composer mic that started it, if any
   * @param {{ stopAfterSilenceSeconds: number }} settings
   */
  async begin(field, button, settings) {
    if (this.#active) return
    /** @type {Entry} */
    const entry = { session: null, button, field }
    this.#active = entry
    if (button) setButtonState(button, 'working')
    const problem = canCapture(this.environment) ? await modelProblem(this.actions) : messageFor('insecure')
    if (this.#active !== entry) return
    if (problem) {
      this.#endWith(entry, problem)
      return
    }
    try {
      const { actions, bubble } = this
      entry.session = this.createSession({
        actions, field, bubble, settings, onStateChange: (state) => this.#onState(entry, state),
      })
      await entry.session.start()
    } catch (error) {
      console.warn('Dictation: the recording could not start', error?.name)
      this.#abandon(entry)
    }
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

  /** Ends a dictation whose session threw, releasing whatever it holds. @param {Entry} entry */
  #abandon(entry) {
    const { session } = entry
    entry.session = null
    try {
      session?.cancel() // may report idle and hide the bubble, so the message comes after
    } catch {
      // The session is already broken; ending idle below is what matters.
    }
    this.bubble.showMessage({ field: entry.field, text: messageFor('start-failed') })
    if (this.#active === entry) this.#onState(entry, 'idle')
  }

  /** @param {Entry} entry @param {string} text */
  #endWith(entry, text) {
    this.bubble.showMessage({ field: entry.field, text })
    this.#onState(entry, 'idle')
  }

  /** @param {Entry} entry @param {import('./session.js').SessionState} state */
  #onState(entry, state) {
    if (entry.button) setButtonState(entry.button, state)
    if (state !== 'idle' || this.#active !== entry) return
    this.#active = null
    this.onIdle()
  }
}
