// Microphone capture at 16 kHz, delivered as 500 ms chunks of float samples.
import { SAMPLE_RATE } from '../shared/pcm.js'

export const CHUNK_SAMPLES = SAMPLE_RATE / 2
/** The level meter updates every 100 ms. */
export const LEVEL_SAMPLES = SAMPLE_RATE / 10
const SCRIPT_PROCESSOR_SIZE = 4096
const PROCESSOR_NAME = 'paperclip-dictation-tap'

const AUDIO_CONSTRAINTS = Object.freeze({ channelCount: 1, echoCancellation: true, noiseSuppression: true })

// Copies each 128-sample block of the first channel to the main thread.
const WORKLET_SOURCE = `
class DictationTap extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel && channel.length > 0) this.port.postMessage(channel.slice(0));
    return true;
  }
}
registerProcessor('${PROCESSOR_NAME}', DictationTap);
`

const ERROR_NAME_TO_CODE = {
  NotAllowedError: 'mic-denied',
  SecurityError: 'mic-denied',
  NotFoundError: 'mic-missing',
  OverconstrainedError: 'mic-missing',
}

/** A microphone problem with a UI message code: mic-denied, mic-missing or insecure. */
export class CaptureError extends Error {
  /** @param {'mic-denied' | 'mic-missing' | 'insecure'} code */
  constructor(code) {
    super(code)
    this.name = 'CaptureError'
    this.code = code
  }
}

/**
 * Regroups audio blocks of any size into chunks of `chunkSamples` and reports
 * the RMS level every `levelSamples`.
 * @param {{ onChunk: (samples: Float32Array) => void, onLevel: (rms: number) => void, chunkSamples?: number, levelSamples?: number }} options
 * @returns {{ push(block: Float32Array): void, flush(): void }} flush emits the partial last chunk
 */
export function createChunker({ onChunk, onLevel, chunkSamples = CHUNK_SAMPLES, levelSamples = LEVEL_SAMPLES }) {
  let chunk = new Float32Array(chunkSamples)
  let filled = 0
  let levelSum = 0
  let levelCount = 0
  const addLevel = (sample) => {
    levelSum += sample * sample
    levelCount += 1
    if (levelCount < levelSamples) return
    onLevel(Math.sqrt(levelSum / levelCount))
    levelSum = 0
    levelCount = 0
  }
  return {
    push(block) {
      for (const sample of block) {
        chunk[filled] = sample
        filled += 1
        addLevel(sample)
        if (filled === chunkSamples) {
          onChunk(chunk)
          chunk = new Float32Array(chunkSamples)
          filled = 0
        }
      }
    },
    flush() {
      if (filled === 0) return
      onChunk(chunk.slice(0, filled))
      chunk = new Float32Array(chunkSamples)
      filled = 0
    },
  }
}

/** @param {MediaDevices | undefined} mediaDevices */
async function openMicrophone(mediaDevices) {
  if (!mediaDevices || typeof mediaDevices.getUserMedia !== 'function') throw new CaptureError('insecure')
  try {
    return await mediaDevices.getUserMedia({ audio: { ...AUDIO_CONSTRAINTS } })
  } catch (error) {
    const code = ERROR_NAME_TO_CODE[error?.name]
    throw code ? new CaptureError(code) : error
  }
}

/**
 * An AudioWorklet tap, or a ScriptProcessorNode when the worklet cannot load.
 * @param {AudioContext} context
 * @param {(block: Float32Array) => void} onBlock
 * @returns {Promise<AudioNode>}
 */
async function createTap(context, onBlock) {
  const url = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'text/javascript' }))
  try {
    await context.audioWorklet.addModule(url)
    const node = new AudioWorkletNode(context, PROCESSOR_NAME)
    node.port.onmessage = (event) => onBlock(event.data)
    return node
  } catch {
    const node = context.createScriptProcessor(SCRIPT_PROCESSOR_SIZE, 1, 1)
    node.onaudioprocess = (event) => onBlock(event.inputBuffer.getChannelData(0))
    return node
  } finally {
    URL.revokeObjectURL(url)
  }
}

/**
 * Starts the microphone. `stop()` releases it and emits the partial last chunk.
 * @param {{
 *   onChunk: (samples: Float32Array) => void,
 *   onLevel: (rms: number) => void,
 *   mediaDevices?: MediaDevices,
 *   AudioContextClass?: typeof AudioContext,
 * }} options
 * @returns {Promise<{ stop(): void }>}
 * @throws {CaptureError} mic-denied, mic-missing, insecure
 */
export async function startCapture({
  onChunk,
  onLevel,
  mediaDevices = globalThis.navigator?.mediaDevices,
  AudioContextClass = globalThis.AudioContext,
}) {
  const stream = await openMicrophone(mediaDevices)
  const stopTracks = () => stream.getTracks().forEach((track) => track.stop())
  let context
  let isStopped = false
  try {
    context = new AudioContextClass({ sampleRate: SAMPLE_RATE })
    const chunker = createChunker({ onChunk, onLevel })
    const source = context.createMediaStreamSource(stream)
    // Blocks already queued by the audio thread can arrive after stop(): drop them.
    const tap = await createTap(context, (block) => {
      if (!isStopped) chunker.push(block)
    })
    source.connect(tap)
    tap.connect(context.destination)
    await context.resume()
    return {
      stop() {
        if (isStopped) return
        isStopped = true
        source.disconnect()
        tap.disconnect()
        stopTracks()
        context.close().catch(() => {})
        chunker.flush()
      },
    }
  } catch (error) {
    stopTracks()
    context?.close().catch(() => {})
    throw error
  }
}
