/** Fakes for the model store tests: small model files, a fake fetch and a temporary folder. */
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

export const sha = (buf) => createHash('sha256').update(buf).digest('hex');

export const BODIES = { parakeet: Buffer.from('parakeet-body-bytes'), vad: Buffer.from('vad-bytes') };

export function makeFiles(bodies = BODIES) {
  return {
    parakeet: { name: 'p.gguf', url: 'https://example.test/p', sizeBytes: bodies.parakeet.length, sha256: sha(bodies.parakeet) },
    vad: { name: 'v.gguf', url: 'https://example.test/v', sizeBytes: bodies.vad.length, sha256: sha(bodies.vad) },
  };
}

/** Fake fetch serving `served` bodies by URL, in two chunks. */
export function makeFetch(served) {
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

export const serve = () => ({ 'https://example.test/p': BODIES.parakeet, 'https://example.test/v': BODIES.vad });

export async function withDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'models-test-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
