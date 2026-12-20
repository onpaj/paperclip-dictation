import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DictationRunner } from '../src/ui/runner.js'
import { messageFor } from '../src/ui/messages.js'

const SECURE = { isSecureContext: true, navigator: { mediaDevices: {} } }

function makeRunner({ status = { state: 'ready', percent: 100 }, environment = SECURE, createSession } = {}) {
  const messages = []
  const calls = { status: 0, idle: 0 }
  const runner = new DictationRunner({
    actions: {
      status: async () => {
        calls.status += 1
        return status
      },
    },
    bubble: { showMessage: ({ text }) => messages.push(text) },
    onIdle: () => {
      calls.idle += 1
    },
    environment,
    createSession,
  })
  return { runner, messages, calls }
}

const field = { id: 'field' }

test('a session constructor that throws ends idle with a message', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {})
  const fake = makeRunner({
    createSession: () => {
      throw new TypeError('randomUUID is not a function')
    },
  })
  await fake.runner.begin(field, null, { stopAfterSilenceSeconds: 60 })
  assert.equal(fake.runner.isActive, false)
  assert.equal(fake.calls.idle, 1)
  assert.deepEqual(fake.messages, [messageFor('start-failed')])
  assert.deepEqual(warn.mock.calls[0].arguments, ['Dictation: the recording could not start', 'TypeError'])
})

test('a session start that rejects ends idle with a message', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {})
  const fake = makeRunner({
    createSession: () => ({ start: () => Promise.reject(new Error('boom')), stop() {}, cancel() {} }),
  })
  await fake.runner.begin(field, null, { stopAfterSilenceSeconds: 60 })
  assert.equal(fake.runner.isActive, false)
  assert.equal(fake.calls.idle, 1)
  assert.equal(fake.messages.length, 1)
  assert.equal(warn.mock.callCount(), 1)
})

for (const [name, environment] of [
  ['an insecure page', { isSecureContext: false, navigator: { mediaDevices: {} } }],
  ['a page without mediaDevices', { isSecureContext: true, navigator: {} }],
]) {
  test(`${name} shows insecure without asking the server`, async () => {
    let created = 0
    const fake = makeRunner({ environment, createSession: () => (created += 1) })
    await fake.runner.begin(field, null, { stopAfterSilenceSeconds: 60 })
    assert.deepEqual(fake.messages, [messageFor('insecure')])
    assert.equal(fake.calls.status, 0)
    assert.equal(created, 0)
    assert.equal(fake.runner.isActive, false)
    assert.equal(fake.calls.idle, 1)
  })
}

test('a downloading model shows its percent and starts nothing', async () => {
  let created = 0
  const fake = makeRunner({ status: { state: 'downloading', percent: 42 }, createSession: () => (created += 1) })
  await fake.runner.begin(field, null, { stopAfterSilenceSeconds: 60 })
  assert.deepEqual(fake.messages, [messageFor('model-downloading', { percent: 42 })])
  assert.equal(created, 0)
  assert.equal(fake.runner.isActive, false)
})

test('a session that went to recording before its start threw still ends with the message last', async (t) => {
  t.mock.method(console, 'warn', () => {})
  const events = []
  const fake = makeRunner({
    createSession: ({ onStateChange }) => ({
      start: async () => {
        onStateChange('recording')
        throw new Error('late failure')
      },
      stop() {},
      cancel() {
        events.push('cancel')
        onStateChange('idle')
      },
    }),
  })
  await fake.runner.begin(field, null, { stopAfterSilenceSeconds: 60 })
  assert.deepEqual(events, ['cancel'])
  assert.equal(fake.runner.isActive, false)
  assert.equal(fake.calls.idle, 1)
  assert.deepEqual(fake.messages, [messageFor('start-failed')])
})
