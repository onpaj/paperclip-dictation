// Streaming downsampler: a moving-average low-pass, then linear interpolation.
import { SAMPLE_RATE } from '../shared/pcm.js'

/**
 * @param {number} fromRate input sample rate
 * @param {number} [toRate]
 * @returns {(block: Float32Array) => Float32Array} keeps its state between blocks
 */
export function createResampler(fromRate, toRate = SAMPLE_RATE) {
  if (fromRate === toRate) return (block) => Float32Array.from(block)
  const step = fromRate / toRate
  const width = Math.max(1, Math.round(step))
  const history = new Float32Array(width)
  let historyAt = 0
  let sum = 0
  /** The last filtered sample of the previous block (position -1). */
  let previous = 0
  /** Position of the next output sample, in input samples from the start of the next block. */
  let position = 0

  /** @param {Float32Array} block */
  const lowPass = (block) =>
    Float32Array.from(block, (sample) => {
      sum += sample - history[historyAt]
      history[historyAt] = sample
      historyAt = (historyAt + 1) % width
      return sum / width
    })

  return (block) => {
    const filtered = lowPass(block)
    const at = (index) => (index < 0 ? previous : filtered[index])
    const out = []
    while (position <= filtered.length - 1) {
      const left = Math.floor(position)
      const fraction = position - left
      // At the last sample of the block (fraction 0) there is no right neighbour yet.
      out.push(fraction === 0 ? at(left) : at(left) + fraction * (at(left + 1) - at(left)))
      position += step
    }
    position -= filtered.length
    if (filtered.length > 0) previous = filtered[filtered.length - 1]
    return Float32Array.from(out)
  }
}
