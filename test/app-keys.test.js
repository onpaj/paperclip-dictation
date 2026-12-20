import { test } from 'node:test'
import assert from 'node:assert/strict'
import { handleKeyDown } from '../src/ui/app.js'

const key = (code) => ({ code, repeat: false, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false })

function fakes({ handledByController = false, isActive = false } = {}) {
  const calls = { keydown: [], cancel: 0 }
  const controller = {
    keydown: (event, options) => {
      calls.keydown.push([event.code, options])
      return handledByController
    },
  }
  const runner = {
    isActive,
    cancel: () => {
      calls.cancel += 1
    },
  }
  return { controller, runner, calls }
}

test('Escape cancels a dictation the controller no longer tracks, such as one still transcribing', () => {
  const { controller, runner, calls } = fakes({ isActive: true })
  assert.equal(handleKeyDown(key('Escape'), { controller, runner, allowStart: false }), true)
  assert.equal(calls.cancel, 1)
})

test('Escape with no dictation running is left to the page', () => {
  const { controller, runner, calls } = fakes({ isActive: false })
  assert.equal(handleKeyDown(key('Escape'), { controller, runner, allowStart: true }), false)
  assert.equal(calls.cancel, 0)
})

test('a key the controller handles is not passed on to the runner', () => {
  const { controller, runner, calls } = fakes({ handledByController: true, isActive: true })
  assert.equal(handleKeyDown(key('Escape'), { controller, runner, allowStart: false }), true)
  assert.equal(calls.cancel, 0)
  assert.deepEqual(calls.keydown, [['Escape', { allowStart: false }]])
})

test('other keys while a dictation runs are left alone', () => {
  const { controller, runner, calls } = fakes({ isActive: true })
  assert.equal(handleKeyDown(key('KeyA'), { controller, runner, allowStart: false }), false)
  assert.equal(calls.cancel, 0)
})
