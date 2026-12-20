// Real models, real pace: feeds a 40 s Czech recording in 500 ms chunks, one
// chunk every 500 ms, through the same classes the worker wires together.
// Skipped unless DICTATION_MODELS_DIR is set. It may download the VAD model.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { resolveConfig } from '../src/server/config.js';
import { ModelStore } from '../src/server/models.js';
import { Recognizer } from '../src/server/recognizer.js';
import { SessionManager } from '../src/server/sessions.js';
import { createTextPipeline } from '../src/server/text.js';
import { SAMPLE_RATE, encodePcm16 } from '../src/shared/pcm.js';

const CHUNK_MS = 500;
const CHUNK_SAMPLES = (SAMPLE_RATE * CHUNK_MS) / 1000;
const FINISH_LIMIT_MS = 5_000;
const SESSION_ID = 'e2e-real';

const modelsDir = process.env.DICTATION_MODELS_DIR;

/** Reads a 16-bit mono WAV, walking its chunks to the data chunk. */
async function readWav(path) {
  const bytes = await readFile(path);
  let offset = 12;
  while (bytes.toString('ascii', offset, offset + 4) !== 'data') {
    offset += 8 + bytes.readUInt32LE(offset + 4);
  }
  const length = bytes.readUInt32LE(offset + 4) / 2;
  return Float32Array.from({ length }, (_, i) => bytes.readInt16LE(offset + 8 + i * 2) / 32768);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const seconds = (ms) => (ms / 1000).toFixed(1);

test(
  'real models dictate a 40 s Czech recording at real-time pace',
  { skip: !modelsDir && 'DICTATION_MODELS_DIR is not set', timeout: 300_000 },
  async () => {
    // Arrange
    const config = resolveConfig({ language: 'cs' });
    const models = new ModelStore({ dir: modelsDir });
    await models.ensure();
    const recognizer = new Recognizer({ models, config: () => config });
    const logger = { info() {}, warn: console.warn, error: console.error };
    const sessions = new SessionManager({ recognizer, textPipeline: () => createTextPipeline(config), logger });
    const audio = await readWav(join(import.meta.dirname, 'fixtures', 'cs-long.wav'));
    const chunkCount = Math.ceil(audio.length / CHUNK_SAMPLES);
    const phrases = [];
    const startedAt = Date.now();
    const collect = (delivered) => {
      const now = Date.now();
      for (const phrase of delivered) {
        phrases.push(phrase);
        console.log(
          `phrase ${phrase.index} delivered at ${seconds(now - startedAt)} s, ${seconds(now - lastChunkAt)} s after the last chunk was sent`,
        );
      }
    };
    let lastChunkAt = startedAt;

    // Act: one chunk every 500 ms, without waiting for the answer of the previous one
    const feeds = [];
    for (let seq = 0; seq < chunkCount; seq += 1) {
      await sleep(Math.max(0, startedAt + seq * CHUNK_MS - Date.now()));
      lastChunkAt = Date.now();
      const samples = audio.subarray(seq * CHUNK_SAMPLES, (seq + 1) * CHUNK_SAMPLES);
      feeds.push(sessions.feed({ sessionId: SESSION_ID, seq, audio: { value: encodePcm16(samples) } }).then((r) => collect(r.phrases)));
    }
    const finishStartedAt = Date.now();
    await Promise.all(feeds);
    let done = false;
    while (!done) {
      const result = await sessions.finish({ sessionId: SESSION_ID, chunks: chunkCount });
      collect(result.phrases);
      done = result.done;
    }
    const finishMs = Date.now() - finishStartedAt;
    recognizer.dispose();
    console.log(`finish done ${seconds(finishMs)} s after the last chunk; ${phrases.length} phrases`);

    // Assert
    const text = [...phrases].sort((a, b) => a.index - b.index).map((p) => p.text).join(' ');
    console.log(text);
    assert.deepEqual(
      phrases.map((p) => p.index).sort((a, b) => a - b),
      phrases.map((_, i) => i),
      'phrase indexes run from 0 without gaps or repeats',
    );
    assert.ok(phrases.length >= 3, `expected at least 3 phrases, got ${phrases.length}`);
    assert.ok(phrases.every((p) => !p.failed), 'no phrase failed');
    assert.match(text, /marž/i);
    assert.match(text, /30|třicet/i);
    assert.ok(finishMs < FINISH_LIMIT_MS, `finish took ${finishMs} ms, limit ${FINISH_LIMIT_MS} ms`);
  },
);
