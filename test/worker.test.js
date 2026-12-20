import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createConfigSource, createHandlers, MAX_AUDIO_CHARS } from '../src/server/handlers.js';
import { createModelKeeper, MODEL_RETRY_MS } from '../src/server/model-keeper.js';
import { DEFAULTS } from '../src/server/config.js';
import { DictationError } from '../src/shared/errors.js';

const PHRASE_TEXT = 'tajny diktovany text';
const AUDIO = 'QUJDREVGR0g='.repeat(10);

function spyLogger() {
  const calls = [];
  const record = (level) => (message, meta) => calls.push({ level, message, meta });
  return { calls, info: record('info'), warn: record('warn'), error: record('error'), debug: record('debug') };
}

/**
 * A fake plugin ctx plus injected fakes for the model store and the sessions.
 * @param {{ config?: () => Promise<object>, status?: object, sessions?: object }} [overrides]
 */
function setup(overrides = {}) {
  const logger = spyLogger();
  const ctx = { config: { get: overrides.config ?? (async () => ({})) }, logger };
  const config = createConfigSource({ read: () => ctx.config.get(), logger });
  const ensureCalls = { count: 0 };
  const models = {
    status: overrides.status ?? { state: 'ready', percent: 100 },
    ensure: async () => {
      ensureCalls.count += 1;
      return { parakeet: 'p', vad: 'v' };
    },
  };
  const clock = { now: 0 };
  const keeper = createModelKeeper({ models, logger, now: () => clock.now });
  const sessionCalls = [];
  const sessions = {
    feed: async (params) => {
      sessionCalls.push(['feed', params]);
      return { phrases: [{ index: 0, text: PHRASE_TEXT }], pending: 0, silentMs: 0 };
    },
    finish: async (params) => {
      sessionCalls.push(['finish', params]);
      return { phrases: [], done: true };
    },
    cancel: (params) => sessionCalls.push(['cancel', params]),
    ...overrides.sessions,
  };
  const handlers = createHandlers({ config, models, keeper, sessions, logger });
  return { handlers, config, logger, sessionCalls, keeper, clock, ensureCalls };
}

const validFeed = (extra = {}) => ({ sessionId: 's-1', seq: 0, audio: { value: AUDIO }, ...extra });

test('settings returns the client settings with defaults', async () => {
  const { handlers } = setup();
  assert.deepEqual(await handlers.settings({}), {
    shortcut: DEFAULTS.shortcut,
    shortcutMode: DEFAULTS.shortcutMode,
    stopAfterSilenceSeconds: DEFAULTS.stopAfterSilenceSeconds,
  });
});

test('settings reflects the saved config, refreshed on every call', async () => {
  let saved = { shortcut: 'F8' };
  const { handlers, config } = setup({ config: async () => saved });
  assert.equal((await handlers.settings({})).shortcut, 'F8');
  saved = { shortcut: 'F9', threads: 2 };
  assert.equal((await handlers.settings({})).shortcut, 'F9');
  assert.equal(config.current().threads, 2);
});

test('a failing config read gives defaults and is logged once', async () => {
  const { handlers, logger } = setup({
    config: async () => {
      throw new Error('host down');
    },
  });
  assert.equal((await handlers.settings({})).shortcut, DEFAULTS.shortcut);
  await handlers.status({});
  assert.equal(logger.calls.filter((call) => call.level === 'warn').length, 1);
});

test('an invalid shortcut gives the default and is logged once per distinct value', async () => {
  let saved = { shortcut: 'Ctrl+Shift+' };
  const { handlers, logger } = setup({ config: async () => saved });
  const invalidLogs = () => logger.calls.filter((call) => call.meta?.code === 'invalid-shortcut');

  assert.equal((await handlers.settings({})).shortcut, DEFAULTS.shortcut);
  await handlers.settings({});
  assert.equal(invalidLogs().length, 1);
  saved = { shortcut: 'Escape' };
  assert.equal((await handlers.settings({})).shortcut, DEFAULTS.shortcut);
  await handlers.settings({});
  assert.equal(invalidLogs().length, 2);
  assert.deepEqual(invalidLogs()[0].meta, { code: 'invalid-shortcut' });
});

test('status returns the model status', async () => {
  const { handlers } = setup({ status: { state: 'downloading', percent: 42 } });
  assert.deepEqual(await handlers.status({}), { state: 'downloading', percent: 42 });
});

test('status returns only state and percent, never the raw error message', async () => {
  const { handlers } = setup({ status: { state: 'error', percent: 12, message: 'Hash mismatch for /home/x/p.gguf' } });
  assert.deepEqual(await handlers.status({}), { state: 'error', percent: 12 });
});

test('the config is read on settings, status and the seq 0 feed only', async () => {
  let reads = 0;
  const { handlers } = setup({
    config: async () => {
      reads += 1;
      return {};
    },
  });
  await handlers.feed(validFeed({ seq: 1 }));
  await handlers.finish({ sessionId: 's-1', chunks: 2 });
  await handlers.cancel({ sessionId: 's-1' });
  await handlers.feed(validFeed({ seq: -1 }));
  assert.equal(reads, 0);
  await handlers.settings({});
  await handlers.status({});
  await handlers.feed(validFeed({ seq: 0 }));
  assert.equal(reads, 3);
});

test('feed passes valid params to the sessions and returns their answer', async () => {
  const { handlers, sessionCalls } = setup();
  const result = await handlers.feed(validFeed({ seq: 3 }));
  assert.deepEqual(result, { phrases: [{ index: 0, text: PHRASE_TEXT }], pending: 0, silentMs: 0 });
  assert.deepEqual(sessionCalls, [['feed', { sessionId: 's-1', seq: 3, audio: { value: AUDIO } }]]);
});

