import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionManager } from '../src/server/sessions.js';
import { createTextPipeline, parseTerms } from '../src/server/text.js';
import { fakeRecognizer, fakeLogger, chunksOf } from './helpers/session-fakes.js';

/** 20 s of speech without a pause: cut by the length limit into 8 s, 8 s and 4 s. */
const CONTINUOUS = chunksOf([[true, 20]]);

/** A recognizer that answers the phrases in order with `texts`. */
function answering(texts) {
  const recognizer = fakeRecognizer();
  const transcribe = recognizer.transcribe;
  recognizer.transcribe = (pcm, options) => {
    const promise = transcribe(pcm, options);
    recognizer.calls.at(-1).resolve(texts[recognizer.calls.length - 1]);
    return promise;
  };
  return recognizer;
}

/** Feeds every chunk and finishes; returns all phrases in index order. */
async function dictateAudio(manager, chunks) {
  const phrases = [];
  for (let seq = 0; seq < chunks.length; seq += 1) {
    phrases.push(...(await manager.feed({ sessionId: 's', seq, audio: chunks[seq] })).phrases);
  }
  phrases.push(...(await manager.finish({ sessionId: 's', chunks: chunks.length })).phrases);
  return phrases.sort((a, b) => a.index - b.index);
}

async function dictate(texts, { terms = '' } = {}) {
  const pipeline = createTextPipeline({ removeFillers: false, terms: parseTerms(terms) });
  const manager = new SessionManager({
    recognizer: answering(texts),
    textPipeline: () => pipeline,
    logger: fakeLogger(),
    wait: () => new Promise(() => {}),
  });
  const phrases = await dictateAudio(manager, CONTINUOUS);
  return phrases.map((phrase) => phrase.text);
}

test('a forced cut drops the trailing full stop and lowercases the next phrase', async () => {
  const texts = await dictate(['Za třetí bych chtěl.', 'Abys sepsal shrnutí.', 'Díky.']);

  assert.deepEqual(texts, ['Za třetí bych chtěl', 'abys sepsal shrnutí', 'díky.']);
});

test('a forced cut keeps a question mark, an exclamation mark and an ellipsis', async () => {
  const texts = await dictate(['Co chceš?', 'Hotovo!', 'Možná…']);

  assert.deepEqual(texts, ['Co chceš?', 'hotovo!', 'možná…']);
});

test('the phrase after a forced cut keeps the capitals a term gives it', async () => {
  const texts = await dictate(['Pošli to.', 'Paperclip běží.', 'Hotovo.'], { terms: 'Paperclip' });

  assert.deepEqual(texts, ['Pošli to', 'Paperclip běží', 'hotovo.']);
});

test('phrases cut at pauses keep their full stops and capitals', async () => {
  const chunks = chunksOf([[true, 1], [false, 1], [true, 1], [false, 1]]);
  const manager = new SessionManager({
    recognizer: answering(['První věta.', 'Druhá věta.']),
    textPipeline: () => (text) => text,
    logger: fakeLogger(),
    wait: () => new Promise(() => {}),
  });
  const phrases = await dictateAudio(manager, chunks);

  assert.deepEqual(phrases.map((phrase) => phrase.text), ['První věta.', 'Druhá věta.']);
});
