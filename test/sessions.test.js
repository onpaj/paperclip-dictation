import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SessionManager,
  SESSION_IDLE_MS,
  MAX_SESSION_SECONDS,
  MAX_SESSION_GRACE_SECONDS,
  ACTION_WAIT_MS,
} from '../src/server/sessions.js';
import { DictationError } from '../src/shared/errors.js';
import {
  RATE,
  FRAME,
  deferred,
  flush,
  fakeRecognizer,
  fakeLogger,
  chunksOf,
  speechSamples,
} from './helpers/session-fakes.js';

/** Two phrases: speech 1 s, pause 1 s, speech 1 s, pause 1 s. */
const TWO_PHRASES = chunksOf([
  [true, 1],
  [false, 1],
  [true, 1],
  [false, 1],
]);

/** Without a timeout: finish waits until it completes, a chunk without its seq 0 gives up at once. */
const noTimeout = (ms) => (ms === ACTION_WAIT_MS ? new Promise(() => {}) : Promise.resolve());

function setup({ recognizer = fakeRecognizer(), wait = noTimeout, clock = { now: 0 } } = {}) {
  const logger = fakeLogger();
  const manager = new SessionManager({
    recognizer,
    textPipeline: () => (text) => text.replace('um ', ''),
    now: () => clock.now,
    logger,
    wait,
  });
  return { manager, recognizer, logger, clock };
}

async function feedAll(manager, sessionId, chunks, from = 0) {
  const phrases = [];
  for (let seq = from; seq < chunks.length; seq += 1) {
    const result = await manager.feed({ sessionId, seq, audio: chunks[seq] });
    phrases.push(...result.phrases);
  }
  return phrases;
}

test('delivers phrases in index order across feeds', async () => {
  const { manager, recognizer } = setup();

  const early = await feedAll(manager, 's', TWO_PHRASES.slice(0, 4));
  assert.deepEqual(early, []);
  assert.equal(recognizer.calls.length, 1);
  recognizer.calls[0].resolve('um první');
  await flush();
  const middle = await manager.feed({ sessionId: 's', seq: 4, audio: TWO_PHRASES[4] });
  assert.deepEqual(middle.phrases, [{ index: 0, text: 'první' }]);
  assert.equal(middle.pending, 0);

  await feedAll(manager, 's', TWO_PHRASES, 5);
  assert.equal(recognizer.calls.length, 2);
  const pending = await manager.feed({ sessionId: 's', seq: 7, audio: TWO_PHRASES[7] });
  assert.equal(pending.pending, 1);
  assert.ok(pending.silentMs >= 900, `silentMs ${pending.silentMs}`);
  recognizer.calls[1].resolve('druhá');
  const done = await manager.finish({ sessionId: 's', chunks: TWO_PHRASES.length });

  assert.deepEqual(done, { phrases: [{ index: 1, text: 'druhá' }], done: true });
});

test('processes out-of-order chunks in seq order', async () => {
  const { manager, recognizer } = setup({ recognizer: fakeRecognizer({ auto: true }) });
  const chunks = chunksOf([
    [true, 1],
    [false, 1],
  ]);

  const second = manager.feed({ sessionId: 's', seq: 1, audio: chunks[1] });
  await manager.feed({ sessionId: 's', seq: 0, audio: chunks[0] });
  await second;
  await manager.feed({ sessionId: 's', seq: 3, audio: chunks[3] });
  await manager.feed({ sessionId: 's', seq: 2, audio: chunks[2] });
  const result = await manager.finish({ sessionId: 's', chunks: 4 });

  assert.equal(recognizer.calls.length, 1);
  const phrase = recognizer.calls[0].pcm;
  assert.notEqual(phrase[0], 0, 'the phrase starts with the speech of seq 0, not the silence of seq 1');
  assert.equal(speechSamples(phrase), RATE);
  assert.equal(result.done, true);
});

