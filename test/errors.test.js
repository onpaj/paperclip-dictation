import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ERROR_CODES, DictationError, isDictationError } from '../src/shared/errors.js';

test('error codes are the closed set of six', () => {
  assert.deepEqual([...ERROR_CODES], [
    'model-downloading', 'model-failed', 'bad-request',
    'unknown-session', 'too-long', 'transcription-failed',
  ]);
  assert.ok(Object.isFrozen(ERROR_CODES));
});

test('DictationError carries its code and is recognised', () => {
  const error = new DictationError('too-long', 'recording too long');
  assert.equal(error.code, 'too-long');
  assert.equal(error.message, 'recording too long');
  assert.ok(isDictationError(error));
  assert.ok(!isDictationError(new Error('x')));
});

test('DictationError rejects a code outside the set', () => {
  assert.throws(() => new DictationError('nope', 'x'), TypeError);
});
