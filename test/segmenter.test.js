import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PhraseSegmenter, MAX_PHRASE_SECONDS } from '../src/server/segmenter.js';

const FRAME = 512;
const RATE = 16000;
const CHUNK = RATE / 2;
const MAX_SAMPLES = MAX_PHRASE_SECONDS * RATE;
const framesOf = (seconds) => Math.round((seconds * RATE) / FRAME);

/** Audio whose sample value is the index of the frame it belongs to. */
function makeAudio(totalSamples) {
  return Float32Array.from({ length: totalSamples }, (_, i) => Math.floor(i / FRAME));
}

/** Behaves like a transcribe-cpp VadSession: scores whole frames, buffers a partial one. */
function fakeVad(probabilityOf, { failOnFeed = Infinity } = {}) {
  let pending = 0;
  let scored = 0;
  let feeds = 0;
  return {
    async streamFeed(pcm) {
      feeds += 1;
      if (feeds >= failOnFeed) throw new Error('vad down');
      pending += pcm.length;
      const probs = [];
      while (pending >= FRAME) {
        probs.push(probabilityOf(scored++));
        pending -= FRAME;
      }
      return { probs };
    },
    async streamFlush() {
      const probs = pending > 0 ? [probabilityOf(scored)] : [];
      pending = 0;
      scored = 0;
      return { probs };
    },
  };
}

async function run(probabilityOf, seconds, options) {
  const segmenter = new PhraseSegmenter(fakeVad(probabilityOf, options), { frameSamples: FRAME });
  const audio = makeAudio(Math.round(seconds * RATE));
  const phrases = [];
  for (let at = 0; at < audio.length; at += CHUNK) {
    phrases.push(...(await segmenter.push(audio.subarray(at, at + CHUNK))));
  }
  return { segmenter, phrases, rest: () => segmenter.flush() };
}

const range = (phrase) => ({ first: phrase[0], last: phrase[phrase.length - 1] });
const speechBetween = (from, to) => (frame) => (frame >= framesOf(from) && frame < framesOf(to) ? 0.9 : 0.05);

test('emits a phrase after 0.6 s of silence, with 0.4 s preroll', async () => {
  const { phrases } = await run(speechBetween(1, 2), 3);

  assert.equal(phrases.length, 1);
  const { first, last } = range(phrases[0]);
  const speechStart = framesOf(1);
  assert.ok(first >= speechStart - 14 && first <= speechStart - 12, `preroll starts at frame ${first}`);
  assert.ok(last >= framesOf(2) + 18, `phrase keeps the pause up to frame ${last}`);
});

test('a click shorter than 0.25 s does not end a phrase', async () => {
  const click = (frame) => (frame < 4 || (frame >= framesOf(0.4) && frame < framesOf(2)) ? 0.9 : 0.05);
  const { phrases } = await run(click, 3);

  assert.equal(phrases.length, 1);
  assert.ok(range(phrases[0]).first < 4, 'the click is part of the phrase');
  assert.ok(range(phrases[0]).last >= framesOf(2));
});

test('drops silence between phrases', async () => {
  const twoPhrases = (frame) =>
    (frame >= framesOf(1) && frame < framesOf(2)) || (frame >= framesOf(5) && frame < framesOf(6)) ? 0.9 : 0.05;
  const { phrases } = await run(twoPhrases, 7);

  assert.equal(phrases.length, 2);
  const gapStart = range(phrases[0]).last;
  const gapEnd = range(phrases[1]).first;
  assert.ok(gapEnd - gapStart > framesOf(1.5), 'about 2 s of the 3 s of silence is gone');
});

test('cuts a 10 s phrase at the quietest frame of its last 3 s', async () => {
  const quietFrame = Math.floor((6.5 * RATE) / FRAME);
  const { phrases, rest } = await run((frame) => (frame === quietFrame ? 0.6 : 0.9), 10);

  assert.equal(phrases.length, 1);
  assert.deepEqual(range(phrases[0]), { first: 0, last: quietFrame });
  const remainder = await rest();
  assert.equal(remainder.length, 1);
  assert.equal(range(remainder[0]).first, quietFrame + 1);
});

