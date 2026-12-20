// Fakes for DictationSession tests: a scripted capture, actions, target and bubble.
import { DictationSession } from '../../src/ui/session.js';

/** A promise with its resolve/reject exposed. */
export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Lets queued promise callbacks run. */
export const settle = () => new Promise((resolve) => setImmediate(resolve));

const okFeed = { phrases: [], pending: 0, silentMs: 0 };

/**
 * @param {{
 *   feed?: (params: object) => Promise<object>,
 *   finish?: (params: object) => Promise<object>,
 *   settings?: object,
 *   insert?: (text: string) => boolean,
 *   captureError?: Error,
 *   clipboardError?: Error,
 *   partialLastChunk?: number,
 * }} [options]
 */
export function makeSession(options = {}) {
  const calls = { feed: [], finish: [], cancel: [] };
  const inserted = [];
  const bubble = { shown: [], messages: [], persistent: [], hidden: 0 };
  const capture = { onChunk: null, onLevel: null, stopped: 0 };
  const clipboard = { written: [] };
  const states = [];
  const actions = {
    feed: (params) => {
      calls.feed.push(params);
      return options.feed ? options.feed(params) : Promise.resolve(okFeed);
    },
    finish: (params) => {
      calls.finish.push(params);
      return options.finish ? options.finish(params) : Promise.resolve({ phrases: [], done: true });
    },
    cancel: (params) => {
      calls.cancel.push(params);
      return Promise.resolve({});
    },
  };
  const session = new DictationSession({
    actions,
    field: { id: 'field' },
    bubble: {
      showRecording: (state) => bubble.shown.push(['recording', state]),
      showWorking: (state) => bubble.shown.push(['working', state]),
      showMessage: ({ text }) => bubble.messages.push(text),
      showPersistent: ({ text, detail }) => bubble.persistent.push({ text, detail }),
      hide: () => {
        bubble.hidden += 1;
      },
    },
    settings: { stopAfterSilenceSeconds: 60, ...options.settings },
    now: () => 0,
    capture: async ({ onChunk, onLevel }) => {
      if (options.captureError) throw options.captureError;
      capture.onChunk = onChunk;
      capture.onLevel = onLevel;
      return {
        stop: () => {
          capture.stopped += 1;
          if (options.partialLastChunk) onChunk(new Float32Array(options.partialLastChunk));
        },
      };
    },
    createTarget: () => ({
      insert: (text) => {
        inserted.push(text);
        return options.insert ? options.insert(text) : true;
      },
    }),
    clipboard: {
      writeText: async (text) => {
        if (options.clipboardError) throw options.clipboardError
        clipboard.written.push(text)
      },
    },
    onStateChange: (state) => states.push(state),
  });
  const chunk = () => capture.onChunk(new Float32Array(8000));
  return { session, calls, inserted, bubble, capture, clipboard, states, chunk };
}
