import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, readdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MODEL_FILES, STALL_TIMEOUT_MS, defaultModelsDir, ModelStore } from '../src/server/models.js';

const sha = (buf) => createHash('sha256').update(buf).digest('hex');

const BODIES = { parakeet: Buffer.from('parakeet-body-bytes'), vad: Buffer.from('vad-bytes') };

function makeFiles(bodies = BODIES) {
  return {
    parakeet: { name: 'p.gguf', url: 'https://example.test/p', sizeBytes: bodies.parakeet.length, sha256: sha(bodies.parakeet) },
    vad: { name: 'v.gguf', url: 'https://example.test/v', sizeBytes: bodies.vad.length, sha256: sha(bodies.vad) },
  };
}

/** Fake fetch serving `served` bodies by URL, in two chunks. */
function makeFetch(served) {
  const calls = [];
  const fetch = async (url) => {
    calls.push(url);
    const body = served[url];
    if (!body) return new Response('nope', { status: 404 });
    const mid = Math.floor(body.length / 2);
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(body.subarray(0, mid));
        c.enqueue(body.subarray(mid));
        c.close();
      },
    });
    return new Response(stream, { status: 200 });
  };
  return { fetch, calls };
}

const serve = () => ({ 'https://example.test/p': BODIES.parakeet, 'https://example.test/v': BODIES.vad });

async function withDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'models-test-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('pinned model entries carry the expected sizes and hashes', () => {
  assert.equal(MODEL_FILES.parakeet.sizeBytes, 739508576);
  assert.equal(MODEL_FILES.vad.sizeBytes, 1241056);
  assert.equal(MODEL_FILES.parakeet.sha256, '5859f77944efcd8eafa23a6350731960b2b55b2203df51f319665c807d802cc7');
  assert.equal(MODEL_FILES.vad.sha256, '0d871a800c420fdd5d1b17a3aea4296d1c39608f0ff4a9295eb76457eb1c88e6');
});