test('flush returns the open phrase and drops trailing silence', async () => {
  const { phrases, rest } = await run(speechBetween(0, 1), 1.3);

  assert.equal(phrases.length, 0);
  const flushed = await rest();
  assert.equal(flushed.length, 1);
  assert.ok(range(flushed[0]).last <= framesOf(1), 'ends where speech ends');
  assert.ok(range(flushed[0]).last >= framesOf(1) - 2);
  assert.deepEqual(await rest(), []);
});

test('silentMs counts trailing silence', async () => {
  const { segmenter } = await run(speechBetween(0, 1), 3);

  assert.ok(Math.abs(segmenter.silentMs - 2000) <= 32, `silentMs is ${segmenter.silentMs}`);
});

test('keeps working when the VAD throws', async () => {
  const seconds = 45;
  const { phrases, rest } = await run(() => 0.9, seconds, { failOnFeed: 5 });
  const all = [...phrases, ...(await rest())];

  assert.ok(all.length >= 2);
  assert.ok(all.every((piece) => piece.length <= MAX_SAMPLES));
  assert.equal(
    all.reduce((sum, piece) => sum + piece.length, 0),
    seconds * RATE,
  );
  const values = all.flatMap((piece) => Array.from(piece));
  assert.ok(values.every((value, i) => i === 0 || value >= values[i - 1]), 'audio stays in order');
});

test('speech that ends just before the 8 s limit gives one phrase, not a silent second one', async () => {
  const { phrases, rest } = await run(speechBetween(0, 7.8), 12);

  assert.equal(phrases.length + (await rest()).length, 1);
});

test('a click followed by long silence is dropped, and later speech still gets its preroll', async () => {
  const click = (frame) => (frame < 3 ? 0.9 : speechBetween(26, 27)(frame));
  const { phrases, rest } = await run(click, 29);
  const all = [...phrases, ...(await rest())];

  assert.equal(all.length, 1);
  const speechStart = framesOf(26);
  assert.ok(range(all[0]).first >= speechStart - 14 && range(all[0]).first <= speechStart - 12);
});

test('steady noise between the two thresholds keeps counting as silence', async () => {
  const { segmenter } = await run((frame) => (frame < framesOf(1) ? 0.9 : 0.4), 3);

  assert.ok(Math.abs(segmenter.silentMs - 2000) <= 32, `silentMs is ${segmenter.silentMs}`);
});

test('vadFailed turns true after the VAD throws, and silentMs is then 0', async () => {
  const segmenter = new PhraseSegmenter(fakeVad(() => 0.05, { failOnFeed: 3 }), { frameSamples: FRAME });
  const audio = makeAudio(CHUNK);
  assert.equal(segmenter.vadFailed, false);

  for (let i = 0; i < 4; i += 1) await segmenter.push(audio);

  assert.equal(segmenter.vadFailed, true);
  assert.equal(segmenter.silentMs, 0);
});

test('endsMidSpeech is true for a length cut and false for a pause cut and a flush', async () => {
  const { segmenter, phrases, rest } = await run((frame) => (frame < framesOf(9.5) || frame >= framesOf(11) ? 0.9 : 0.05), 13);
  const flushed = await rest();

  assert.equal(phrases.length, 2);
  assert.equal(segmenter.endsMidSpeech(phrases[0]), true, 'cut at the length limit');
  assert.equal(segmenter.endsMidSpeech(phrases[1]), false, 'cut at a pause');
  assert.equal(segmenter.endsMidSpeech(flushed[0]), false, 'flushed');
  assert.equal(segmenter.endsMidSpeech(new Float32Array(1)), false, 'unknown phrase');
});

test('pieces cut after a VAD failure end mid speech', async () => {
  const { segmenter, phrases } = await run(() => 0.9, 20, { failOnFeed: 2 });

  assert.ok(phrases.length >= 1);
  assert.ok(phrases.every((piece) => segmenter.endsMidSpeech(piece)));
});
