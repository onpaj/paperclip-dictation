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

export class FieldTarget {
  /** @param {HTMLElement} field */
  constructor(field) {
    this.field = field
    if (isFormControl(field)) {
      const control = /** @type {HTMLInputElement | HTMLTextAreaElement} */ (field)
      this.offset = control.selectionEnd ?? control.value.length
    } else {
      this.range = this.#initialRange()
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

  #textAround() {
    const doc = this.field.ownerDocument
    const head = doc.createRange()
    head.selectNodeContents(this.field)
    head.setEnd(this.range.startContainer, this.range.startOffset)
    const tail = doc.createRange()
    tail.selectNodeContents(this.field)
    tail.setStart(this.range.endContainer, this.range.endOffset)
    return { before: head.toString().slice(-1), after: tail.toString().slice(0, 1) }
  }

  #insertIntoEditable(text) {
    const doc = this.field.ownerDocument
    const previouslyFocused = doc.activeElement
    const { before, after } = this.#textAround()
    this.field.focus()
    if (!this.field.contains(doc.activeElement)) return false
    const selection = doc.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(this.range)
    const isInserted = doc.execCommand('insertText', false, withSpacing(text, before, after))
    if (selection && selection.rangeCount > 0) this.range = selection.getRangeAt(0).cloneRange()
    const shouldRestoreFocus = previouslyFocused && previouslyFocused !== this.field && previouslyFocused.isConnected
    if (shouldRestoreFocus && typeof previouslyFocused.focus === 'function') previouslyFocused.focus()
    return isInserted
  }
}
