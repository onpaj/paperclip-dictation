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

  const render = (field, children) => {
    clearTimeout(hideTimer)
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
    root.style.display = 'none'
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
    hide,
  }
}
