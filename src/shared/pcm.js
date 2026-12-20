import { DictationError } from './errors.js';

export const SAMPLE_RATE = 16000;

const INT16_MAX = 32767;
const INT16_SCALE = 32768;

/**
 * Encode float samples (-1..1, clipped) as little-endian Int16 PCM in base64.
 * @param {Float32Array} samples
 * @returns {string}
 */
export function encodePcm16(samples) {
  const view = new DataView(new ArrayBuffer(samples.length * 2));
  samples.forEach((sample, i) => {
    const clipped = Math.max(-1, Math.min(1, sample));
    const int = clipped < 0 ? clipped * INT16_SCALE : clipped * INT16_MAX;
    view.setInt16(i * 2, Math.round(int), true);
  });
  return Buffer.from(view.buffer).toString('base64');
}

/**
 * Decode base64 little-endian Int16 PCM into float samples.
 * @param {string} base64
 * @returns {Float32Array}
 * @throws {DictationError} bad-request when the byte count is odd
 */
export function decodePcm16(base64) {
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length % 2 !== 0) {
    throw new DictationError('bad-request', 'PCM audio has an odd byte count');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const samples = new Float32Array(bytes.length / 2);
  for (let i = 0; i < samples.length; i += 1) {
    samples[i] = view.getInt16(i * 2, true) / INT16_SCALE;
  }
  return samples;
}