test('ignores a duplicate seq', async () => {
  const { manager, recognizer } = setup({ recognizer: fakeRecognizer({ auto: true }) });

  await feedAll(manager, 's', TWO_PHRASES.slice(0, 2));
  await manager.feed({ sessionId: 's', seq: 0, audio: TWO_PHRASES[0] });
  await manager.feed({ sessionId: 's', seq: 1, audio: TWO_PHRASES[1] });
  await feedAll(manager, 's', TWO_PHRASES, 2);
  const result = await manager.finish({ sessionId: 's', chunks: TWO_PHRASES.length });

  assert.equal(recognizer.vads.length, 1, 'a repeated seq 0 does not open a second session');
  assert.equal(recognizer.calls.length, 2);
  assert.deepEqual(
    recognizer.calls.map((call) => speechSamples(call.pcm)),
    [RATE, RATE],
    'each phrase holds 1 s of speech, so no chunk was processed twice',
  );
  assert.equal(result.done, true);
});

test('finish waits for all chunks and phrases and returns done: true', async () => {
  const { manager, recognizer } = setup();

  await feedAll(manager, 's', [TWO_PHRASES[0], TWO_PHRASES[1], TWO_PHRASES[2]]);
  const finishing = manager.finish({ sessionId: 's', chunks: 5 });
  await manager.feed({ sessionId: 's', seq: 4, audio: TWO_PHRASES[4] });
  await manager.feed({ sessionId: 's', seq: 3, audio: TWO_PHRASES[3] });
  await flush();
  assert.equal(recognizer.calls.length, 2, 'the open phrase is flushed after the last chunk');
  recognizer.calls[0].resolve('jedna');
  recognizer.calls[1].resolve('dva');
  const result = await finishing;

  assert.deepEqual(result, {
    phrases: [
      { index: 0, text: 'jedna' },
      { index: 1, text: 'dva' },
    ],
    done: true,
  });
  assert.equal(recognizer.vads[0].disposed, true);
  await assert.rejects(manager.finish({ sessionId: 's', chunks: 5 }), { code: 'unknown-session' });
});

test('finish returns done: false after ACTION_WAIT_MS and a second finish completes it', async () => {
  const waits = [];
  const wait = (ms) => {
    const timer = deferred();
    waits.push({ ms, ...timer });
    return timer.promise;
  };
  const { manager, recognizer } = setup({ wait });
  await feedAll(manager, 's', TWO_PHRASES);
  recognizer.calls[0].resolve('jedna');

  const first = manager.finish({ sessionId: 's', chunks: TWO_PHRASES.length });
  await flush();
  waits.at(-1).resolve();
  const timedOut = await first;
  assert.equal(waits.at(-1).ms, ACTION_WAIT_MS);
  assert.deepEqual(timedOut, { phrases: [{ index: 0, text: 'jedna' }], done: false });

  const second = manager.finish({ sessionId: 's', chunks: TWO_PHRASES.length });
  recognizer.calls[1].resolve('dva');
  assert.deepEqual(await second, { phrases: [{ index: 1, text: 'dva' }], done: true });
});

test('finish counts the time spent waiting for the session to open against ACTION_WAIT_MS', async () => {
  const waits = [];
  const wait = (ms) => {
    const timer = deferred();
    waits.push({ ms, ...timer });
    return timer.promise;
  };
  const opening = deferred();
  const recognizer = fakeRecognizer({ createVad: () => opening.promise });
  const { manager, clock } = setup({ recognizer, wait });

  const feeding = manager.feed({ sessionId: 's', seq: 0, audio: TWO_PHRASES[0] });
  const finishing = manager.finish({ sessionId: 's', chunks: 2 });
  await flush();
  clock.now += 5_000;
  opening.resolve(await fakeRecognizer().createVad());
  await feeding;
  await flush();

  assert.deepEqual(waits.map(({ ms }) => ms), [ACTION_WAIT_MS - 5_000]);
  waits[0].resolve();
  assert.deepEqual(await finishing, { phrases: [], done: false });
});

