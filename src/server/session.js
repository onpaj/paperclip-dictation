/**
 * One dictation on the server: puts the audio chunks back in `seq` order,
 * cuts them into phrases and queues each phrase on the shared recognizer.
 */
import { PhraseSegmenter } from './segmenter.js';
import { SAMPLE_RATE } from '../shared/pcm.js';
import { DictationError } from '../shared/errors.js';
import { disposeSafely } from './dispose.js';

export const MAX_SESSION_SECONDS = 600;
/** Audio past the limit that is trimmed instead of refused: the browser's partial last chunk. */
export const MAX_SESSION_GRACE_SECONDS = 1;
const MAX_SESSION_SAMPLES = MAX_SESSION_SECONDS * SAMPLE_RATE;
const MAX_RECEIVED_SAMPLES = (MAX_SESSION_SECONDS + MAX_SESSION_GRACE_SECONDS) * SAMPLE_RATE;

/**
 * @typedef {{ index: number, text: string, failed?: true }} Phrase
 * @typedef {object} SessionDeps
 * @property {{ transcribe(pcm: Float32Array, options?: { signal?: AbortSignal }): Promise<string> }} recognizer
 * @property {() => (text: string) => string} textPipeline
 * @property {() => number} now
 * @property {{ warn(message: string, meta?: object): void }} logger
 */

export class DictationSession {
  #deps;
  #vad;
  #segmenter;
  #abort = new AbortController();
  #isClosed = false;
  #hasLoggedVadFailure = false;

  #nextSeq = 0;
  /** @type {Map<number, Float32Array>} chunks that arrived ahead of `#nextSeq` */
  #early = new Map();
  #receivedSamples = 0;
  /** Serialises segmenter calls: they must not overlap. */
  #work = Promise.resolve();
  /** @type {{ chunks: number, resolve: () => void } | null} */
  #chunkWaiter = null;
  /** @type {Promise<void> | null} */
  #completion = null;

  #nextIndex = 0;
  /** True when the phrase queued last was cut in the middle of speech. */
  #previousEndedMidSpeech = false;
  #pending = 0;
  /** @type {Promise<void>[]} */
  #decodes = [];
  /** @type {Phrase[]} finished, not yet handed over */
  #finished = [];

  /**
   * @param {{ vad: import('./recognizer.js').VadStream, frameSamples: number, deps: SessionDeps }} options
   */
  constructor({ vad, frameSamples, deps }) {
    this.#deps = deps;
    this.#vad = vad;
    this.#segmenter = new PhraseSegmenter(vad, { frameSamples });
    this.lastCall = deps.now();
  }

  /** Phrases queued on the recognizer and not finished yet. */
  get pending() {
    return this.#pending;
  }

  get silentMs() {
    return this.#segmenter.silentMs;
  }

