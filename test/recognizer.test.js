import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Recognizer } from '../src/server/recognizer.js';
import { ModelStore } from '../src/server/models.js';
import { resolveConfig } from '../src/server/config.js';
import { deferred, fakeLogger, flush } from './helpers/session-fakes.js';

const MINUTE = 60_000;
const PATHS = { parakeet: '/models/parakeet.gguf', vad: '/models/vad.gguf' };

function readyModels(state = 'ready') {
  return { status: { state, percent: state === 'ready' ? 100 : 40 }, ensure: async () => PATHS };
}

/** A fake transcribe-cpp: each ASR run waits for the test to answer it. */
function fakeLoad({ failingDispose = false } = {}) {
  const runs = [];
  const loads = [];
  const disposed = [];
  const dispose = (name) => () => {
    disposed.push(name);
    if (failingDispose) throw new Error(`native dispose of ${name} failed`);
  };
  const load = async (path, options) => {
    loads.push({ path, options });
    const name = path === PATHS.vad ? 'vad' : 'asr';
    return {
      vadInfo: { frameSamples: 512 },
      createVadSession: () => ({ streamFeed: async () => ({ probs: [] }), dispose: dispose('vad-session') }),
      createSession: (sessionOptions) => ({
        run: (pcm, runOptions) => {
          const answer = deferred();
          runs.push({ pcm, sessionOptions, runOptions, ...answer });
          return answer.promise;
        },
        dispose: dispose('asr-session'),
      }),
      dispose: dispose(name),
    };
  };
  return { load, runs, loads, disposed };
}

function makeRecognizer({ config = {}, models = readyModels(), failingDispose = false } = {}) {
  const fake = fakeLoad({ failingDispose });
  const settings = { current: resolveConfig(config) };
  const logger = fakeLogger();
  const recognizer = new Recognizer({ models, config: () => settings.current, load: fake.load, logger });
  return { recognizer, settings, logger, ...fake };
}

const disposeFailures = (logger) => logger.entries.filter((entry) => entry.meta?.code === 'dispose-failed');

afterEach(() => mock.timers.reset());

test('decodes one at a time', async () => {
  const { recognizer, runs } = makeRecognizer({ config: { language: 'cs' } });

  const results = [1, 2, 3].map((n) =>
    recognizer.transcribe(new Float32Array([n])).then(
      (text) => text,
      (error) => error.message,
    ),
  );
  await flush();
  assert.equal(runs.length, 1, 'only the first decode runs');
  assert.deepEqual(runs[0].runOptions, { language: 'cs' });

  runs[0].resolve({ text: ' první ' });
  await flush();
  assert.equal(runs.length, 2);
  runs[1].reject(new Error('decode failed'));
  await flush();
  assert.equal(runs.length, 3, 'a failed decode does not stop the queue');
  runs[2].resolve({ text: 'třetí' });

  assert.deepEqual(await Promise.all(results), ['první', 'decode failed', 'třetí']);
  assert.deepEqual([...runs.map((run) => run.pcm[0])], [1, 2, 3]);
  recognizer.dispose();
});

test('passes threads to the session and no language for auto', async () => {
  const { recognizer, runs, loads } = makeRecognizer({ config: { threads: 6 } });

  const result = recognizer.transcribe(new Float32Array(1));
  await flush();
  runs[0].resolve({ text: 'ok' });
  await result;

  assert.deepEqual(runs[0].sessionOptions, { nThreads: 6 });
  assert.deepEqual(runs[0].runOptions, {});
  assert.equal(loads[0].path, PATHS.parakeet);
  recognizer.dispose();
});

test('unloads after keepLoadedMinutes idle', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { recognizer, runs, loads, disposed } = makeRecognizer({ config: { keepLoadedMinutes: 15 } });

  const first = recognizer.transcribe(new Float32Array(1));
  await flush();
  runs[0].resolve({ text: 'a' });
  await first;
  mock.timers.tick(15 * MINUTE - 1);
  assert.deepEqual(disposed, []);
  mock.timers.tick(1);
  assert.deepEqual(disposed, ['asr-session', 'asr']);

  const second = recognizer.transcribe(new Float32Array(1));
  await flush();
  runs[1].resolve({ text: 'b' });
  await second;
  assert.equal(loads.length, 2, 'the next call loads again');
  recognizer.dispose();
});