test('finish waits no more once the deadline has passed', async () => {
  const waits = [];
  const wait = (ms) => {
    waits.push(ms);
    return ms <= 0 ? Promise.resolve() : new Promise(() => {});
  };
  const opening = deferred();
  const recognizer = fakeRecognizer({ createVad: () => opening.promise });
  const { manager, clock } = setup({ recognizer, wait });

  const feeding = manager.feed({ sessionId: 's', seq: 0, audio: TWO_PHRASES[0] });
  const finishing = manager.finish({ sessionId: 's', chunks: 2 });
  await flush();
  clock.now += ACTION_WAIT_MS + 1;
  opening.resolve(await fakeRecognizer().createVad());
  await feeding;

  assert.deepEqual(await finishing, { phrases: [], done: false });
  assert.deepEqual(waits, [0]);
});

test('reports model-downloading while models are not ready', async () => {
  const recognizer = fakeRecognizer({
    createVad: async () => {
      throw new DictationError('model-downloading');
    },
  });
  const { manager } = setup({ recognizer });

  await assert.rejects(manager.feed({ sessionId: 's', seq: 0, audio: TWO_PHRASES[0] }), {
    code: 'model-downloading',
  });
  await assert.rejects(manager.feed({ sessionId: 's', seq: 1, audio: TWO_PHRASES[1] }), {
    code: 'unknown-session',
  });
});

test('rejects unknown sessions', async () => {
  const { manager } = setup();

  await assert.rejects(manager.feed({ sessionId: 'x', seq: 3, audio: TWO_PHRASES[0] }), {
    code: 'unknown-session',
  });
  await assert.rejects(manager.finish({ sessionId: 'x', chunks: 3 }), { code: 'unknown-session' });
  assert.doesNotThrow(() => manager.cancel({ sessionId: 'x' }));
});

test('drops idle sessions on sweep', async () => {
  const { manager, recognizer, clock } = setup();
  await manager.feed({ sessionId: 'old', seq: 0, audio: TWO_PHRASES[0] });
  clock.now = 30_000;
  await manager.feed({ sessionId: 'new', seq: 0, audio: TWO_PHRASES[0] });

  clock.now = SESSION_IDLE_MS;
  manager.sweep();
  await flush();

  await assert.rejects(manager.feed({ sessionId: 'old', seq: 1, audio: TWO_PHRASES[1] }), {
    code: 'unknown-session',
  });
  const kept = await manager.feed({ sessionId: 'new', seq: 1, audio: TWO_PHRASES[1] });
  assert.deepEqual(kept.phrases, []);
  assert.deepEqual(
    recognizer.vads.map((vad) => vad.disposed),
    [true, false],
  );
});

async function feedFullLength(manager, silence) {
  const chunkCount = MAX_SESSION_SECONDS * 2;
  for (let seq = 0; seq < chunkCount; seq += 1) {
    await manager.feed({ sessionId: 's', seq, audio: silence });
  }
  return chunkCount;
}

test('throws too-long clearly past 600 s of audio', async () => {
  const { manager } = setup({ recognizer: fakeRecognizer({ auto: true }) });
  const [silence] = chunksOf([[false, 0.5]]);
  const chunkCount = await feedFullLength(manager, silence);
  const graceChunks = MAX_SESSION_GRACE_SECONDS * 2;

  for (let extra = 0; extra < graceChunks; extra += 1) {
    await manager.feed({ sessionId: 's', seq: chunkCount + extra, audio: silence });
  }

  await assert.rejects(manager.feed({ sessionId: 's', seq: chunkCount + graceChunks, audio: silence }), {
    code: 'too-long',
  });
});

