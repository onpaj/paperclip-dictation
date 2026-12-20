// One dictation in the browser: streams microphone chunks to the worker and
// inserts the returned phrases, in order, into the field it started in.
import { encodePcm16 } from '../shared/pcm.js'
import { CaptureError, startCapture } from './capture.js'
import { FieldTarget } from './insert.js'
import { reportOutcome } from './outcome.js'
import { createSessionId } from './session-id.js'
import { createPhraseOrder } from './phrases.js'
import { createFeedQueue } from './feed-queue.js'

export { createSessionId }
export const MAX_SECONDS = 600
export const MAX_IN_FLIGHT = 2
const CHUNK_MS = 500
const TICK_MS = 1000
const MS_PER_SECOND = 1000

/**
 * @typedef {import('./phrases.js').Phrase} Phrase
 * @typedef {{ error?: string, percent?: number }} ErrorAnswer
 * @typedef {(params: object) => Promise<any>} Action
 * @typedef {{ feed: Action, finish: Action, cancel: Action }} Actions
 * @typedef {'recording' | 'working' | 'idle'} SessionState
 */

export class DictationSession {
  #actions
  #field
  #bubble
  #settings
  #now
  #capture
  #target
  #clipboard
  #onStateChange

  #sessionId = createSessionId()
  /** @type {'new' | 'recording' | 'working' | 'ended'} */
  #state = 'new'
  /** @type {Promise<void> | null} */
  #starting = null
  /** @type {Promise<void> | null} */
  #stopping = null
  /** @type {{ stop(): void } | null} */
  #recorder = null
  #tick = null
  #startedAt = 0
  #level = 0
  #pending = 0

  #seq = 0
  #feeds = createFeedQueue({ send: (chunk) => this.#send(chunk), maxInFlight: MAX_IN_FLIGHT })

  #order = createPhraseOrder()
  #hasFailedPhrase = false
  /** @type {string[] | null} text not inserted after the field refused one */
  #unplaced = null
  /** @type {string | null} message code shown at a normal end */
  #endCode = null

  /**
   * @param {{
   *   actions: Actions,
   *   field: HTMLElement,
   *   bubble: ReturnType<typeof import('./bubble.js').createBubble>,
   *   settings: { stopAfterSilenceSeconds: number },
   *   now?: () => number,
   *   capture?: typeof startCapture,
   *   createTarget?: (field: HTMLElement) => { insert(text: string): boolean },
   *   clipboard?: { writeText(text: string): Promise<void> },
   *   onStateChange?: (state: SessionState) => void,
   * }} options
   */
  constructor({
    actions, field, bubble, settings, now = Date.now, capture = startCapture,
    createTarget = (target) => new FieldTarget(target), clipboard = globalThis.navigator?.clipboard,
    onStateChange = () => {},
  }) {
    this.#actions = actions
    this.#field = field
    this.#bubble = bubble
    this.#settings = settings
    this.#now = now
    this.#capture = capture
    this.#target = createTarget(field)
    this.#clipboard = clipboard
    this.#onStateChange = onStateChange
  }

