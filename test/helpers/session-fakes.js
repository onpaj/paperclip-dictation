/** Fakes for the session tests: a VadSession, a recognizer, a logger and audio chunks. */
import { encodePcm16 } from '../../src/shared/pcm.js';

export const RATE = 16000;
export const FRAME = 512;
export const CHUNK_SAMPLES = RATE / 2;

export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export const flush = () => new Promise((resolve) => setImmediate(resolve));

/** Like a VadSession: scores whole frames, a frame is speech when its first sample is not zero. */
export function fakeVad() {
  let held = new Float32Array(0);
  const score = () => {
    const probs = [];
    let offset = 0;
    for (; offset + FRAME <= held.length; offset += FRAME) probs.push(held[offset] !== 0 ? 0.9 : 0.05);
    held = held.slice(offset);
    return probs;
  };
  return {
    disposed: false,
    async streamFeed(pcm) {
      held = Float32Array.from([...held, ...pcm]);
      return { probs: score() };
    },
    async streamFlush() {
      const probs = held.length > 0 ? [held[0] !== 0 ? 0.9 : 0.05] : [];
      held = new Float32Array(0);
      return { probs };
    },
    dispose() {
      this.disposed = true;
    },
  };
}

/** Each transcribe waits until the test answers it (or answers at once with `auto`). */
export function fakeRecognizer({ auto = false, createVad } = {}) {
  const calls = [];
  const vads = [];
  return {
    calls,
    vads,
    async createVad() {
      if (createVad) return createVad();
      const vad = fakeVad();
      vads.push(vad);
      return { vad, frameSamples: FRAME };
    },
    transcribe(pcm, { signal } = {}) {
      const answer = deferred();
      calls.push({ pcm, signal, ...answer });
      if (auto) answer.resolve(`phrase ${calls.length - 1}`);
      return answer.promise;
    },
  };
}

export function fakeLogger() {
  const entries = [];
  const log = (level) => (message, meta) => entries.push({ level, message, meta });
  return { entries, info: log('info'), warn: log('warn'), error: log('error') };
}

/** 0.5 s chunks of audio: `pattern` lists [isSpeech, seconds] parts. */
export function chunksOf(pattern) {
  const parts = pattern.map(([isSpeech, seconds]) => new Float32Array(seconds * RATE).fill(isSpeech ? 0.5 : 0));
  const audio = Float32Array.from(parts.flatMap((part) => [...part]));
  const chunks = [];
  for (let at = 0; at < audio.length; at += CHUNK_SAMPLES) {
    chunks.push({ value: encodePcm16(audio.subarray(at, at + CHUNK_SAMPLES)) });
  }
  return chunks;
}

export const speechSamples = (pcm) => pcm.filter((sample) => sample !== 0).length;
