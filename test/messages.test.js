import { test } from 'node:test'
import assert from 'node:assert/strict'
import { messageFor } from '../src/ui/messages.js'

const EXPECTED = {
  'mic-denied': "Microphone access is blocked. Allow it in the browser's site settings.",
  'mic-missing': 'No microphone found.',
  insecure: 'The microphone needs an HTTPS page.',
  'model-failed': 'The speech model could not be downloaded. Check the Paperclip server log.',
  unreachable: 'Paperclip did not answer. Check the connection and try again.',
  'transcription-failed': 'Part of the recording could not be transcribed.',
  'too-long': 'Recordings stop after 10 minutes.',
  'unknown-session': 'The recording was interrupted on the server. Start again.',
  'bad-request': 'Dictation failed. Try again.',
  'insert-failed': 'The text could not be put into the field. It was copied to the clipboard instead.',
  'insert-failed-no-copy': 'The text could not be put into the field.',
  'mic-busy': 'The microphone is used by another app.',
}

for (const [code, text] of Object.entries(EXPECTED)) {
  test(`messageFor returns the text for ${code}`, () => {
    assert.equal(messageFor(code), text)
  })
}

test('messageFor substitutes the download percentage', () => {
  assert.equal(
    messageFor('model-downloading', { percent: 42 }),
    'The speech model is downloading (42 %). Try again in a moment.',
  )
})

test('messageFor falls back for unknown codes', () => {
  assert.equal(messageFor('whatever'), 'Dictation failed. Try again.')
})
