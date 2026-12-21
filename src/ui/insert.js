// Puts dictated phrases into a text field in a way React and rich-text editors notice.

const SPACE_AFTER_EXCLUDED = /^[\s.,;:!?)]/

/**
 * @param {string} text phrase to insert
 * @param {string} before character(s) before the insertion point
 * @param {string} after character(s) after the insertion point
 * @returns {string} the phrase with a space before and/or after when needed
 */
export function withSpacing(text, before, after) {
  const needsLead = before !== '' && !/\s$/.test(before)
  const needsTrail = after !== '' && !SPACE_AFTER_EXCLUDED.test(after)
  return `${needsLead ? ' ' : ''}${text}${needsTrail ? ' ' : ''}`
}

/** Selector matching the elements isTextField accepts (typeless inputs are filtered by isTextField). */
export const TEXT_FIELD_SELECTOR = 'textarea, input, [contenteditable="true"]'

/** @param {any} node @returns {boolean} */
export function isTextField(node) {
  if (!node || typeof node.tagName !== 'string') return false
  const tag = node.tagName.toUpperCase()
  if (tag === 'TEXTAREA') return true
  if (tag === 'INPUT') return node.type === 'text' || node.type === 'search'
  return node.getAttribute('contenteditable') === 'true'
}

/** @param {Element} field */
const isFormControl = (field) => field.tagName === 'TEXTAREA' || field.tagName === 'INPUT'

/**
 * Where a character offset into a field's text is in the DOM, as a collapsed range.
 * An offset at the end of one text node stays there rather than moving into the next block.
 * @param {HTMLElement} field
 * @param {number} offset characters from the start of the field's text
 * @returns {Range}
 */
function rangeAtOffset(field, offset) {
  const doc = field.ownerDocument
  const range = doc.createRange()
  const walker = doc.createTreeWalker(field, 4 /* NodeFilter.SHOW_TEXT */)
  let remaining = offset
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = /** @type {Text} */ (node).data.length
    if (remaining <= length) {
      range.setStart(node, remaining)
      range.collapse(true)
      return range
    }
    remaining -= length
  }
  range.selectNodeContents(field)
  range.collapse(false)
  return range
}

/**
 * The field's text before and after a point.
 * @param {HTMLElement} field
 * @param {Range} point collapsed range inside the field
 */
function textAround(field, point) {
  const doc = field.ownerDocument
  const head = doc.createRange()
  head.selectNodeContents(field)
  head.setEnd(point.startContainer, point.startOffset)
  const tail = doc.createRange()
  tail.selectNodeContents(field)
  tail.setStart(point.startContainer, point.startOffset)
  return { head: head.toString(), tail: tail.toString() }
}

export class FieldTarget {
  /** @param {HTMLElement} field */
  constructor(field) {
    this.field = field
    // A character offset, not a DOM range: rich editors such as Lexical (Paperclip's composer)
    // move the caret and rebuild their text nodes after an insertion has returned, so a range
    // kept from then points to where the phrase started, and the next phrase lands before it.
    if (isFormControl(field)) {
      const control = /** @type {HTMLInputElement | HTMLTextAreaElement} */ (field)
      this.offset = control.selectionEnd ?? control.value.length
    } else {
      this.offset = textAround(field, this.#initialRange()).head.length
    }
  }

  /**
   * Inserts a phrase at this target's own insertion point, with spacing.
   * @param {string} text
   * @returns {boolean} false when the text was not inserted (the field is no longer
   *   in the DOM, or a rich editor refused the insertion or could not be focused), so
   *   the caller should stop and tell the user; true when it was inserted
   */
  insert(text) {
    if (!this.field.isConnected) return false
    if (isFormControl(this.field)) {
      this.#insertIntoControl(text)
      return true
    }
    return this.#insertIntoEditable(text)
  }

  #insertIntoControl(text) {
    const control = /** @type {HTMLInputElement | HTMLTextAreaElement} */ (this.field)
    const value = control.value
    const at = Math.min(this.offset, value.length)
    const spaced = withSpacing(text, value.slice(Math.max(0, at - 1), at), value.slice(at, at + 1))
    control.setRangeText(spaced, at, at, 'end')
    control.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: spaced }))
    this.offset = at + spaced.length
  }

  #initialRange() {
    const doc = this.field.ownerDocument
    const selection = doc.getSelection()
    if (selection && selection.rangeCount > 0) {
      const current = selection.getRangeAt(0)
      if (this.field.contains(current.endContainer)) {
        const range = current.cloneRange()
        range.collapse(false)
        return range
      }
    }
    const range = doc.createRange()
    range.selectNodeContents(this.field)
    range.collapse(false)
    return range
  }

  #insertIntoEditable(text) {
    const doc = this.field.ownerDocument
    const previouslyFocused = doc.activeElement
    const point = rangeAtOffset(this.field, this.offset)
    const { head, tail } = textAround(this.field, point)
    const spaced = withSpacing(text, head.slice(-1), tail.slice(0, 1))
    this.field.focus()
    if (!this.field.contains(doc.activeElement)) return false
    const selection = doc.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(point)
    const isInserted = doc.execCommand('insertText', false, spaced)
    if (isInserted) this.offset = head.length + spaced.length
    const shouldRestoreFocus = previouslyFocused && previouslyFocused !== this.field && previouslyFocused.isConnected
    if (shouldRestoreFocus && typeof previouslyFocused.focus === 'function') previouslyFocused.focus()
    return isInserted
  }
}
