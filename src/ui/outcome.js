// Tells the user how a dictation ended. Text the field refused goes to the
// clipboard; when that fails too, the text stays visible in the bubble.
import { messageFor } from './messages.js'

/**
 * @param {{ writeText(text: string): Promise<void> } | undefined} clipboard
 * @param {string} text
 * @returns {Promise<boolean>} whether the copy succeeded
 */
async function copyToClipboard(clipboard, text) {
  try {
    await clipboard.writeText(text)
    return true
  } catch (error) {
    console.warn('Dictation: copying to the clipboard failed', error?.name)
    return false
  }
}

/**
 * @param {{
 *   bubble: ReturnType<typeof import('./bubble.js').createBubble>,
 *   field: HTMLElement,
 *   clipboard: { writeText(text: string): Promise<void> } | undefined,
 *   unplaced: string[] | null,
 *   code: string | null,
 *   detail?: { percent?: number },
 * }} outcome unplaced: text not inserted; code: message to show otherwise (null hides the bubble)
 */
export async function reportOutcome({ bubble, field, clipboard, unplaced, code, detail = {} }) {
  if (unplaced) {
    const text = unplaced.join(' ')
    if (await copyToClipboard(clipboard, text)) bubble.showMessage({ field, text: messageFor('insert-failed') })
    else bubble.showPersistent({ field, text: messageFor('insert-failed-no-copy'), detail: text })
    return
  }
  if (code) bubble.showMessage({ field, text: messageFor(code, { percent: detail.percent }) })
  else bubble.hide()
}
