import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deferred, makeSession, settle } from './helpers/ui-session-fakes.js';
import { CaptureError } from '../src/ui/capture.js';
import { messageFor } from '../src/ui/messages.js';
import { MAX_SECONDS, createSessionId } from '../src/ui/session.js';

const phrase = (index, text) => ({ index, text });

test('each chunk is fed with its seq and base64 audio, at most 2 in flight', async () => {
  const answers = [];
  const fake = makeSession({
    feed: () => {
      const answer = deferred();
      answers.push(answer);
      return answer.promise;
    },
  });
  await fake.session.start();
  assert.equal(fake.states.at(-1), 'recording');
  fake.chunk();
  fake.chunk();
  fake.chunk();
  assert.equal(fake.calls.feed.length, 2);
  const [first] = fake.calls.feed;
  assert.match(first.sessionId, /^[0-9a-f-]{36}$/);
  assert.equal(first.seq, 0);
  assert.equal(typeof first.audio.value, 'string');
  assert.equal(first.audio.value.length, Math.ceil((8000 * 2) / 3) * 4);
  answers[0].resolve({ phrases: [], pending: 0, silentMs: 0 });
  await settle();
  assert.deepEqual(fake.calls.feed.map((call) => call.seq), [0, 1, 2]);
  fake.session.cancel();
});

test('phrases are inserted in index order, later ones held, empty ones skipped', async () => {
  const answers = [];
  const fake = makeSession({
    feed: () => {
      const answer = deferred();
      answers.push(answer);
      return answer.promise;
    },
  });
  await fake.session.start();
  fake.chunk();
  fake.chunk();
  answers[1].resolve({ phrases: [phrase(1, ''), phrase(2, 'dva')], pending: 0, silentMs: 0 });
  await settle();
  assert.deepEqual(fake.inserted, []);
  answers[0].resolve({ phrases: [phrase(0, 'nula')], pending: 0, silentMs: 0 });
  await settle();
  assert.deepEqual(fake.inserted, ['nula', 'dva']);
  fake.session.cancel();
});

test('stop waits for the feeds, then calls finish until done and inserts its phrases', async () => {
  const feedAnswer = deferred();
  const finishAnswers = [
    { phrases: [phrase(0, 'a')], done: false },
    { phrases: [phrase(1, 'b')], done: true },
  ];
  const fake = makeSession({
    feed: () => feedAnswer.promise,
    finish: async () => finishAnswers.shift(),
  });
  await fake.session.start();
  fake.chunk();
  const stopped = fake.session.stop();
  await settle();
  assert.equal(fake.capture.stopped, 1);
  assert.equal(fake.calls.finish.length, 0);
  assert.equal(fake.states.at(-1), 'working');
  feedAnswer.resolve({ phrases: [], pending: 1, silentMs: 0 });
  await stopped;
  assert.equal(fake.calls.finish.length, 2);
  assert.deepEqual(fake.calls.finish[0], { sessionId: fake.calls.feed[0].sessionId, chunks: 1 });
  assert.deepEqual(fake.inserted, ['a', 'b']);
  assert.equal(fake.states.at(-1), 'idle');
  assert.equal(fake.bubble.messages.length, 0);
  assert.ok(fake.bubble.hidden >= 1);
});

test('the session stops itself after the configured silence', async () => {
  const fake = makeSession({
    settings: { stopAfterSilenceSeconds: 2 },
    feed: async () => ({ phrases: [], pending: 0, silentMs: 2000 }),
  });
  await fake.session.start();
  fake.chunk();
  await settle();
  await settle();
  assert.equal(fake.calls.finish.length, 1);
  assert.equal(fake.states.at(-1), 'idle');
});

test('a silence limit of 0 never stops the session', async () => {
  const fake = makeSession({
    settings: { stopAfterSilenceSeconds: 0 },
    feed: async () => ({ phrases: [], pending: 0, silentMs: 500_000 }),
  });
  await fake.session.start();
  fake.chunk();
  await settle();
  assert.equal(fake.calls.finish.length, 0);
  fake.session.cancel();
});

test(`the session stops itself after ${MAX_SECONDS} s of audio`, async () => {
  const fake = makeSession();
  await fake.session.start();
  for (let i = 0; i < (MAX_SECONDS * 1000) / 500; i += 1) fake.chunk();
  for (let i = 0; i < 5; i += 1) await settle();
  assert.equal(fake.capture.stopped, 1);
  assert.equal(fake.calls.finish.length, 1);
  assert.equal(fake.calls.finish[0].chunks, (MAX_SECONDS * 1000) / 500);
  assert.deepEqual(fake.bubble.messages, [messageFor('too-long')]);
});

