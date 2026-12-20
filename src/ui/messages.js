// User-facing texts for dictation error codes.

const FALLBACK = 'Dictation failed. Try again.'

const MESSAGES = {
  'mic-denied': "Microphone access is blocked. Allow it in the browser's site settings.",
  'mic-missing': 'No microphone found.',
  'mic-busy': 'The microphone is used by another app.',
  insecure: 'The microphone needs an HTTPS page.',
  'model-downloading': 'The speech model is downloading ({percent} %). Try again in a moment.',
  'model-failed': 'The speech model could not be downloaded. Check the Paperclip server log.',
  unreachable: 'Paperclip did not answer. Check the connection and try again.',
  'transcription-failed': 'Part of the recording could not be transcribed.',
  'too-long': 'Recordings stop after 10 minutes.',
  'unknown-session': 'The recording was interrupted on the server. Start again.',
  'insert-failed': 'The text could not be put into the field. It was copied to the clipboard instead.',
  'insert-failed-no-copy': 'The text could not be put into the field.',
}

/**
 * @param {string} code error code
 * @param {{ percent?: number }} [detail]
 * @returns {string}
 */
export function messageFor(code, detail = {}) {
  const template = Object.hasOwn(MESSAGES, code) ? MESSAGES[code] : FALLBACK
  return template.replace('{percent}', String(detail.percent ?? 0))
}