test('a partial last chunk just past 600 s is trimmed and the session finishes', async () => {
  const { manager, recognizer } = setup({ recognizer: fakeRecognizer({ auto: true }) });
  const [silence] = chunksOf([[false, 0.5]]);
  const [partial] = chunksOf([[true, 0.25]]);
  const chunkCount = await feedFullLength(manager, silence);

  await manager.feed({ sessionId: 's', seq: chunkCount, audio: partial });
  const done = await manager.finish({ sessionId: 's', chunks: chunkCount + 1 });

  assert.equal(done.done, true);
  const decoded = recognizer.calls.reduce((sum, call) => sum + call.pcm.length, 0);
  assert.ok(decoded <= MAX_SESSION_SECONDS * RATE, `decoded ${decoded} samples`);
});

test('a failed decode yields an empty failed phrase and later phrases still arrive', async () => {
  const { manager, recognizer, logger } = setup();
  await feedAll(manager, 's', TWO_PHRASES);
  recognizer.calls[0].reject(new Error('native error'));
  recognizer.calls[1].resolve('dva');

  const result = await manager.finish({ sessionId: 's', chunks: TWO_PHRASES.length });

  assert.deepEqual(result.phrases, [
    { index: 0, text: '', failed: true },
    { index: 1, text: 'dva' },
  ]);
  const failure = logger.entries.find((entry) => entry.meta?.code === 'transcription-failed');
  assert.equal(typeof failure.meta.ms, 'number');
  assert.equal(JSON.stringify(logger.entries).includes('dva'), false, 'no transcript in the log');
});

test('empty text after the pipeline is still delivered', async () => {
  const { manager, recognizer } = setup();
  await feedAll(manager, 's', TWO_PHRASES);
  recognizer.calls[0].resolve('um ');
  recognizer.calls[1].resolve('dva');

  const result = await manager.finish({ sessionId: 's', chunks: TWO_PHRASES.length });

  assert.deepEqual(result.phrases, [
    { index: 0, text: '' },
    { index: 1, text: 'dva' },
  ]);
});

test('logs vad-failed once per session', async () => {
  const recognizer = fakeRecognizer({ auto: true });
  const broken = {
    async createVad() {
      const vad = { streamFeed: async () => Promise.reject(new Error('vad down')), dispose() {} };
      return { vad, frameSamples: FRAME };
    },
    transcribe: recognizer.transcribe,
  };
  const { manager, logger } = setup({ recognizer: broken });

  const result = await feedAll(manager, 's', TWO_PHRASES);

  assert.deepEqual(result, []);
  const vadLogs = logger.entries.filter((entry) => entry.meta?.code === 'vad-failed');
  assert.equal(vadLogs.length, 1);
});

test('cancel drops queued phrases and the session', async () => {
  const { manager, recognizer } = setup();
  await feedAll(manager, 's', TWO_PHRASES);
  assert.equal(recognizer.calls.length, 2);

  manager.cancel({ sessionId: 's' });
  recognizer.calls[0].resolve('jedna');
  recognizer.calls[1].resolve('dva');
  await flush();

  assert.equal(recognizer.calls[1].signal.aborted, true, 'queued decodes are told to skip');
  assert.equal(recognizer.vads[0].disposed, true);
  await assert.rejects(manager.finish({ sessionId: 's', chunks: TWO_PHRASES.length }), {
    code: 'unknown-session',
  });
});

test('a VAD stream whose dispose throws is logged on close, with no unhandled rejection', async () => {
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    const vad = {
      streamFeed: async () => ({ probs: [] }),
      streamFlush: async () => ({ probs: [] }),
      dispose() {
        throw new Error('native dispose failed');
      },
    };
    const recognizer = fakeRecognizer({ createVad: async () => ({ vad, frameSamples: FRAME }) });
    const { manager, logger } = setup({ recognizer });
    await manager.feed({ sessionId: 's', seq: 0, audio: TWO_PHRASES[0] });

    manager.cancel({ sessionId: 's' });
    for (let i = 0; i < 5; i += 1) await flush();

    assert.deepEqual(unhandled, []);
    assert.deepEqual(
      logger.entries.filter((entry) => entry.meta?.code === 'dispose-failed').map((entry) => entry.meta),
      [{ code: 'dispose-failed' }],
    );
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});
