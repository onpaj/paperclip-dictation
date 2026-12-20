import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deferred, makeSession, settle } from './helpers/ui-session-fakes.js';
import { messageFor } from '../src/ui/messages.js';
import { MAX_SECONDS } from '../src/ui/session.js';

const phrase = (index, text) => ({ index, text });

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
