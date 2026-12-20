/** The closed set of error codes shared by worker and UI. */
export const ERROR_CODES = Object.freeze([
  'model-downloading',
  'model-failed',
  'bad-request',
  'unknown-session',
  'too-long',
  'transcription-failed',
]);

/** An error carrying one of {@link ERROR_CODES}. */
export class DictationError extends Error {
  /**
   * @param {string} code one of ERROR_CODES
   * @param {string} [message]
   */
  constructor(code, message = code) {
    if (!ERROR_CODES.includes(code)) {
      throw new TypeError(`Unknown dictation error code: ${code}`);
    }
    super(message);
    this.name = 'DictationError';
    this.code = code;
  }
}

/**
 * @param {unknown} error
 * @returns {boolean}
 */
export function isDictationError(error) {
  return error instanceof DictationError;
}