test('keepLoadedMinutes 0 unloads after each call', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { recognizer, runs, disposed } = makeRecognizer({ config: { keepLoadedMinutes: 0 } });

  const result = recognizer.transcribe(new Float32Array(1));
  await flush();
  runs[0].resolve({ text: 'a' });
  await result;
  mock.timers.tick(0);

  assert.deepEqual(disposed, ['asr-session', 'asr']);
});

test('keeps the models while a VAD session is open', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { recognizer, loads, disposed } = makeRecognizer({ config: { keepLoadedMinutes: 1 } });

  const { vad, frameSamples } = await recognizer.createVad();
  assert.equal(frameSamples, 512);
  assert.deepEqual(loads[0], { path: PATHS.vad, options: { backend: 'cpu' } });
  mock.timers.tick(10 * MINUTE);
  assert.deepEqual(disposed, []);

  vad.dispose();
  assert.deepEqual(disposed, ['vad-session']);
  mock.timers.tick(MINUTE);
  assert.deepEqual(disposed, ['vad-session', 'vad']);
});

test('a VAD session whose dispose throws still releases its hold, and the models unload', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { recognizer, disposed, logger } = makeRecognizer({ config: { keepLoadedMinutes: 1 }, failingDispose: true });

  const { vad } = await recognizer.createVad();
  assert.doesNotThrow(() => vad.dispose());
  assert.deepEqual(disposed, ['vad-session']);
  assert.doesNotThrow(() => mock.timers.tick(MINUTE));

  assert.deepEqual(disposed, ['vad-session', 'vad']);
  assert.equal(disposeFailures(logger).length, 2);
  assert.ok(!JSON.stringify(logger.entries).includes('native dispose'), 'codes only');
});

test('the idle unload never throws when a native dispose does, and the next call loads again', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { recognizer, runs, loads, disposed, logger } = makeRecognizer({
    config: { keepLoadedMinutes: 1 },
    failingDispose: true,
  });

  const first = recognizer.transcribe(new Float32Array(1));
  await flush();
  runs[0].resolve({ text: 'a' });
  await first;
  assert.doesNotThrow(() => mock.timers.tick(MINUTE));
  assert.deepEqual(disposed, ['asr-session', 'asr']);
  assert.equal(disposeFailures(logger).length, 2);

  const second = recognizer.transcribe(new Float32Array(1));
  await flush();
  runs[1].resolve({ text: 'b' });
  assert.equal(await second, 'b');
  assert.equal(loads.length, 2);
  assert.doesNotThrow(() => recognizer.dispose());
});

test('reloads after a threads change', async () => {
  const { recognizer, runs, loads, disposed, settings } = makeRecognizer({ config: { threads: 4 } });

  const first = recognizer.transcribe(new Float32Array(1));
  await flush();
  runs[0].resolve({ text: 'a' });
  await first;
  settings.current = resolveConfig({ threads: 2 });
  const second = recognizer.transcribe(new Float32Array(1));
  await flush();
  runs[1].resolve({ text: 'b' });
  await second;

  assert.equal(loads.length, 2);
  assert.deepEqual(disposed, ['asr-session', 'asr']);
  assert.deepEqual(runs[1].sessionOptions, { nThreads: 2 });
  recognizer.dispose();
});

test('createVad reports model-downloading and model-failed', async () => {
  const downloading = makeRecognizer({ models: readyModels('downloading') });
  await assert.rejects(downloading.recognizer.createVad(), { code: 'model-downloading' });
  await assert.rejects(downloading.recognizer.transcribe(new Float32Array(1)), { code: 'model-downloading' });

  const failed = makeRecognizer({ models: readyModels('error') });
  await assert.rejects(failed.recognizer.createVad(), { code: 'model-failed' });
  assert.equal(downloading.loads.length + failed.loads.length, 0);
});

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

const modelsDir = process.env.DICTATION_MODELS_DIR;

test('real model transcribes Czech', { skip: !modelsDir && 'DICTATION_MODELS_DIR is not set' }, async () => {
  const models = new ModelStore({ dir: modelsDir });
  await models.ensure();
  const recognizer = new Recognizer({ models, config: () => resolveConfig({ language: 'cs' }) });

  const text = await recognizer.transcribe(await readWav(join(import.meta.dirname, 'fixtures', 'cs-short.wav')));
  recognizer.dispose();

  assert.match(text, /objednávku/i);
  assert.match(text, /12/);
});
