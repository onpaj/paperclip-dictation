/** A SessionManager over the session fakes, and the audio the session tests share. */
import { SessionManager, ACTION_WAIT_MS } from '../../src/server/sessions.js';
import { chunksOf, fakeLogger, fakeRecognizer } from './session-fakes.js';

/** Two phrases: speech 1 s, pause 1 s, speech 1 s, pause 1 s. */
export const TWO_PHRASES = chunksOf([
  [true, 1],
  [false, 1],
  [true, 1],
  [false, 1],
]);

/** Without a timeout: finish waits until it completes, a chunk without its seq 0 gives up at once. */
export const noTimeout = (ms) => (ms === ACTION_WAIT_MS ? new Promise(() => {}) : Promise.resolve());

export function setup({ recognizer = fakeRecognizer(), wait = noTimeout, clock = { now: 0 } } = {}) {
  const logger = fakeLogger();
  const manager = new SessionManager({
    recognizer,
    textPipeline: () => (text) => text.replace('um ', ''),
    now: () => clock.now,
    logger,
    wait,
  });
  return { manager, recognizer, logger, clock };
}

export async function feedAll(manager, sessionId, chunks, from = 0) {
  const phrases = [];
  for (let seq = from; seq < chunks.length; seq += 1) {
    const result = await manager.feed({ sessionId, seq, audio: chunks[seq] });
    phrases.push(...result.phrases);
  }
  return phrases;
}
