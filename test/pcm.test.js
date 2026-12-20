import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodePcm16, decodePcm16, SAMPLE_RATE } from '../src/shared/pcm.js';
import { DictationError } from '../src/shared/errors.js';

test('sample rate is 16000', () => {
  assert.equal(SAMPLE_RATE, 16000);
});

test('round-trips samples within one Int16 step', () => {
  const input = Float32Array.from([0, 0.5, -0.5, 1, -1]);
  const output = decodePcm16(encodePcm16(input));
  assert.equal(output.length, input.length);
  input.forEach((value, i) => {
    assert.ok(Math.abs(output[i] - value) <= 1 / 32768, `sample ${i}`);
  });
});

test('clips samples outside -1..1', () => {
  const output = decodePcm16(encodePcm16(Float32Array.from([2, -2])));
  assert.deepEqual(Array.from(output), [32767 / 32768, -1]);
});

test('rejects base64 with an odd byte count', () => {
  assert.throws(
    () => decodePcm16('AA=='),
    (e) => e instanceof DictationError && e.code === 'bad-request',
  );
});
