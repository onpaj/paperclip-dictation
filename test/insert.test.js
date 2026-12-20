import { test } from 'node:test'
import assert from 'node:assert/strict'
import { withSpacing, isTextField } from '../src/ui/insert.js'

test('adds a leading space after a word', () => {
  assert.equal(withSpacing('b', 'a', ''), ' b')
})

test('adds no space when the neighbours already have whitespace', () => {
  assert.equal(withSpacing('b', 'a ', 'c'), 'b c')
  assert.equal(withSpacing('b', '', ' c'), 'b')
})

test('adds no space before punctuation or at the start', () => {
  for (const mark of ['.', ',', ';', ':', '!', '?', ')']) {
    assert.equal(withSpacing('b', '', mark), 'b')
  }
  assert.equal(withSpacing('b', 'a\n', ''), 'b')
})

const el = (tagName, extra = {}) => ({
  tagName,
  type: undefined,
  getAttribute: () => null,
  ...extra,
})

test('isTextField accepts textarea and text-like inputs', () => {
  assert.equal(isTextField(el('TEXTAREA')), true)
  assert.equal(isTextField(el('INPUT', { type: 'text' })), true)
  assert.equal(isTextField(el('INPUT', { type: 'search' })), true)
})

test('isTextField accepts contenteditable true only', () => {
  const editable = (value) => el('DIV', { getAttribute: (n) => (n === 'contenteditable' ? value : null) })
  assert.equal(isTextField(editable('true')), true)
  assert.equal(isTextField(editable(null)), false)
})

test('isTextField rejects other inputs and non-elements', () => {
  assert.equal(isTextField(el('INPUT', { type: 'checkbox' })), false)
  assert.equal(isTextField(el('BUTTON')), false)
  assert.equal(isTextField(null), false)
})
