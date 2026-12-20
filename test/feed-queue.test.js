import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createFeedQueue } from '../src/ui/feed-queue.js'
import { deferred, settle } from './helpers/ui-session-fakes.js'

function makeQueue(maxInFlight = 2) {
  const sent = []
  const queue = createFeedQueue({
    maxInFlight,
    send: (item) => {
      const answer = deferred()
      sent.push({ item, answer })
      return answer.promise
    },
  })
  return { queue, sent }
}

test('sends in order with at most maxInFlight unanswered', async () => {
  const { queue, sent } = makeQueue(2)
  ;[0, 1, 2, 3].forEach((n) => queue.push(n))
  assert.deepEqual(sent.map((s) => s.item), [0, 1])
  sent[1].answer.resolve()
  await settle()
  assert.deepEqual(sent.map((s) => s.item), [0, 1, 2])
})

test('drained waits for every pushed item to be answered', async () => {
  const { queue, sent } = makeQueue(1)
  queue.push('a')
  queue.push('b')
  let isDrained = false
  queue.drained().then(() => {
    isDrained = true
  })
  sent[0].answer.resolve()
  await settle()
  assert.equal(isDrained, false)
  sent[1].answer.resolve()
  await settle()
  assert.equal(isDrained, true)
})

test('close drops unsent items and releases drained', async () => {
  const { queue, sent } = makeQueue(1)
  queue.push('a')
  queue.push('b')
  const drained = queue.drained()
  queue.close()
  await drained
  queue.push('c')
  sent[0].answer.resolve()
  await settle()
  assert.deepEqual(sent.map((s) => s.item), ['a'])
})
