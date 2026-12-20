import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseShortcut, matchesShortcut, ShortcutController } from '../src/ui/shortcut.js'
import { parseShortcut as sharedParseShortcut } from '../src/shared/shortcut-parse.js'

const ev = (code, extra = {}) => ({
  code, key: code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, repeat: false, ...extra,
})

function setup(mode, shortcutText = 'F8') {
  const calls = []
  let t = 0
  const controller = new ShortcutController({
    shortcut: parseShortcut(shortcutText),
    mode,
    onStart: () => calls.push('start'),
    onStop: () => calls.push('stop'),
    onCancel: () => calls.push('cancel'),
    now: () => t,
  })
  return { controller, calls, advance: (ms) => { t += ms } }
}

test('parses Ctrl+Shift+Space, F8, Cmd+Alt+D', () => {
  assert.deepEqual(parseShortcut('Ctrl+Shift+Space'), { key: 'Space', ctrl: true, alt: false, shift: true, meta: false })
  assert.deepEqual(parseShortcut('F8'), { key: 'F8', ctrl: false, alt: false, shift: false, meta: false })
  assert.deepEqual(parseShortcut('cmd+option+d'), { key: 'KeyD', ctrl: false, alt: true, shift: false, meta: true })
  assert.equal(parseShortcut('Control+7').key, 'Digit7')
  assert.equal(parseShortcut('Ctrl+Backquote').key, 'Backquote')
})

test('the UI re-exports the shared parser that the server also uses', () => {
  assert.equal(parseShortcut, sharedParseShortcut)
})

test('returns null for "" and "Ctrl+"', () => {
  assert.equal(parseShortcut(''), null)
  assert.equal(parseShortcut('Ctrl+'), null)
  assert.equal(parseShortcut('Ctrl+Shift'), null)
  assert.equal(parseShortcut(undefined), null)
})

test('matching requires the exact modifier set', () => {
  const sc = parseShortcut('Ctrl+Space')
  assert.equal(matchesShortcut(ev('Space', { ctrlKey: true }), sc), true)
  assert.equal(matchesShortcut(ev('Space', { ctrlKey: true, shiftKey: true }), sc), false)
  assert.equal(matchesShortcut(ev('Space'), sc), false)
})

test('auto: a tap starts and the next tap stops', () => {
  const { controller, calls, advance } = setup('auto')
  assert.equal(controller.keydown(ev('F8'), { allowStart: true }), true)
  advance(100)
  controller.keyup(ev('F8'))
  assert.deepEqual(calls, ['start'])
  advance(2000)
  assert.equal(controller.keydown(ev('F8'), { allowStart: true }), true)
  controller.keyup(ev('F8'))
  assert.deepEqual(calls, ['start', 'stop'])
})

test('auto: holding longer than 400 ms stops on release', () => {
  const { controller, calls, advance } = setup('auto')
  controller.keydown(ev('F8'), { allowStart: true })
  advance(401)
  assert.equal(controller.keyup(ev('F8')), true)
  assert.deepEqual(calls, ['start', 'stop'])
})

test('toggle: release never stops', () => {
  const { controller, calls, advance } = setup('toggle')
  controller.keydown(ev('F8'), { allowStart: true })
  advance(5000)
  controller.keyup(ev('F8'))
  assert.deepEqual(calls, ['start'])
  controller.keydown(ev('F8'), { allowStart: true })
  assert.deepEqual(calls, ['start', 'stop'])
})

test('hold: release always stops', () => {
  const { controller, calls, advance } = setup('hold')
  controller.keydown(ev('F8'), { allowStart: true })
  advance(10)
  controller.keyup(ev('F8'))
  assert.deepEqual(calls, ['start', 'stop'])
})

test('ignores key auto-repeat', () => {
  const { controller, calls } = setup('toggle')
  controller.keydown(ev('F8'), { allowStart: true })
  assert.equal(controller.keydown(ev('F8', { repeat: true }), { allowStart: true }), true)
  assert.deepEqual(calls, ['start'])
})

test('Escape cancels only while recording', () => {
  const { controller, calls } = setup('toggle')
  assert.equal(controller.keydown(ev('Escape'), { allowStart: true }), false)
  controller.keydown(ev('F8'), { allowStart: true })
  assert.equal(controller.keydown(ev('Escape'), { allowStart: false }), true)
  assert.deepEqual(calls, ['start', 'cancel'])
  assert.equal(controller.keydown(ev('Escape'), { allowStart: true }), false)
})

test('does not start when the event target is not a text field', () => {
  const { controller, calls } = setup('toggle')
  assert.equal(controller.keydown(ev('F8'), { allowStart: false }), false)
  assert.deepEqual(calls, [])
  controller.keydown(ev('F8'), { allowStart: true })
  assert.equal(controller.keydown(ev('F8'), { allowStart: false }), true)
  assert.deepEqual(calls, ['start', 'stop'])
})

test('setRecording keeps state in sync with the app', () => {
  const { controller, calls } = setup('toggle')
  controller.keydown(ev('F8'), { allowStart: true })
  controller.setRecording(false)
  controller.keydown(ev('F8'), { allowStart: true })
  assert.deepEqual(calls, ['start', 'start'])
  controller.setRecording(false)
  controller.setRecording(true)
  controller.keydown(ev('F8'), { allowStart: false })
  assert.deepEqual(calls, ['start', 'start', 'stop'])
})

test('hold: keyup with different modifier flags still stops', () => {
  const { controller, calls } = setup('hold', 'Ctrl+Space')
  controller.keydown(ev('Space', { ctrlKey: true }), { allowStart: true })
  controller.keyup(ev('Space', { ctrlKey: false }))
  assert.deepEqual(calls, ['start', 'stop'])
})

test('hold: a lost keyup followed by another keydown stops', () => {
  const { controller, calls } = setup('hold')
  controller.keydown(ev('F8'), { allowStart: true })
  controller.keydown(ev('F8'), { allowStart: true })
  assert.deepEqual(calls, ['start', 'stop'])
})

test('hold: a mic-started recording is stopped by the shortcut', () => {
  const { controller, calls } = setup('hold')
  controller.setRecording(true)
  assert.equal(controller.keydown(ev('F8'), { allowStart: false }), true)
  assert.deepEqual(calls, ['stop'])
})

test('matches on code even when key differs (Mac Option)', () => {
  const sc = parseShortcut('Alt+D')
  assert.equal(matchesShortcut(ev('KeyD', { key: '∂', altKey: true }), sc), true)
})

test('auto-repeat while recording does not stop, in auto and hold', () => {
  for (const mode of ['auto', 'hold']) {
    const { controller, calls } = setup(mode)
    controller.keydown(ev('F8'), { allowStart: true })
    controller.keydown(ev('F8', { repeat: true }), { allowStart: true })
    assert.deepEqual(calls, ['start'], mode)
  }
})

test('reset() makes the next keyup do nothing', () => {
  const { controller, calls } = setup('hold')
  controller.keydown(ev('F8'), { allowStart: true })
  controller.reset()
  assert.equal(controller.keyup(ev('F8')), false)
  assert.deepEqual(calls, ['start'])
})