test(`after ${MAX_SECONDS} s the partial last chunk is still fed and its text inserted`, async () => {
  const fullChunks = (MAX_SECONDS * 1000) / 500;
  const fake = makeSession({
    partialLastChunk: 3000,
    finish: async ({ chunks }) => ({ phrases: [phrase(0, `konec ${chunks}`)], done: true }),
  });
  await fake.session.start();
  for (let i = 0; i < fullChunks; i += 1) fake.chunk();
  for (let i = 0; i < 5; i += 1) await settle();
  assert.equal(fake.calls.feed.length, fullChunks + 1);
  assert.equal(fake.calls.feed.at(-1).seq, fullChunks);
  assert.deepEqual(fake.inserted, [`konec ${fullChunks + 1}`]);
  assert.deepEqual(fake.calls.cancel, []);
  assert.deepEqual(fake.bubble.messages, [messageFor('too-long')]);
});

test('a failed phrase shows transcription-failed once at the end', async () => {
  const fake = makeSession({
    feed: async ({ seq }) => ({ phrases: [{ index: seq, text: '', failed: true }], pending: 0, silentMs: 0 }),
  });
  await fake.session.start();
  fake.chunk();
  fake.chunk();
  await settle();
  await fake.session.stop();
  assert.deepEqual(fake.bubble.messages, [messageFor('transcription-failed')]);
});

test('an error answer shows its message, stops capture and ends the session', async () => {
  const fake = makeSession({ feed: async () => ({ error: 'unknown-session' }) });
  await fake.session.start();
  fake.chunk();
  await settle();
  assert.deepEqual(fake.bubble.messages, [messageFor('unknown-session')]);
  assert.equal(fake.capture.stopped, 1);
  assert.equal(fake.states.at(-1), 'idle');
  fake.chunk();
  await fake.session.stop();
  assert.equal(fake.calls.feed.length, 1);
  assert.equal(fake.calls.finish.length, 0);
});

test('a model-downloading answer shows its percent', async () => {
  const fake = makeSession({ feed: async () => ({ error: 'model-downloading', percent: 42 }) });
  await fake.session.start();
  fake.chunk();
  await settle();
  assert.deepEqual(fake.bubble.messages, [messageFor('model-downloading', { percent: 42 })]);
});

test('a rejected action is unreachable', async () => {
  const fake = makeSession({ finish: () => Promise.reject(new Error('bridge timeout')) });
  await fake.session.start();
  await fake.session.stop();
  assert.deepEqual(fake.bubble.messages, [messageFor('unreachable')]);
  assert.equal(fake.states.at(-1), 'idle');
});

test('a microphone error shows its message', async () => {
  const fake = makeSession({ captureError: new CaptureError('mic-denied') });
  await fake.session.start();
  assert.deepEqual(fake.bubble.messages, [messageFor('mic-denied')]);
  assert.equal(fake.states.at(-1), 'idle');
  assert.equal(fake.calls.feed.length, 0);
});

test('cancel stops capture, calls the server cancel and hides the bubble', async () => {
  const fake = makeSession();
  await fake.session.start();
  fake.chunk();
  await settle();
  fake.session.cancel();
  assert.equal(fake.capture.stopped, 1);
  assert.deepEqual(fake.calls.cancel, [{ sessionId: fake.calls.feed[0].sessionId }]);
  assert.equal(fake.calls.finish.length, 0);
  assert.equal(fake.states.at(-1), 'idle');
  assert.ok(fake.bubble.hidden >= 1);
  assert.deepEqual(fake.bubble.messages, []);
});

test('cancel while transcribing stops the finish loop, calls the server cancel and keeps inserted text', async () => {
  const secondFinish = deferred();
  let finishCalls = 0;
  const fake = makeSession({
    finish: () => {
      finishCalls += 1;
      return finishCalls === 1 ? Promise.resolve({ phrases: [phrase(0, 'a')], done: false }) : secondFinish.promise;
    },
  });
  await fake.session.start();
  fake.chunk();
  const stopped = fake.session.stop();
  for (let i = 0; i < 5; i += 1) await settle();
  assert.equal(fake.calls.finish.length, 2);
  assert.equal(fake.states.at(-1), 'working');

  fake.session.cancel();
  secondFinish.resolve({ phrases: [phrase(1, 'b')], done: false });
  await stopped;
  await settle();

  assert.equal(fake.calls.finish.length, 2);
  assert.deepEqual(fake.calls.cancel, [{ sessionId: fake.calls.feed[0].sessionId }]);
  assert.deepEqual(fake.inserted, ['a']);
  assert.ok(fake.bubble.hidden >= 1);
  assert.deepEqual(fake.bubble.messages, []);
  assert.equal(fake.states.at(-1), 'idle');
});