  /** Opens the microphone and starts streaming. Errors end the session with a message. */
  start() {
    if (!this.#starting) this.#starting = this.#runStart()
    return this.#starting
  }

  /** Stops recording, waits for every phrase and inserts it. */
  stop() {
    if (!this.#stopping) this.#stopping = this.#runStop()
    return this.#stopping
  }

  /** Drops the recording and its pending text, and tells the server. */
  cancel() {
    if (!this.#close()) return
    this.#bubble.hide()
    this.#actions.cancel({ sessionId: this.#sessionId }).catch(() => {})
  }

  async #runStart() {
    if (this.#state !== 'new') return
    this.#setState('recording', 'recording')
    this.#startedAt = this.#now()
    this.#render()
    this.#tick = setInterval(() => this.#render(), TICK_MS)
    try {
      this.#recorder = await this.#capture({
        onChunk: (samples) => this.#onChunk(samples),
        onLevel: (rms) => {
          this.#level = rms
          this.#render()
        },
      })
    } catch (error) {
      if (!(error instanceof CaptureError)) console.warn('Dictation: microphone capture failed', error?.name)
      this.#fail(error instanceof CaptureError ? error.code : 'capture-failed')
      return
    }
    if (this.#state === 'ended') this.#stopRecorder()
  }

  /** Releases the microphone; its partial last chunk is still fed unless the session ended. */
  #stopRecorder() {
    const recorder = this.#recorder
    this.#recorder = null
    recorder?.stop()
  }

  async #runStop() {
    if (this.#state !== 'recording') return
    this.#setState('working', 'working')
    await this.#starting
    this.#stopRecorder()
    this.#render()
    await this.#feeds.drained()
    if (this.#state === 'ended') return
    await this.#finishAll()
    if (this.#state !== 'ended') await this.#end()
  }

  /** @param {Float32Array} samples */
  #onChunk(samples) {
    if (this.#state === 'ended') return
    this.#feeds.push({ seq: this.#seq, value: encodePcm16(samples) })
    this.#seq += 1
    if (this.#state === 'recording' && this.#seq * CHUNK_MS >= MAX_SECONDS * MS_PER_SECOND) {
      this.#endCode = 'too-long'
      this.stop()
    }
  }

  /** @param {{ seq: number, value: string }} chunk never rejects: the feed queue needs that */
  #send({ seq, value }) {
    return this.#actions
      .feed({ sessionId: this.#sessionId, seq, audio: { value } })
      .then((answer) => this.#onFeed(answer), () => this.#fail('unreachable'))
      .catch((error) => this.#failAfterFeed(error))
  }

  /** Ends the session after an error while handling a feed answer. @param {unknown} error */
  #failAfterFeed(error) {
    console.warn('Dictation: a feed answer could not be handled', error?.name)
    try {
      this.#fail('bad-request')
    } catch {
      // Showing the message failed too; the session is closed either way.
    }
  }

  /** @param {{ phrases: Phrase[], pending: number, silentMs: number } & ErrorAnswer} answer */
  #onFeed(answer) {
    if (this.#state === 'ended') return
    if (!answer || answer.error) {
      this.#fail(answer?.error ?? 'bad-request', answer)
      return
    }
    this.#pending = answer.pending ?? 0
    this.#accept(answer.phrases)
    this.#render()
    const limitMs = this.#settings.stopAfterSilenceSeconds * MS_PER_SECOND
    if (this.#state === 'recording' && limitMs > 0 && answer.silentMs >= limitMs) this.stop()
  }

  /** Calls finish until the server says done, inserting each answer's phrases. */
  async #finishAll() {
    for (;;) {
      let answer
      try {
        answer = await this.#actions.finish({ sessionId: this.#sessionId, chunks: this.#seq })
      } catch {
        this.#fail('unreachable')
        return
      }
      if (this.#state === 'ended') return
      if (!answer || answer.error) {
        this.#fail(answer?.error ?? 'bad-request', answer)
        return
      }
      this.#accept(answer.phrases)
      if (answer.done) {
        this.#placeInOrder(this.#order.drain())
        return
      }
      this.#render()
    }
  }

  /** Inserts phrases in `index` order, holding later ones until earlier ones arrive. */
  #accept(phrases = []) {
    this.#placeInOrder(this.#order.add(phrases))
  }

  /** @param {Phrase[]} phrases already in order */
  #placeInOrder(phrases) {
    for (const phrase of phrases) {
      if (phrase.failed) this.#hasFailedPhrase = true
      else if (phrase.text) this.#place(phrase.text)
    }
  }

  /** @param {string} text */
  #place(text) {
    if (this.#unplaced) {
      this.#unplaced = [...this.#unplaced, text]
      return
    }
    if (this.#target.insert(text)) return
    this.#unplaced = [text]
    this.stop()
  }

  #end() {
    if (!this.#close()) return Promise.resolve()
    return this.#report(this.#hasFailedPhrase ? 'transcription-failed' : this.#endCode)
  }

  /** @param {string} code @param {ErrorAnswer} [detail] */
  #fail(code, detail = {}) {
    if (!this.#close()) return
    this.#actions.cancel({ sessionId: this.#sessionId }).catch(() => {})
    this.#report(code, detail)
  }

  /** @param {string | null} code @param {ErrorAnswer} [detail] */
  #report(code, detail = {}) {
    const { percent } = detail
    return reportOutcome({
      bubble: this.#bubble, field: this.#field, clipboard: this.#clipboard, unplaced: this.#unplaced, code, detail: { percent },
    })
  }

  /** Common teardown; false when the session had already ended. */
  #close() {
    if (this.#state === 'ended') return false
    this.#setState('ended', 'idle')
    clearInterval(this.#tick)
    this.#stopRecorder()
    this.#feeds.close()
    return true
  }

  #render() {
    if (this.#state === 'recording') {
      const elapsedMs = this.#now() - this.#startedAt
      this.#bubble.showRecording({ field: this.#field, elapsedMs, level: this.#level, pending: this.#pending })
    } else if (this.#state === 'working') {
      this.#bubble.showWorking({ field: this.#field, pending: this.#pending })
    }
  }

  /** @param {'recording' | 'working' | 'ended'} state @param {SessionState} reported */
  #setState(state, reported) {
    this.#state = state
    this.#onStateChange(reported)
  }
}
