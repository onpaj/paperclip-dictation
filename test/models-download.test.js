import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { STALL_TIMEOUT_MS, ModelStore } from '../src/server/models.js';
import { BODIES, makeFiles, withDir } from './helpers/model-fakes.js';

/** Timers the test fires by hand; `fire()` runs every pending callback once. */
function fakeTimers() {
  const pending = new Map();
  let nextId = 0;
  return {
    pending,
    setTimeout(callback, ms) {
      nextId += 1;
      pending.set(nextId, { callback, ms });
      return nextId;
    },
    clearTimeout(id) {
      pending.delete(id);
    },
    fire() {
      const due = [...pending.values()];
      pending.clear();
      due.forEach(({ callback }) => callback());
    },
  };
}

/** Waits until `check()` is true, letting streams and promises run in between. */
async function until(check) {
  for (let i = 0; i < 200 && !check(); i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.ok(check(), 'condition never became true');
}

test('a download whose headers never come is aborted after STALL_TIMEOUT_MS', async () => {
  await withDir(async (dir) => {
    const timers = fakeTimers();
    let signal;
    const fetch = (url, options) => {
      signal = options.signal;
      return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    };
    const store = new ModelStore({ dir, fetch, files: makeFiles(), timers });
    const result = store.ensure();
    await until(() => timers.pending.size > 0);
    assert.deepEqual([...timers.pending.values()].map(({ ms }) => ms), [STALL_TIMEOUT_MS]);
    timers.fire();
    await assert.rejects(result, /stalled/);
    assert.equal(signal.aborted, true);
    assert.equal(store.status.state, 'error');
    assert.equal(STALL_TIMEOUT_MS, 60_000);
  });
});

test('a body that stops sending is aborted after STALL_TIMEOUT_MS, and each chunk restarts the wait', async () => {
  await withDir(async (dir) => {
    const timers = fakeTimers();
    let cancelled = false;
    let sent = 0;
    const fetch = async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            if (sent >= 2) return new Promise(() => {});
            sent += 1;
            controller.enqueue(BODIES.parakeet.subarray(0, 2));
            return undefined;
          },
          cancel() {
            cancelled = true;
          },
        }),
        { status: 200 },
      );
    const store = new ModelStore({ dir, fetch, files: makeFiles(), timers });
    const result = store.ensure();
    await until(() => sent === 2 && store.status.percent > 0);
    assert.equal(timers.pending.size, 1, 'one stall timer, restarted per chunk');
    timers.fire();
    await assert.rejects(result, /stalled/);
    assert.equal(cancelled, true);
    assert.equal(store.status.state, 'error');
    assert.ok(!(await readdir(dir)).some((name) => name.endsWith('.part')));
  });
});

test('a body larger than sizeBytes is aborted as soon as it passes the size', async () => {
  await withDir(async (dir) => {
    const files = makeFiles();
    let pulls = 0;
    const fetch = async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            pulls += 1;
            if (pulls > 50) return controller.close();
            controller.enqueue(Buffer.alloc(files.parakeet.sizeBytes, 7));
            return undefined;
          },
        }),
        { status: 200 },
      );
    const store = new ModelStore({ dir, fetch, files, timers: fakeTimers() });
    await assert.rejects(store.ensure(), /p\.gguf/);
    assert.ok(pulls < 10, `${pulls} pulls`);
  });
});

test('the body of a non-OK response is cancelled', async () => {
  await withDir(async (dir) => {
    let cancelled = false;
    const fetch = async () =>
      new Response(
        new ReadableStream({
          pull() {
            return new Promise(() => {});
          },
          cancel() {
            cancelled = true;
          },
        }),
        { status: 503 },
      );
    const store = new ModelStore({ dir, fetch, files: makeFiles(), timers: fakeTimers() });
    await assert.rejects(store.ensure(), /HTTP 503/);
    assert.equal(cancelled, true);
  });
});
