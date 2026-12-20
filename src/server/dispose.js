/**
 * Frees a native resource without letting its failure escape: a throwing
 * `dispose()` is logged with the code `dispose-failed` and nothing else.
 */

/** @typedef {{ warn(message: string, meta?: object): void }} WarnLogger */

/**
 * @param {{ dispose(): void } | null | undefined} resource
 * @param {WarnLogger} logger
 */
export function disposeSafely(resource, logger) {
  try {
    resource?.dispose();
  } catch {
    logger.warn('A native resource could not be freed', { code: 'dispose-failed' });
  }
}
