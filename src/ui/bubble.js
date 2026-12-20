// Small status bubble shown above the dictated field.

const MESSAGE_MS = 5000
const LEVEL_BAR_WIDTH = 40
const MARGIN = 8
const GAP = 6

const BUBBLE_STYLE = {
  position: 'fixed', zIndex: '2147483647', display: 'flex', alignItems: 'center', gap: '8px',
  padding: '4px 10px', borderRadius: '8px', background: '#1f2937', color: '#f9fafb',
  font: '12px/1.4 system-ui, sans-serif', pointerEvents: 'none', maxWidth: '320px',
  boxShadow: '0 2px 8px rgba(0,0,0,0.3)',
}

const PASSIVE_STYLE = { pointerEvents: 'none', flexWrap: 'nowrap', userSelect: '' }
const INTERACTIVE_STYLE = { pointerEvents: 'auto', flexWrap: 'wrap', userSelect: 'text' }
const DETAIL_STYLE = {
  display: 'block', width: '100%', order: '2', whiteSpace: 'pre-wrap', maxHeight: '160px', overflow: 'auto',
  padding: '4px 6px', borderRadius: '4px', background: '#374151',
}
const CLOSE_STYLE = {
  marginLeft: 'auto', background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', font: 'inherit', padding: '0 2px',
}

/** @param {number} ms @returns {string} m:ss */
export function formatElapsed(ms) {
  const total = Math.floor(ms / 1000)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

/** @param {HTMLElement} el @param {Record<string, string>} style */
const applyStyle = (el, style) => Object.assign(el.style, style)

/** @param {Document} document */
export function createBubble(document) {
  const root = document.createElement('div')
  root.setAttribute('role', 'status')
  root.setAttribute('aria-live', 'polite')
  applyStyle(root, { ...BUBBLE_STYLE, display: 'none' })
  let hideTimer = null
  /** Removes the listeners of a persistent bubble, if one is shown. */
  let stopDismissal = () => {}

  const span = (text, style = {}) => {
    const el = document.createElement('span')
    el.textContent = text
    applyStyle(el, style)
    return el
  }

  const place = (field) => {
    if (!root.isConnected) document.body.append(root)
    root.style.display = 'flex'
    const rect = field.getBoundingClientRect()
    const view = document.defaultView
    const width = root.offsetWidth
    const left = Math.min(Math.max(MARGIN, rect.left), Math.max(MARGIN, view.innerWidth - width - MARGIN))
    const top = Math.max(MARGIN, rect.top - root.offsetHeight - GAP)
    applyStyle(root, { left: `${left}px`, top: `${top}px` })
  }

  const render = (field, children, isInteractive = false) => {
    clearTimeout(hideTimer)
    stopDismissal()
    applyStyle(root, isInteractive ? INTERACTIVE_STYLE : PASSIVE_STYLE)
    root.replaceChildren(...children)
    place(field)
  }

  const pendingLabel = (pending) => (pending > 0 ? [span(`${pending} pending`)] : [])

  const levelBar = (level) => {
    const track = span('', { display: 'inline-block', width: `${LEVEL_BAR_WIDTH}px`, height: '4px', background: '#4b5563', borderRadius: '2px' })
    const clamped = Math.min(1, Math.max(0, level))
    track.append(span('', { display: 'block', height: '4px', borderRadius: '2px', background: '#34d399', width: `${Math.round(clamped * LEVEL_BAR_WIDTH)}px` }))
    return track
  }

  const hide = () => {
    clearTimeout(hideTimer)
    stopDismissal()
    root.style.display = 'none'
  }

  /** Hides the bubble on Escape or a click outside it (a click inside keeps text selectable). */
  const dismissOnEscapeOrClickOutside = () => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape') hide()
    }
    const onPointerDown = (event) => {
      if (!root.contains(event.target)) hide()
    }
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('mousedown', onPointerDown, true)
    stopDismissal = () => {
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('mousedown', onPointerDown, true)
      stopDismissal = () => {}
    }
  }

  const closeButton = () => {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = '\u00d7'
    button.setAttribute('aria-label', 'Dismiss')
    applyStyle(button, CLOSE_STYLE)
    button.addEventListener('click', hide)
    return button
  }

  return {
    showRecording({ field, elapsedMs, level, pending }) {
      const dot = span('', { width: '8px', height: '8px', borderRadius: '50%', background: '#ef4444', display: 'inline-block' })
      render(field, [dot, span(formatElapsed(elapsedMs)), levelBar(level), ...pendingLabel(pending)])
    },
    showWorking({ field, pending }) {
      render(field, [span('Transcribing...'), ...pendingLabel(pending)])
    },
    showMessage({ field, text }) {
      render(field, [span(text)])
      hideTimer = setTimeout(hide, MESSAGE_MS)
    },
    /** A message plus text the user may need (to copy by hand); stays until dismissed. */
    showPersistent({ field, text, detail }) {
      render(field, [span(text), span(detail, DETAIL_STYLE), closeButton()], true)
      dismissOnEscapeOrClickOutside()
    },
    hide,
  }
}
