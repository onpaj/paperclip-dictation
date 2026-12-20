/**
 * Cuts a live 16 kHz audio stream into phrases at pauses, using Silero VAD
 * probabilities, so each phrase can be transcribed while the user is still
 * talking. Ported from Orca's VadPauseSegmenter (MIT, see NOTICE); Orca's
 * OfflineAudioChunker is replaced by the max-phrase rule below.
 */
import { SAMPLE_RATE } from '../shared/pcm.js';

export const PAUSE_SECONDS = 0.6;
export const PREROLL_SECONDS = 0.4;
export const MIN_SPEECH_SECONDS = 0.25;
export const MAX_PHRASE_SECONDS = 8;
export const QUIET_SEARCH_SECONDS = 3;
export const SPEECH_PROBABILITY = 0.5;
export const SILENCE_PROBABILITY = 0.35;

const MS_PER_SECOND = 1000;

/**
 * @typedef {{ samples: Float32Array, probability: number }} Frame
 * @typedef {{
 *   streamFeed(pcm: Float32Array): Promise<{ probs: number[] }>,
 *   streamFlush(): Promise<{ probs: number[] }>,
 * }} VadStream
 */

/** @param {Float32Array[]} parts */
function concat(parts) {
  const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

const totalSamples = (/** @type {Frame[]} */ frames) =>
  frames.reduce((sum, frame) => sum + frame.samples.length, 0);

export class PhraseSegmenter {
  #vad;
  #frameSamples;
  #pauseFrames;
  #minSpeechFrames;
  #prerollSamples;
  #maxPhraseSamples;
  #quietSearchFrames;
  #msPerFrame;

  /** Audio fed to the VAD whose frames are not scored yet. */
  #unscored = new Float32Array(0);
  /** @type {Frame[]} */
  #preroll = [];
  /** @type {Frame[]} */
  #phrase = [];
  #inSpeech = false;
  #speechFrames = 0;
  #silentFrames = 0;
  /** Frames since the last speech frame; unlike #silentFrames, steady noise does not reset it. */
  #quietFrames = 0;
  /** Held audio after the VAD failed; emitted in bounded pieces. */
  #unsegmented = new Float32Array(0);
  #vadFailed = false;
  /** Phrases cut by the length limit, in the middle of speech. @type {WeakSet<Float32Array>} */
  #midSpeech = new WeakSet();

  /**
   * @param {VadStream} vad
   * @param {{ frameSamples: number, sampleRate?: number }} options
   */
  constructor(vad, { frameSamples, sampleRate = SAMPLE_RATE }) {
    this.#vad = vad;
    this.#frameSamples = frameSamples;
    const framesIn = (/** @type {number} */ seconds) => Math.ceil((seconds * sampleRate) / frameSamples);
    this.#pauseFrames = framesIn(PAUSE_SECONDS);
    this.#minSpeechFrames = framesIn(MIN_SPEECH_SECONDS);
    this.#quietSearchFrames = framesIn(QUIET_SEARCH_SECONDS);
    this.#prerollSamples = Math.round(PREROLL_SECONDS * sampleRate);
    this.#maxPhraseSamples = MAX_PHRASE_SECONDS * sampleRate;
    this.#msPerFrame = (frameSamples / sampleRate) * MS_PER_SECOND;
  }

  /**
   * Time since the last speech frame (probability of at least SPEECH_PROBABILITY), or since the start.
   * Always 0 once the VAD has failed, so an auto-stop on silence is off.
   */
  get silentMs() {
    return this.#vadFailed ? 0 : this.#quietFrames * this.#msPerFrame;
  }

  /** True once the VAD has thrown; the segmenter then cuts by length only. */
  get vadFailed() {
    return this.#vadFailed;
  }

  /**
   * True for a phrase cut by the length limit (or the VAD-failure piecing), so the speech goes on in the next phrase.
   * False for a phrase that ended at a pause or at the flush.
   * @param {Float32Array} phrase a phrase this segmenter returned
   */
  endsMidSpeech(phrase) {
    return this.#midSpeech.has(phrase);
  }

  /**
   * Returns the phrases that ended (or hit the length limit) within these samples.
   * @param {Float32Array} samples
   * @returns {Promise<Float32Array[]>}
   */
  async push(samples) {
    if (this.#vadFailed) return this.#holdUnsegmented(samples);
    this.#unscored = concat([this.#unscored, samples]);
    try {
      const { probs } = await this.#vad.streamFeed(samples);
      return this.#route(probs, false);
    } catch {
      return this.#stopSegmenting();
    }
  }

  /**
   * Returns the rest of the open phrase, without trailing silence.
   * @returns {Promise<Float32Array[]>}
   */
  async flush() {
    /** @type {Float32Array[]} */
    let ready = [];
    if (!this.#vadFailed) {
      try {
        const { probs } = await this.#vad.streamFlush();
        ready = this.#route(probs, true);
      } catch {
        ready = this.#stopSegmenting();
      }
    }
    const rest = this.#vadFailed ? this.#unsegmented : this.#openPhraseWithoutTrailingSilence();
    this.#unsegmented = new Float32Array(0);
    this.#phrase = [];
    this.#preroll = [];
    this.#inSpeech = false;
    return rest.length > 0 ? [...ready, rest] : ready;
  }

  #openPhraseWithoutTrailingSilence() {
    if (!this.#inSpeech) return new Float32Array(0);
    let end = this.#phrase.length;
    while (end > 0 && this.#phrase[end - 1].probability < SILENCE_PROBABILITY) end -= 1;
    return concat(this.#phrase.slice(0, end).map((frame) => frame.samples));
  }

  // A VAD error must not cost the dictation: keep every held sample and carry on in bounded pieces.
  #stopSegmenting() {
    this.#vadFailed = true;
    const held = [...this.#preroll, ...this.#phrase].map((frame) => frame.samples);
    this.#unsegmented = concat([...held, this.#unscored]);
    this.#preroll = [];
    this.#phrase = [];
    this.#unscored = new Float32Array(0);
    return this.#takeBoundedPieces();
  }

  /** @param {Float32Array} samples */
  #holdUnsegmented(samples) {
    this.#unsegmented = concat([this.#unsegmented, samples]);
    return this.#takeBoundedPieces();
  }

  #takeBoundedPieces() {
    const pieces = [];
    let held = this.#unsegmented;
    while (held.length >= this.#maxPhraseSamples) {
      pieces.push(this.#markMidSpeech(held.slice(0, this.#maxPhraseSamples)));
      held = held.slice(this.#maxPhraseSamples);
    }
    this.#unsegmented = held;
    return pieces;
  }

  /**
   * @param {number[]} probs
   * @param {boolean} isLast the flushed last frame is zero padded past the real audio
   */
  #route(probs, isLast) {
    /** @type {Float32Array[]} */
    const ready = [];
    let offset = 0;
    for (const probability of probs) {
      const end = Math.min(this.#unscored.length, offset + this.#frameSamples);
      /** @type {Frame} */
      const frame = { samples: this.#unscored.slice(offset, end), probability };
      offset = end;
      this.#silentFrames = probability < SILENCE_PROBABILITY ? this.#silentFrames + 1 : 0;
      this.#quietFrames = probability < SPEECH_PROBABILITY ? this.#quietFrames + 1 : 0;
      if (!this.#inSpeech && probability >= SPEECH_PROBABILITY) this.#startPhrase();
      if (!this.#inSpeech) {
        this.#holdPreroll(frame);
        continue;
      }
      this.#phrase.push(frame);
      this.#speechFrames += probability >= SPEECH_PROBABILITY ? 1 : 0;
      ready.push(...this.#cutPhrase());
    }
    this.#unscored = isLast ? new Float32Array(0) : this.#unscored.slice(offset);
    return ready;
  }

  #startPhrase() {
    this.#inSpeech = true;
    this.#speechFrames = 0;
    this.#phrase = this.#preroll;
    this.#preroll = [];
  }

  /** Ends the phrase at a pause, or at the length limit. */
  #cutPhrase() {
    if (this.#silentFrames >= this.#pauseFrames) {
      // Speech shorter than MIN_SPEECH_SECONDS (a click) is dropped, not decoded.
      const phrase = this.#speechFrames >= this.#minSpeechFrames ? this.#phrase : [];
      const pieces = phrase.length > 0 ? [concat(phrase.map((frame) => frame.samples))] : [];
      this.#closePhrase(this.#phrase);
      return pieces;
    }
    const pieces = [];
    while (this.#inSpeech && totalSamples(this.#phrase) >= this.#maxPhraseSamples) {
      pieces.push(this.#cutAtQuietestFrame());
    }
    return pieces;
  }

  // Emits the phrase up to the quietest frame of its last QUIET_SEARCH_SECONDS; the rest starts the next piece.
  #cutAtQuietestFrame() {
    const searchFrom = Math.max(0, this.#phrase.length - this.#quietSearchFrames);
    let quietest = searchFrom;
    for (let i = searchFrom; i < this.#phrase.length; i += 1) {
      if (this.#phrase[i].probability <= this.#phrase[quietest].probability) quietest = i;
    }
    const piece = concat(this.#phrase.slice(0, quietest + 1).map((frame) => frame.samples));
    const remainder = this.#phrase.slice(quietest + 1);
    this.#speechFrames = remainder.filter((frame) => frame.probability >= SPEECH_PROBABILITY).length;
    if (this.#speechFrames === 0) {
      this.#closePhrase(remainder);
    } else {
      this.#phrase = remainder;
    }
    return this.#markMidSpeech(piece);
  }

  /** @param {Float32Array} piece */
  #markMidSpeech(piece) {
    this.#midSpeech.add(piece);
    return piece;
  }

  /** Ends the open phrase; the end of `frames` becomes the preroll of the next one. @param {Frame[]} frames */
  #closePhrase(frames) {
    this.#inSpeech = false;
    this.#phrase = [];
    this.#preroll = [];
    for (const frame of frames) this.#holdPreroll(frame);
  }

  /** Silence kept ahead of speech so a soft first syllable is not clipped. @param {Frame} frame */
  #holdPreroll(frame) {
    this.#preroll = [...this.#preroll, frame];
    let held = totalSamples(this.#preroll);
    while (this.#preroll.length > 1 && held - this.#preroll[0].samples.length >= this.#prerollSamples) {
      held -= this.#preroll[0].samples.length;
      this.#preroll = this.#preroll.slice(1);
    }
  }
}
