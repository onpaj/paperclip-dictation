import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/**
 * @typedef {object} ModelFile
 * @property {string} name
 * @property {string} url
 * @property {number} sizeBytes
 * @property {string} sha256
 */
/**
 * @typedef {object} ModelStatus
 * @property {'downloading'|'ready'|'error'} state
 * @property {number} percent
 * @property {string} [message]
 */

/** @type {Readonly<{ parakeet: ModelFile, vad: ModelFile }>} */
export const MODEL_FILES = Object.freeze({
  parakeet: {
    name: 'parakeet-tdt-0.6b-v3-Q8_0.gguf',
    url: 'https://huggingface.co/handy-computer/parakeet-tdt-0.6b-v3-gguf/resolve/85ac09ea12fc4b1112fa76810059364bc6adc9de/parakeet-tdt-0.6b-v3-Q8_0.gguf',
    sizeBytes: 739508576,
    sha256: '5859f77944efcd8eafa23a6350731960b2b55b2203df51f319665c807d802cc7',
  },
  vad: {
    name: 'silero-vad-v6.2-F32.gguf',
    url: 'https://huggingface.co/handy-computer/silero-vad-v6.2-gguf/resolve/97bbd75179f535e4708bccdf61e9278b8b60dfc7/silero-vad-v6.2-F32.gguf',
    sizeBytes: 1241056,
    sha256: '0d871a800c420fdd5d1b17a3aea4296d1c39608f0ff4a9295eb76457eb1c88e6',
  },
});

export function defaultModelsDir() {
  const base = process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share');
  return join(base, 'paperclip-dictation', 'models');
}

/** A download that receives no bytes for this long (headers included) is aborted. */
export const STALL_TIMEOUT_MS = 60_000;

/** @typedef {{ setTimeout: (callback: () => void, ms: number) => any, clearTimeout: (id: any) => void }} Timers */

/**
 * Aborts `abort` with a "stalled" error unless `restart()` is called within STALL_TIMEOUT_MS.
 * @param {AbortController} abort
 * @param {string} name file name for the error
 * @param {Timers} timers
 */
function stallWatch(abort, name, timers) {
  let timer = null;
  const stop = () => {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
  };
  const restart = () => {
    stop();
    timer = timers.setTimeout(() => abort.abort(new Error(`Download of ${name} stalled`)), STALL_TIMEOUT_MS);
    timer?.unref?.();
  };
  return { restart, stop };
}

async function hasExpectedSize(path, sizeBytes) {
  try {
    return (await stat(path)).size === sizeBytes;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

export class ModelStore {
  #dir;
  #fetch;
  #files;
  #timers;
  #status = { state: 'downloading', percent: 0 };
  #running = null;
  /** @type {{ parakeet: string, vad: string } | null} paths once a run has succeeded */
  #ready = null;

  /**
   * @param {{
   *   dir: string,
   *   fetch?: typeof globalThis.fetch,
   *   files?: { parakeet: ModelFile, vad: ModelFile },
   *   timers?: Timers,
   * }} options
   */
  constructor({ dir, fetch = globalThis.fetch, files = MODEL_FILES, timers = globalThis }) {
    this.#dir = dir;
    this.#fetch = fetch;
    this.#files = files;
    this.#timers = { setTimeout: timers.setTimeout.bind(timers), clearTimeout: timers.clearTimeout.bind(timers) };
  }

  /** @returns {ModelStatus} */
  get status() {
    return { ...this.#status };
  }

  /**
   * Downloads and verifies the models once; after a success it returns the
   * cached paths and the status stays `ready`.
   * @returns {Promise<{ parakeet: string, vad: string }>}
   */
  ensure() {
    if (this.#ready) return Promise.resolve({ ...this.#ready });
    if (!this.#running) {
      this.#running = this.#run()
        .then((paths) => {
          this.#ready = paths;
          return { ...paths };
        })
        .finally(() => {
          this.#running = null;
        });
    }
    return this.#running;
  }

  async #run() {
    this.#status = { state: 'downloading', percent: 0 };
    try {
      await mkdir(this.#dir, { recursive: true });
      const total = this.#files.parakeet.sizeBytes + this.#files.vad.sizeBytes;
      let done = 0;
      const paths = {};
      for (const key of ['parakeet', 'vad']) {
        const file = this.#files[key];
        const base = done;
        paths[key] = await this.#ensureFile(file, (bytes) => {
          this.#status = { state: 'downloading', percent: Math.min(99, Math.floor(((base + bytes) / total) * 100)) };
        });
        done += file.sizeBytes;
      }
      this.#status = { state: 'ready', percent: 100 };
      return paths;
    } catch (error) {
      this.#status = { state: 'error', percent: this.#status.percent, message: error.message };
      throw error;
    }
  }

  async #ensureFile(file, onBytes) {
    const finalPath = join(this.#dir, file.name);
    if (await hasExpectedSize(finalPath, file.sizeBytes)) {
      onBytes(file.sizeBytes);
      return finalPath;
    }
    const partPath = `${finalPath}.part`;
    try {
      await this.#download(file, partPath, onBytes);
      await rename(partPath, finalPath);
    } catch (error) {
      await rm(partPath, { force: true });
      throw error;
    }
    return finalPath;
  }

  async #download(file, partPath, onBytes) {
    const abort = new AbortController();
    const stall = stallWatch(abort, file.name, this.#timers);
    stall.restart();
    try {
      const response = await this.#fetch(file.url, { signal: abort.signal });
      if (!response.ok || !response.body) {
        await response.body?.cancel().catch(() => {});
        throw new Error(`Download of ${file.name} failed: HTTP ${response.status}`);
      }
      stall.restart();
      await this.#save(response.body, file, partPath, { abort, stall, onBytes });
    } catch (error) {
      throw abort.signal.aborted ? abort.signal.reason : error;
    } finally {
      stall.stop();
    }
  }

  /**
   * Writes the body to `partPath` and checks its size and hash.
   * @param {ReadableStream} body
   * @param {ModelFile} file
   * @param {string} partPath
   * @param {{ abort: AbortController, stall: { restart(): void }, onBytes: (bytes: number) => void }} watch
   */
  async #save(body, file, partPath, { abort, stall, onBytes }) {
    const hash = createHash('sha256');
    let received = 0;
    const source = Readable.fromWeb(body);
    source.on('data', (chunk) => {
      stall.restart();
      hash.update(chunk);
      received += chunk.length;
      if (received > file.sizeBytes) {
        abort.abort(new Error(`Size mismatch for ${file.name}: more than ${file.sizeBytes} bytes`));
        return;
      }
      onBytes(received);
    });
    await pipeline(source, createWriteStream(partPath), { signal: abort.signal });
    if (received !== file.sizeBytes) {
      throw new Error(`Size mismatch for ${file.name}: got ${received}, expected ${file.sizeBytes}`);
    }
    if (hash.digest('hex') !== file.sha256) {
      throw new Error(`Hash mismatch for ${file.name}`);
    }
  }
}
