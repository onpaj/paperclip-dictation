import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, readdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MODEL_FILES, defaultModelsDir, ModelStore } from '../src/server/models.js';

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

test('reports increasing percent while downloading', async () => {
  await withDir(async (dir) => {
    const store = new ModelStore({ dir, fetch: makeFetch(serve()).fetch, files: makeFiles() });
    const seen = [];
    const p = store.ensure();
    seen.push(store.status.percent);
    await p;
    assert.ok(seen[0] <= 100);
    assert.equal(store.status.percent, 100);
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
