import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { workerOptions } from '../build.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

test('build produces manifest, worker and ui', () => {
  execFileSync('node', ['build.mjs'], { cwd: root, stdio: 'pipe' });
  assert.ok(existsSync(`${root}dist/manifest.js`));
  assert.ok(existsSync(`${root}dist/worker.js`));
  assert.ok(statSync(`${root}dist/ui`).isDirectory());
});

test('worker bundle options keep native packages external', () => {
  assert.ok(workerOptions.external.includes('transcribe-cpp'));
  assert.ok(workerOptions.external.includes('koffi'));
});

test('transcribe-cpp can be imported from the project root', async () => {
  const mod = await import('transcribe-cpp');
  assert.ok(mod);
});
