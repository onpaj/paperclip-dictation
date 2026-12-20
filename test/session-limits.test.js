import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_SESSION_SECONDS, MAX_SESSION_GRACE_SECONDS, ACTION_WAIT_MS } from '../src/server/sessions.js';
import { RATE, FRAME, deferred, flush, fakeRecognizer, chunksOf } from './helpers/session-fakes.js';
import { TWO_PHRASES, setup } from './helpers/session-manager.js';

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
