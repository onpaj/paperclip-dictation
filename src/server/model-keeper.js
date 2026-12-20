/**
 * Runs the model download in the background and starts it again when it has
 * failed and the last attempt is older than MODEL_RETRY_MS.
 */

export const MODEL_RETRY_MS = 60_000;

/**
 * @param {{
 *   models: Pick<import('./models.js').ModelStore, 'ensure' | 'status'>,
 *   logger: import('./sessions.js').Logger,
 *   now?: () => number,
 * }} options
 * @returns {{ ensure(): void, retryIfFailed(): void }}
 */
export function createModelKeeper({ models, logger, now = Date.now }) {
  let lastAttempt = null;

  const ensure = () => {
    lastAttempt = now();
    models.ensure().catch((error) => logger.error('dictation model download failed', { message: error.message }));
  };

  return {
    ensure,
    retryIfFailed() {
      if (models.status.state !== 'error') return;
      if (lastAttempt !== null && now() - lastAttempt <= MODEL_RETRY_MS) return;
      logger.info('dictation model download retried');
      ensure();
    },
  };
}
