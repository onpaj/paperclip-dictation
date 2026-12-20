import { DictationError } from './errors.js';

export const SAMPLE_RATE = 16000;

const INT16_MAX = 32767;
const INT16_SCALE = 32768;
const BINARY_CHUNK = 0x8000;

/**
 * Base64 without Node's Buffer, so this module also runs in the browser.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += BINARY_CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + BINARY_CHUNK));
  }
  return btoa(binary);
}

/**
 * @param {string} base64
 * @returns {Uint8Array}
 * @throws {DictationError} bad-request when the input is not valid base64
 */
function base64ToBytes(base64) {
  try {
    return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  } catch {
    throw new DictationError('bad-request', 'PCM audio is not valid base64');
  }
}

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
  return bytesToBase64(new Uint8Array(view.buffer));
}

/**
 * Decode base64 little-endian Int16 PCM into float samples.
 * @param {string} base64
 * @returns {Float32Array}
 * @throws {DictationError} bad-request when the byte count is odd
 */
export function decodePcm16(base64) {
  const bytes = base64ToBytes(base64);
  if (bytes.length % 2 !== 0) {
    throw new DictationError('bad-request', 'PCM audio has an odd byte count');
  }
  const view = new DataView(bytes.buffer);
  const samples = new Float32Array(bytes.length / 2);
  for (let i = 0; i < samples.length; i += 1) {
    samples[i] = view.getInt16(i * 2, true) / INT16_SCALE;
  }
  return samples;
}
