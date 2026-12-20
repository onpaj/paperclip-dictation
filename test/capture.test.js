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
  ['NotReadableError', 'mic-busy'],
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

/**
 * A fake Web Audio context. `rateFor(options)` picks the context's rate;
 * `sourceError` makes createMediaStreamSource throw for a 16 kHz context.
 */
function fakeAudio({ rateFor, sourceError }) {
  const contexts = []
  class FakeContext {
    constructor(options = {}) {
      this.options = options
      this.sampleRate = rateFor(options)
      this.isClosed = false
      this.audioWorklet = { addModule: async () => { throw new Error('no worklet here') } }
      this.destination = {}
      contexts.push(this)
    }
    createMediaStreamSource() {
      if (sourceError && this.sampleRate === 16000) throw new DOMException('rate mismatch', 'NotSupportedError')
      return { connect() {}, disconnect() {} }
    }
    createScriptProcessor() {
      this.processor = { connect() {}, disconnect() {} }
      return this.processor
    }
    async resume() {}
    async close() {
      this.isClosed = true
    }
  }
  const mediaDevices = { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) }
  return { FakeContext, contexts, mediaDevices }
}

/** Pushes one second of audio at the context's rate through the fallback processor. */
function playOneSecond(context) {
  const block = new Float32Array(4096).fill(0.25)
  for (let sent = 0; sent < context.sampleRate; sent += block.length) {
    context.processor.onaudioprocess({ inputBuffer: { getChannelData: () => block } })
  }
}

for (const [name, audio] of [
  ['runs at another rate', { rateFor: (options) => (options.sampleRate ? 44100 : 48000) }],
  ['cannot take the stream at 16 kHz', { rateFor: (options) => options.sampleRate ?? 48000, sourceError: true }],
]) {
  test(`a 16 kHz context that ${name} is replaced by a native one, resampled to 16 kHz`, async () => {
    const fake = fakeAudio(audio)
    const chunks = []
    const capture = await startCapture({
      onChunk: (chunk) => chunks.push(chunk.length),
      onLevel() {},
      mediaDevices: fake.mediaDevices,
      AudioContextClass: fake.FakeContext,
    })
    assert.equal(fake.contexts.length, 2)
    assert.equal(fake.contexts[0].isClosed, true)
    assert.deepEqual(fake.contexts[1].options, {})
    playOneSecond(fake.contexts[1])
    capture.stop()
    const total = chunks.reduce((sum, length) => sum + length, 0)
    assert.equal(chunks[0], CHUNK_SAMPLES)
    assert.ok(Math.abs(total - 16000) < 1400, `got ${total} samples for 1 s`)
  })
}

test('a 16 kHz context that works is used as it is', async () => {
  const fake = fakeAudio({ rateFor: (options) => options.sampleRate ?? 48000 })
  const capture = await startCapture({ onChunk() {}, onLevel() {}, mediaDevices: fake.mediaDevices, AudioContextClass: fake.FakeContext })
  assert.equal(fake.contexts.length, 1)
  assert.deepEqual(fake.contexts[0].options, { sampleRate: 16000 })
  capture.stop()
})
