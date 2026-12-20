import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTerms, createTextPipeline } from '../src/server/text.js';

const clean = (text, { removeFillers = true, source = '' } = {}) =>
  createTextPipeline({ removeFillers, terms: parseTerms(source) })(text);

test('removes Czech and English fillers', () => {
  assert.equal(clean('Ehm, pošli to, hmm, zítra.'), 'Pošli to, zítra.');
  assert.equal(clean('So um I think uh yes'), 'So I think yes');
});

test('keeps words that only contain a filler', () => {
  assert.equal(clean('Umbrella a hmota'), 'Umbrella a hmota');
});

test('leaves fillers when the setting is off', () => {
  assert.equal(clean('So um yes', { removeFillers: false }), 'So um yes');
});

test('replaces a phrase case-insensitively on word boundaries', () => {
  const source = 'vzhod tetu => Shoptetu';
  assert.equal(clean('reklamace Vzhod tetu dnes', { source }), 'reklamace Shoptetu dnes');
  assert.equal(clean('vzhod tetudnes', { source }), 'vzhod tetudnes');
});

test('fixes the capitalisation of a single term', () => {
  assert.equal(clean('do paperclipu', { source: 'Paperclip' }), 'do Paperclipu');
});

test('short or all-capital terms match whole words only', () => {
  const source = 'PR\nAI';
  assert.equal(clean('protože air', { source }), 'protože air');
  assert.equal(clean('pr review a ai', { source }), 'PR review a AI');
  assert.equal(clean('PR review', { source }), 'PR review');
  assert.equal(clean('nato natos', { source: 'NATO' }), 'NATO natos');
});

test('terms of 4 or more characters with a lowercase letter still fix Czech endings', () => {
  assert.equal(clean('v paperclipu a paperclip', { source: 'Paperclip' }), 'v Paperclipu a Paperclip');
  assert.equal(clean('na githubu', { source: 'GitHub' }), 'na GitHubu');
});

test('escapes regex characters and replacement patterns in terms', () => {
  assert.equal(clean('a c++ b', { source: 'c++ => C$&&' }), 'a C$&& b');
});

test('parseTerms ignores blank lines and # comments and trims', () => {
  assert.deepEqual(parseTerms('  # note\n\n  a  =>  B \n Paperclip \r\n'), [
    { from: 'a', to: 'B' },
    { from: null, to: 'Paperclip' },
  ]);
});

test('returns empty string for whitespace-only text', () => {
  assert.equal(clean('  \n '), '');
});

test('returns empty string when only a filler and punctuation remain', () => {
  assert.equal(clean('Hmm.'), '');
  assert.equal(clean('Ehm, '), '');
});

test('keeps fillers joined to other words by a hyphen or apostrophe', () => {
  assert.equal(clean('uh-huh yes'), 'uh-huh yes');
  assert.equal(clean("er's um fine"), "er's fine");
});