test('a refused insertion stops the session and copies the remaining text', async () => {
  const fake = makeSession({
    insert: (text) => text !== 'dva',
    feed: async ({ seq }) => ({ phrases: [phrase(seq, ['jedna', 'dva', 'tri'][seq])], pending: 0, silentMs: 0 }),
    finish: async () => ({ phrases: [phrase(3, 'ctyri')], done: true }),
  });
  await fake.session.start();
  fake.chunk();
  fake.chunk();
  fake.chunk();
  for (let i = 0; i < 5; i += 1) await settle();
  assert.equal(fake.capture.stopped, 1);
  assert.deepEqual(fake.inserted, ['jedna', 'dva']);
  assert.deepEqual(fake.clipboard.written, ['dva tri ctyri']);
  assert.deepEqual(fake.bubble.messages, [messageFor('insert-failed')]);
  assert.equal(fake.states.at(-1), 'idle');
});

const refusingDva = (extra = {}) => ({
  insert: (text) => text !== 'dva',
  feed: async ({ seq }) => ({ phrases: [phrase(seq, ['jedna', 'dva', 'tri'][seq])], pending: 0, silentMs: 0 }),
  finish: async () => ({ phrases: [phrase(3, 'ctyri')], done: true }),
  ...extra,
});

test('a refused insertion with a failing clipboard keeps the text visible and says so', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const fake = makeSession(refusingDva({ clipboardError: new DOMException('no focus', 'NotAllowedError') }));
  await fake.session.start();
  fake.chunk();
  fake.chunk();
  fake.chunk();
  for (let i = 0; i < 5; i += 1) await settle();
  assert.deepEqual(fake.clipboard.written, []);
  assert.deepEqual(fake.bubble.messages, []);
  assert.deepEqual(fake.bubble.persistent, [{ text: messageFor('insert-failed-no-copy'), detail: 'dva tri ctyri' }]);
  assert.deepEqual(warn.mock.calls[0].arguments, ['Dictation: copying to the clipboard failed', 'NotAllowedError']);
  assert.equal(fake.states.at(-1), 'idle');
});

test('phrases still held when finish is done are inserted in index order', async () => {
  const fake = makeSession({
    finish: async () => ({ phrases: [phrase(3, 'tri'), phrase(1, 'jedna')], done: true }),
  });
  await fake.session.start();
  await fake.session.stop();
  assert.deepEqual(fake.inserted, ['jedna', 'tri']);
});

test('an unexpected capture error warns with its name only and shows the fallback message', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const fake = makeSession({ captureError: Object.assign(new Error('secret detail'), { name: 'InvalidStateError' }) });
  await fake.session.start();
  assert.deepEqual(fake.bubble.messages, [messageFor('capture-failed')]);
  assert.equal(warn.mock.callCount(), 1);
  assert.ok(warn.mock.calls[0].arguments.includes('InvalidStateError'));
  assert.ok(!JSON.stringify(warn.mock.calls[0].arguments).includes('secret detail'));
});

test('an error while handling a feed answer ends the session with a message, not an unhandled rejection', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));
  const fake = makeSession({
    insert: () => {
      throw new TypeError('field is gone');
    },
    feed: async ({ seq }) => ({ phrases: [phrase(seq, 'text')], pending: 0, silentMs: 0 }),
  });
  await fake.session.start();
  fake.chunk();
  for (let i = 0; i < 5; i += 1) await settle();

  assert.deepEqual(unhandled, []);
  assert.deepEqual(fake.bubble.messages, [messageFor('bad-request')]);
  assert.equal(fake.capture.stopped, 1);
  assert.equal(fake.calls.cancel.length, 1);
  assert.equal(fake.states.at(-1), 'idle');
  assert.deepEqual(warn.mock.calls[0].arguments, ['Dictation: a feed answer could not be handled', 'TypeError']);
});

test('session ids are UUID-shaped and need only crypto.getRandomValues', () => {
  let asked = 0;
  const cryptoLike = {
    getRandomValues: (bytes) => {
      asked += 1;
      return bytes.fill(171);
    },
  };
  const id = createSessionId(cryptoLike);
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(asked, 1);
  assert.notEqual(createSessionId(), createSessionId());
});
