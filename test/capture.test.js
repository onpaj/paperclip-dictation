import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHUNK_SAMPLES, LEVEL_SAMPLES, CaptureError, createChunker, startCapture } from '../src/ui/capture.js';

test('chunks are 8000 samples (500 ms at 16 kHz)', () => {
  assert.equal(CHUNK_SAMPLES, 8000);
});

test('the chunker regroups blocks of any size into full chunks in order', () => {
  const chunks = [];
  const chunker = createChunker({ onChunk: (chunk) => chunks.push(chunk), onLevel: () => {}, chunkSamples: 5 });
  chunker.push(Float32Array.from([1, 2, 3]));
  chunker.push(Float32Array.from([4, 5, 6, 7, 8, 9, 10, 11, 12]));
  assert.deepEqual(chunks.map((chunk) => [...chunk]), [[1, 2, 3, 4, 5], [6, 7, 8, 9, 10]]);
  chunker.flush();
  assert.deepEqual(chunks.map((chunk) => [...chunk]), [[1, 2, 3, 4, 5], [6, 7, 8, 9, 10], [11, 12]]);
  chunker.flush();
  assert.equal(chunks.length, 3);
});

test('the chunker does not keep a reference to the pushed block', () => {
  const chunks = [];
  const chunker = createChunker({ onChunk: (chunk) => chunks.push(chunk), onLevel: () => {}, chunkSamples: 2 });
  const block = Float32Array.from([0.1, 0.2]);
  chunker.push(block);
  block[0] = 9;
  assert.ok(Math.abs(chunks[0][0] - 0.1) < 1e-6);
});

test('the chunker reports the RMS level every LEVEL_SAMPLES samples', () => {
  const levels = [];
  const chunker = createChunker({ onChunk: () => {}, onLevel: (rms) => levels.push(rms) });
  chunker.push(new Float32Array(LEVEL_SAMPLES - 1).fill(0.5));
  assert.equal(levels.length, 0);
  chunker.push(new Float32Array(1).fill(0.5));
  assert.equal(levels.length, 1);
  assert.ok(Math.abs(levels[0] - 0.5) < 1e-6);
});

const failingDevices = (name) => ({
  getUserMedia: async () => {
    throw new DOMException('no', name);
  },
});

for (const [name, code] of [
  ['NotAllowedError', 'mic-denied'],
  ['NotFoundError', 'mic-missing'],
]) {
  test(`startCapture maps ${name} to ${code}`, async () => {
    await assert.rejects(
      startCapture({ onChunk() {}, onLevel() {}, mediaDevices: failingDevices(name) }),
      (error) => error instanceof CaptureError && error.code === code,
    );
  });
}

test('startCapture without mediaDevices is insecure', async () => {
  await assert.rejects(
    startCapture({ onChunk() {}, onLevel() {}, mediaDevices: undefined }),
    (error) => error instanceof CaptureError && error.code === 'insecure',
  );
});

test('startCapture asks for mono audio with echo cancellation and noise suppression', async () => {
  let constraints = null;
  const mediaDevices = {
    getUserMedia: async (asked) => {
      constraints = asked;
      throw new DOMException('no', 'NotAllowedError');
    },
  };
  await assert.rejects(startCapture({ onChunk() {}, onLevel() {}, mediaDevices }));
  assert.deepEqual(constraints, { audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
});