  /**
   * Takes one chunk and processes every chunk that is now in order.
   * A `seq` already seen is ignored.
   * @param {number} seq
   * @param {Float32Array} samples
   * Audio past MAX_SESSION_SECONDS, within the grace, is trimmed away.
   * @throws {DictationError} too-long past MAX_SESSION_SECONDS + MAX_SESSION_GRACE_SECONDS of audio
   */
  async add(seq, samples) {
    if (seq < this.#nextSeq || this.#early.has(seq)) return;
    const received = this.#receivedSamples + samples.length;
    if (received > MAX_RECEIVED_SAMPLES) throw new DictationError('too-long');
    const room = Math.max(0, MAX_SESSION_SAMPLES - this.#receivedSamples);
    this.#receivedSamples = received;
    this.#early.set(seq, samples.length > room ? samples.slice(0, room) : samples);
    await this.#serially(() => this.#processInOrder());
  }

  /**
   * Resolves when chunks 0..chunks-1 are processed, the segmenter is flushed and
   * every phrase is decoded. Repeated calls share one completion.
   * @param {number} chunks
   */
  complete(chunks) {
    this.#completion ??= this.#runCompletion(chunks);
    return this.#completion;
  }

  /** Hands over the phrases finished since the last call, in index order. */
  takeFinished() {
    const phrases = [...this.#finished].sort((a, b) => a.index - b.index);
    this.#finished = [];
    return phrases;
  }

  /** Drops queued phrases and frees the VAD stream once the segmenter is idle. */
  close() {
    if (this.#isClosed) return;
    this.#isClosed = true;
    this.#abort.abort();
    this.#early.clear();
    this.#work.finally(() => disposeSafely(this.#vad, this.#deps.logger));
  }

  async #runCompletion(chunks) {
    await new Promise((resolve) => {
      this.#chunkWaiter = { chunks, resolve };
      this.#notifyChunkWaiter();
    });
    await this.#serially(async () => {
      if (!this.#isClosed) this.#queuePhrases(await this.#segmenter.flush());
    });
    await Promise.all(this.#decodes);
  }

  /** @param {() => Promise<void>} task */
  #serially(task) {
    const run = this.#work.then(task);
    this.#work = run.catch(() => {});
    return run;
  }

  async #processInOrder() {
    while (!this.#isClosed && this.#early.has(this.#nextSeq)) {
      const samples = /** @type {Float32Array} */ (this.#early.get(this.#nextSeq));
      this.#early.delete(this.#nextSeq);
      this.#nextSeq += 1;
      this.#queuePhrases(await this.#segmenter.push(samples));
    }
    this.#logVadFailureOnce();
    this.#notifyChunkWaiter();
  }

  #notifyChunkWaiter() {
    if (this.#chunkWaiter && this.#nextSeq >= this.#chunkWaiter.chunks) this.#chunkWaiter.resolve();
  }

  #logVadFailureOnce() {
    if (!this.#segmenter.vadFailed || this.#hasLoggedVadFailure) return;
    this.#hasLoggedVadFailure = true;
    this.#deps.logger.warn('Voice activity detection failed; cutting phrases by length', { code: 'vad-failed' });
  }

  /** @param {Float32Array[]} phrases */
  #queuePhrases(phrases) {
    if (this.#isClosed) return;
    const decodes = phrases.map((pcm) => {
      const join = { continuesSpeech: this.#previousEndedMidSpeech, endsMidSpeech: this.#segmenter.endsMidSpeech(pcm) };
      this.#previousEndedMidSpeech = join.endsMidSpeech;
      return this.#decode(pcm, join);
    });
    this.#decodes = [...this.#decodes, ...decodes];
  }

  /**
   * @param {Float32Array} pcm
   * @param {{ continuesSpeech: boolean, endsMidSpeech: boolean }} join how the phrase joins its neighbours
   */
  async #decode(pcm, join) {
    const index = this.#nextIndex;
    this.#nextIndex += 1;
    this.#pending += 1;
    const startedAt = this.#deps.now();
    /** @type {Phrase | null} */
    let phrase;
    try {
      const text = await this.#deps.recognizer.transcribe(pcm, { signal: this.#abort.signal });
      phrase = { index, text: this.#joinAcrossCuts(text, join) };
    } catch (error) {
      phrase = this.#isClosed ? null : this.#failedPhrase(index, startedAt, error);
    }
    this.#pending -= 1;
    if (phrase && !this.#isClosed) this.#finished = [...this.#finished, phrase];
  }

  /**
   * A forced cut ends the phrase in the middle of a sentence, so the model's full stop is dropped and the
   * next phrase starts in lower case. The lower case goes in before the text pipeline, so terms capitalise again.
   * @param {string} text
   * @param {{ continuesSpeech: boolean, endsMidSpeech: boolean }} join
   */
  #joinAcrossCuts(text, { continuesSpeech, endsMidSpeech }) {
    const start = continuesSpeech ? text.replace(/^\s*\p{Lu}/u, (letter) => letter.toLowerCase()) : text;
    const piped = this.#deps.textPipeline()(start);
    return endsMidSpeech ? piped.replace(/(?<!\.)\.(\s*)$/, '') : piped;
  }

  /**
   * @param {number} index
   * @param {number} startedAt
   * @param {unknown} error
   * @returns {Phrase}
   */
  #failedPhrase(index, startedAt, error) {
    this.#deps.logger.warn('Transcription of a phrase failed', {
      code: 'transcription-failed',
      ms: this.#deps.now() - startedAt,
      reason: error instanceof Error ? error.message : String(error),
    });
    return { index, text: '', failed: true };
  }
}