test('defaultModelsDir honours XDG_DATA_HOME', () => {
  const prev = process.env.XDG_DATA_HOME;
  process.env.XDG_DATA_HOME = '/x/data';
  try {
    assert.equal(defaultModelsDir(), join('/x/data', 'paperclip-dictation', 'models'));
  } finally {
    if (prev === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = prev;
  }
});

test('status is downloading at 0 before ensure()', async () => {
  await withDir(async (dir) => {
    const store = new ModelStore({ dir, fetch: makeFetch({}).fetch, files: makeFiles() });
    assert.deepEqual(store.status, { state: 'downloading', percent: 0 });
  });
});

test('downloads, verifies and returns paths', async () => {
  await withDir(async (dir) => {
    const { fetch, calls } = makeFetch(serve());
    const store = new ModelStore({ dir, fetch, files: makeFiles() });
    const paths = await store.ensure();
    assert.deepEqual(paths, { parakeet: join(dir, 'p.gguf'), vad: join(dir, 'v.gguf') });
    assert.deepEqual(await readFile(paths.parakeet), BODIES.parakeet);
    assert.equal(calls.length, 2);
    assert.deepEqual(store.status, { state: 'ready', percent: 100 });
  });
});

test('percent counts bytes over both files, never decreases and stays below 100 until the end', async () => {
  await withDir(async (dir) => {
    const bodies = { parakeet: Buffer.alloc(90, 1), vad: Buffer.alloc(10, 2) };
    const files = makeFiles(bodies);
    const chunkSizes = { 'https://example.test/p': 30, 'https://example.test/v': 5 };
    const served = { 'https://example.test/p': bodies.parakeet, 'https://example.test/v': bodies.vad };
    const samples = [];
    let store;
    const fetch = async (url) => {
      const body = served[url];
      const step = chunkSizes[url];
      let offset = 0;
      const stream = new ReadableStream({
        async pull(controller) {
          // let the consumer finish processing the previous chunk before sampling
          await new Promise((resolve) => setImmediate(resolve));
          samples.push(store.status.percent);
          if (offset >= body.length) return controller.close();
          controller.enqueue(body.subarray(offset, offset + step));
          offset += step;
        },
      });
      return new Response(stream, { status: 200 });
    };
    store = new ModelStore({ dir, fetch, files });
    await store.ensure();

    // parakeet: 0, 30, 60, then the close pull sees 90 (its share of 100 bytes);
    // vad: 90, 95, then the close pull reads 100 capped to 99 until verification
    assert.deepEqual(samples, [0, 30, 60, 90, 90, 95, 99]);
    for (let i = 1; i < samples.length; i++) assert.ok(samples[i] >= samples[i - 1]);
    assert.ok(samples.every((v) => v < 100));
    assert.deepEqual(store.status, { state: 'ready', percent: 100 });
  });
});

test('skips files already present with the right size', async () => {
  await withDir(async (dir) => {
    await writeFile(join(dir, 'p.gguf'), BODIES.parakeet);
    await writeFile(join(dir, 'v.gguf'), BODIES.vad);
    const { fetch, calls } = makeFetch(serve());
    const store = new ModelStore({ dir, fetch, files: makeFiles() });
    await store.ensure();
    assert.equal(calls.length, 0);
    assert.equal(store.status.state, 'ready');
  });
});

test('re-downloads a present file with the wrong size', async () => {
  await withDir(async (dir) => {
    await writeFile(join(dir, 'p.gguf'), 'short');
    await writeFile(join(dir, 'v.gguf'), BODIES.vad);
    const { fetch, calls } = makeFetch(serve());
    await new ModelStore({ dir, fetch, files: makeFiles() }).ensure();
    assert.deepEqual(calls, ['https://example.test/p']);
  });
});

test('rejects a hash mismatch, leaves no file and reports error', async () => {
  await withDir(async (dir) => {
    const files = makeFiles();
    const bad = { ...serve(), 'https://example.test/v': Buffer.from('VAD-BYTES') };
    const store = new ModelStore({ dir, fetch: makeFetch(bad).fetch, files });
    await assert.rejects(store.ensure());
    assert.equal(store.status.state, 'error');
    assert.match(store.status.message, /v\.gguf/);
    const left = await readdir(dir);
    assert.ok(!left.includes('v.gguf'));
    assert.ok(!left.some((n) => n.endsWith('.part')));
  });
});

test('rejects a size mismatch and an HTTP error', async () => {
  await withDir(async (dir) => {
    const short = { ...serve(), 'https://example.test/p': Buffer.from('tiny') };
    const s1 = new ModelStore({ dir, fetch: makeFetch(short).fetch, files: makeFiles() });
    await assert.rejects(s1.ensure());
    assert.match(s1.status.message, /p\.gguf/);
    const s2 = new ModelStore({ dir, fetch: makeFetch({}).fetch, files: makeFiles() });
    await assert.rejects(s2.ensure());
    assert.equal(s2.status.state, 'error');
    assert.ok(!(await readdir(dir)).some((n) => n.endsWith('.part')));
  });
});

test('one ensure() runs at a time', async () => {
  await withDir(async (dir) => {
    const { fetch, calls } = makeFetch(serve());
    const store = new ModelStore({ dir, fetch, files: makeFiles() });
    const [a, b] = await Promise.all([store.ensure(), store.ensure()]);
    assert.deepEqual(a, b);
    assert.equal(calls.length, 2);
  });
});

test('a failed ensure() can be retried', async () => {
  await withDir(async (dir) => {
    let healthy = false;
    const good = makeFetch(serve()).fetch;
    const fetch = (url) => (healthy ? good(url) : Promise.reject(new Error('offline')));
    const store = new ModelStore({ dir, fetch, files: makeFiles() });
    await assert.rejects(store.ensure());
    assert.equal(store.status.state, 'error');
    healthy = true;
    await store.ensure();
    assert.deepEqual(store.status, { state: 'ready', percent: 100 });
  });
});

test('ensure() after success returns the cached paths and status stays ready', async () => {
  await withDir(async (dir) => {
    const { fetch, calls } = makeFetch(serve());
    const store = new ModelStore({ dir, fetch, files: makeFiles() });
    const first = await store.ensure();
    const again = store.ensure();
    assert.deepEqual(store.status, { state: 'ready', percent: 100 });
    assert.deepEqual(await again, first);
    assert.equal(calls.length, 2);
  });
});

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