test('feed validates params', async () => {
  const { handlers, sessionCalls } = setup();
  const invalid = [
    validFeed({ seq: -1 }),
    validFeed({ seq: 1.5 }),
    validFeed({ seq: '1' }),
    validFeed({ audio: undefined }),
    validFeed({ audio: { value: 42 } }),
    validFeed({ audio: { value: 'A'.repeat(70 * 1024) } }),
    validFeed({ sessionId: undefined }),
    validFeed({ sessionId: '' }),
    validFeed({ sessionId: 'x'.repeat(65) }),
    null,
  ];
  for (const params of invalid) {
    assert.deepEqual(await handlers.feed(params), { error: 'bad-request' }, JSON.stringify(params)?.slice(0, 80));
  }
  assert.equal(sessionCalls.length, 0);
  assert.equal(MAX_AUDIO_CHARS, 64 * 1024);
});

test('finish and cancel validate params', async () => {
  const { handlers, sessionCalls } = setup();
  assert.deepEqual(await handlers.finish({ sessionId: 's-1', chunks: -2 }), { error: 'bad-request' });
  assert.deepEqual(await handlers.finish({ sessionId: 's-1' }), { error: 'bad-request' });
  assert.deepEqual(await handlers.cancel({ sessionId: 7 }), { error: 'bad-request' });
  assert.equal(sessionCalls.length, 0);
  assert.deepEqual(await handlers.finish({ sessionId: 's-1', chunks: 0 }), { phrases: [], done: true });
  assert.deepEqual(await handlers.cancel({ sessionId: 's-1' }), {});
  assert.deepEqual(sessionCalls.map(([name]) => name), ['finish', 'cancel']);
});

test('feed maps DictationError to its code', async () => {
  const { handlers } = setup({
    status: { state: 'downloading', percent: 37 },
    sessions: {
      feed: async () => {
        throw new DictationError('model-downloading');
      },
    },
  });
  assert.deepEqual(await handlers.feed(validFeed()), { error: 'model-downloading', percent: 37 });
});

test('finish maps unknown-session without a percent', async () => {
  const { handlers } = setup({
    sessions: {
      finish: async () => {
        throw new DictationError('unknown-session');
      },
    },
  });
  assert.deepEqual(await handlers.finish({ sessionId: 's-1', chunks: 2 }), { error: 'unknown-session' });
});

test('an unexpected error is logged with its code and returned as bad-request', async () => {
  const failure = Object.assign(new Error('native crash'), { code: 'ERR_NATIVE' });
  const { handlers, logger } = setup({
    sessions: {
      feed: async () => {
        throw failure;
      },
    },
  });
  assert.deepEqual(await handlers.feed(validFeed()), { error: 'bad-request' });
  const errors = logger.calls.filter((call) => call.level === 'error');
  assert.equal(errors.length, 1);
  assert.equal(errors[0].meta.code, 'ERR_NATIVE');
  assert.equal(errors[0].meta.message, 'native crash');
  assert.equal(errors[0].meta.action, 'feed');
});

test('logs no audio or text', async () => {
  const { handlers, logger } = setup({
    sessions: {
      finish: async () => {
        throw new Error('finish broke');
      },
    },
  });
  await handlers.feed(validFeed());
  await handlers.feed(validFeed({ seq: -1 }));
  await handlers.finish({ sessionId: 's-1', chunks: 1 });
  assert.ok(logger.calls.length > 0);
  for (const call of logger.calls) {
    const logged = JSON.stringify(call);
    assert.ok(!logged.includes(PHRASE_TEXT), logged);
    assert.ok(!logged.includes(AUDIO.slice(0, 24)), logged);
  }
});

test('the model download is retried in the background once a failure is older than 60 s', async () => {
  const fake = setup({ status: { state: 'error', percent: 10, message: 'offline' } });
  fake.keeper.ensure();
  assert.equal(fake.ensureCalls.count, 1);
  fake.clock.now = MODEL_RETRY_MS;
  await fake.handlers.status({});
  await fake.handlers.feed(validFeed());
  assert.equal(fake.ensureCalls.count, 1, 'not again within 60 s');
  fake.clock.now = MODEL_RETRY_MS + 1;
  await fake.handlers.status({});
  assert.equal(fake.ensureCalls.count, 2);
  await fake.handlers.status({});
  assert.equal(fake.ensureCalls.count, 2, 'the retry restarts the clock');
  fake.clock.now = 2 * MODEL_RETRY_MS + 2;
  await fake.handlers.feed(validFeed());
  assert.equal(fake.ensureCalls.count, 3);
});

test('no retry while the model is downloading or ready', async () => {
  for (const status of [{ state: 'downloading', percent: 5 }, { state: 'ready', percent: 100 }]) {
    const fake = setup({ status });
    fake.clock.now = 10 * MODEL_RETRY_MS;
    await fake.handlers.status({});
    await fake.handlers.feed(validFeed());
    assert.equal(fake.ensureCalls.count, 0);
  }
});

test('a failed background download is logged without throwing', async () => {
  const logger = spyLogger();
  const models = {
    status: { state: 'error', percent: 0 },
    ensure: async () => {
      throw new Error('Hash mismatch for p.gguf');
    },
  };
  const keeper = createModelKeeper({ models, logger, now: () => 0 });
  keeper.ensure();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(logger.calls.filter((call) => call.level === 'error').length, 1);
  assert.equal(MODEL_RETRY_MS, 60_000);
});
