/**
 * The dictation sessions of all users, behind the worker's feed, finish and
 * cancel actions. Each action returns within ACTION_WAIT_MS.
 */
import { DictationSession, MAX_SESSION_GRACE_SECONDS, MAX_SESSION_SECONDS } from './session.js';
import { decodePcm16 } from '../shared/pcm.js';
import { DictationError } from '../shared/errors.js';

export { MAX_SESSION_GRACE_SECONDS, MAX_SESSION_SECONDS };
export const SESSION_IDLE_MS = 60_000;
export const ACTION_WAIT_MS = 20_000;
/** How long a chunk with seq > 0 waits for its seq 0 to open the session (both can be in flight). */
export const OPEN_WAIT_MS = 2_000;

/**
 * @typedef {import('./session.js').Phrase} Phrase
 * @typedef {{ phrases: Phrase[], pending: number, silentMs: number }} FeedResult
 * @typedef {{ phrases: Phrase[], done: boolean }} FinishResult
 * @typedef {{ info(message: string, meta?: object): void, warn(message: string, meta?: object): void, error(message: string, meta?: object): void }} Logger
 */

/** @param {number} ms */
const sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms).unref();
  });

export class SessionManager {
  #recognizer;
  #deps;
  #now;
  #wait;
  /** @type {Map<string, DictationSession>} */
  #sessions = new Map();
  /** @type {Map<string, Promise<DictationSession>>} sessions whose seq 0 is still creating the VAD stream */
  #opening = new Map();
  /** @type {Map<string, Array<() => void>>} chunks waiting for their seq 0 */
  #waitingForOpen = new Map();

  /**
   * @param {{
   *   recognizer: import('./recognizer.js').Recognizer,
   *   textPipeline: () => (text: string) => string,
   *   now?: () => number,
   *   logger: Logger,
   *   wait?: (ms: number) => Promise<void>,
   * }} options
   */
  constructor({ recognizer, textPipeline, now = Date.now, logger, wait = sleep }) {
    this.#recognizer = recognizer;
    this.#deps = { recognizer, textPipeline, now, logger };
    this.#now = now;
    this.#wait = wait;
  }

  /**
   * Takes one 500 ms chunk; seq 0 opens the session.
   * @param {{ sessionId: string, seq: number, audio: { value: string } }} params
   * @returns {Promise<FeedResult>}
   */
  async feed({ sessionId, seq, audio }) {
    const samples = decodePcm16(audio.value);
    const session = seq === 0 ? await this.#open(sessionId) : await this.#find(sessionId);
    session.lastCall = this.#now();
    await session.add(seq, samples);
    return { phrases: session.takeFinished(), pending: session.pending, silentMs: session.silentMs };
  }

  /**
   * Waits for chunks 0..chunks-1 and all their phrases, at most ACTION_WAIT_MS
   * from the call, the wait for the session to open included.
   * With `done: false` the caller calls again; with `done: true` the session is gone.
   * @param {{ sessionId: string, chunks: number }} params
   * @returns {Promise<FinishResult>}
   */
  async finish({ sessionId, chunks }) {
    const deadline = this.#now() + ACTION_WAIT_MS;
    const session = await this.#find(sessionId);
    session.lastCall = this.#now();
    const done = await Promise.race([
      session.complete(chunks).then(() => true),
      this.#wait(Math.max(0, deadline - this.#now())).then(() => false),
    ]);
    const phrases = session.takeFinished();
    session.lastCall = this.#now();
    if (done) this.#close(sessionId);
    return { phrases, done };
  }

  /** Drops the session and its queued phrases; an unknown session is ignored. */
  cancel({ sessionId }) {
    this.#close(sessionId);
  }

  /** Drops sessions with no call for SESSION_IDLE_MS. */
  sweep() {
    const now = this.#now();
    for (const [sessionId, session] of [...this.#sessions]) {
      if (now - session.lastCall >= SESSION_IDLE_MS) this.#close(sessionId);
    }
  }

  /** @param {string} sessionId */
  #open(sessionId) {
    const known = this.#sessions.get(sessionId);
    if (known) return Promise.resolve(known);
    const inProgress = this.#opening.get(sessionId);
    if (inProgress) return inProgress;
    const opening = this.#create(sessionId).finally(() => this.#opening.delete(sessionId));
    this.#opening.set(sessionId, opening);
    this.#waitingForOpen.get(sessionId)?.forEach((wake) => wake());
    this.#waitingForOpen.delete(sessionId);
    return opening;
  }

  /** @param {string} sessionId */
  async #create(sessionId) {
    const { vad, frameSamples } = await this.#recognizer.createVad();
    const session = new DictationSession({ vad, frameSamples, deps: this.#deps });
    this.#sessions.set(sessionId, session);
    return session;
  }

  /**
   * An open session; a chunk that overtook seq 0 waits briefly for it.
   * @param {string} sessionId
   * @throws {DictationError} unknown-session
   */
  async #find(sessionId) {
    const known = this.#lookup(sessionId);
    if (known) return known;
    /** @type {() => void} */
    let wake = () => {};
    const opened = new Promise((resolve) => {
      wake = () => resolve(undefined);
      this.#waitingForOpen.set(sessionId, [...(this.#waitingForOpen.get(sessionId) ?? []), wake]);
    });
    await Promise.race([opened, this.#wait(OPEN_WAIT_MS)]);
    this.#stopWaiting(sessionId, wake);
    const late = this.#lookup(sessionId);
    if (!late) throw new DictationError('unknown-session');
    return late;
  }

  /** @param {string} sessionId */
  #lookup(sessionId) {
    return this.#sessions.get(sessionId) ?? this.#opening.get(sessionId);
  }

  /**
   * @param {string} sessionId
   * @param {() => void} wake
   */
  #stopWaiting(sessionId, wake) {
    const rest = (this.#waitingForOpen.get(sessionId) ?? []).filter((other) => other !== wake);
    if (rest.length > 0) this.#waitingForOpen.set(sessionId, rest);
    else this.#waitingForOpen.delete(sessionId);
  }

  /** @param {string} sessionId */
  #close(sessionId) {
    this.#sessions.get(sessionId)?.close();
    this.#sessions.delete(sessionId);
  }
}
