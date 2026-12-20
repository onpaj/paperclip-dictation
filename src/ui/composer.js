// Adds a dictation mic button next to the composer "+" buttons of Paperclip.

const ANCHOR_SELECTOR = [
  '[data-testid="task-chat-composer-add"]',
  '[data-testid="issue-chat-composer-add"]',
  'button[aria-label="Attach files"]',
].join(',')

const FIELD_SELECTOR = 'textarea, input[type="text"], input[type="search"], [contenteditable="true"]'
const MIC_MARKER = 'data-dictation-mic'
const SVG_NS = 'http://www.w3.org/2000/svg'
const RECORDING_COLOR = '#dc2626'

const MIC_PATH = 'M8 1a2.5 2.5 0 0 0-2.5 2.5v4a2.5 2.5 0 0 0 5 0v-4A2.5 2.5 0 0 0 8 1z'
const MIC_STAND = 'M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v3M5.5 15h5'

/** @param {Document} document */
function createMicIcon(document) {
  const svg = document.createElementNS(SVG_NS, 'svg')
  for (const [name, value] of [['width', '16'], ['height', '16'], ['viewBox', '0 0 16 16'], ['aria-hidden', 'true']]) {
    svg.setAttribute(name, value)
  }
  const body = document.createElementNS(SVG_NS, 'path')
  body.setAttribute('d', MIC_PATH)
  body.setAttribute('fill', 'currentColor')
  const stand = document.createElementNS(SVG_NS, 'path')
  stand.setAttribute('d', MIC_STAND)
  stand.setAttribute('fill', 'none')
  stand.setAttribute('stroke', 'currentColor')
  stand.setAttribute('stroke-width', '1.4')
  stand.setAttribute('stroke-linecap', 'round')
  svg.append(body, stand)
  return svg
}

/**
 * Shows the dictation state on a mic button.
 * @param {Element} button
 * @param {'idle' | 'recording' | 'working'} state
 */
export function setButtonState(button, state) {
  button.setAttribute('data-state', state)
  button.setAttribute('aria-pressed', String(state === 'recording'))
  const style = /** @type {HTMLElement} */ (button).style
  style.color = state === 'recording' ? RECORDING_COLOR : ''
  style.opacity = state === 'working' ? '0.5' : ''
}

/** @param {Element} anchor @returns {Element | null} first text field in the nearest ancestor that has one */
export function findFieldFor(anchor) {
  for (let node = anchor.parentElement; node; node = node.parentElement) {
    const field = node.querySelector(FIELD_SELECTOR)
    if (field) return field
  }
  return null
}

/** @param {Document} document @param {Element} anchor @param {(field: Element, button: Element) => void} onPress */
function addMicButton(document, anchor, onPress) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = anchor.className
  button.setAttribute('aria-label', 'Dictate')
  button.setAttribute(MIC_MARKER, '')
  button.append(createMicIcon(document))
  setButtonState(button, 'idle')
  button.addEventListener('click', () => {
    const field = findFieldFor(anchor)
    if (field) onPress(field, button)
  })
  anchor.after(button)
}

/**
 * @param {Document} document
 * @param {{ onPress: (field: Element, button: Element) => void }} options
 * @returns {() => void} detaches the observer and removes the buttons
 */
export function attachComposerButtons(document, { onPress }) {
  const scan = () => {
    for (const anchor of document.querySelectorAll(ANCHOR_SELECTOR)) {
      if (anchor.nextElementSibling?.hasAttribute(MIC_MARKER)) continue
      addMicButton(document, anchor, onPress)
    }
  }
  scan()
  const observer = new MutationObserver(scan)
  observer.observe(document.body, { childList: true, subtree: true })
  return () => {
    observer.disconnect()
    document.querySelectorAll(`[${MIC_MARKER}]`).forEach((button) => button.remove())
  }
}
