import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createResampler } from '../src/ui/resample.js'

const sine = (rate, hz, seconds, amplitude = 0.5) =>
  Float32Array.from({ length: rate * seconds }, (_, i) => amplitude * Math.sin((2 * Math.PI * hz * i) / rate))

/** Feeds `input` in blocks of `blockSize` and concatenates the output. */
function resampleInBlocks(resample, input, blockSize) {
  const parts = []
  for (let i = 0; i < input.length; i += blockSize) parts.push(resample(input.subarray(i, i + blockSize)))
  const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0))
  parts.reduce((offset, part) => {
    out.set(part, offset)
    return offset + part.length
  }, 0)
  return out
}

const zeroCrossings = (samples) =>
  samples.reduce((count, value, i) => (i > 0 && Math.sign(value) !== Math.sign(samples[i - 1]) ? count + 1 : count), 0)

const rms = (samples) => Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length)

test('48 kHz to 16 kHz gives a third of the samples, across block boundaries', () => {
  const input = sine(48000, 440, 1)
  const out = resampleInBlocks(createResampler(48000, 16000), input, 128)
  assert.ok(Math.abs(out.length - 16000) <= 1, `got ${out.length}`)
})

test('a 440 Hz sine stays a 440 Hz sine with its amplitude', () => {
  const out = resampleInBlocks(createResampler(48000, 16000), sine(48000, 440, 1), 4096)
  const hz = zeroCrossings(out.subarray(100)) / 2 / ((out.length - 100) / 16000)
  assert.ok(Math.abs(hz - 440) < 3, `measured ${hz} Hz`)
  assert.ok(Math.abs(rms(out.subarray(100)) - 0.5 / Math.SQRT2) < 0.02)
})

test('44.1 kHz to 16 kHz keeps the length ratio', () => {
  const out = resampleInBlocks(createResampler(44100, 16000), sine(44100, 300, 2), 1000)
  assert.ok(Math.abs(out.length - 32000) <= 1, `got ${out.length}`)
})

test('a high tone above 8 kHz is damped by the low-pass', () => {
  const out = resampleInBlocks(createResampler(48000, 16000), sine(48000, 15000, 1), 4096)
  assert.ok(rms(out.subarray(100)) < 0.2, `rms ${rms(out)}`)
})

test('the same rate copies the samples', () => {
  const block = Float32Array.from([0.1, -0.2, 0.3])
  const out = createResampler(16000, 16000)(block)
  assert.deepEqual([...out], [...block])
  assert.notEqual(out, block)
})
