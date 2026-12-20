// Wires the shortcut, the composer mic buttons and the bubble to one dictation at a time.
import { DEFAULTS, clientSettings } from '../server/config.js'
import { createBubble } from './bubble.js'
import { attachComposerButtons } from './composer.js'
import { isTextField } from './insert.js'
import { DictationRunner } from './runner.js'
import { ShortcutController, parseShortcut } from './shortcut.js'

const DEFAULT_SETTINGS = Object.freeze(clientSettings(DEFAULTS))

/**
 * @typedef {import('./runner.js').UiActions} UiActions
 * @typedef {{ shortcut: string, shortcutMode: 'auto' | 'toggle' | 'hold', stopAfterSilenceSeconds: number }} ClientSettings
 */

/** @param {any} answer @returns {answer is ClientSettings} */
const isSettings = (answer) =>
  answer !== null && typeof answer === 'object' && !answer.error && typeof answer.shortcut === 'string'

/**
 * One keydown: the shortcut controller first; then Escape cancels a dictation
 * the controller no longer tracks, such as one still transcribing after stop.
 * @param {KeyboardEvent} event
 * @param {{
 *   controller: Pick<ShortcutController, 'keydown'>,
 *   runner: Pick<DictationRunner, 'isActive' | 'cancel'>,
 *   allowStart: boolean,
 * }} context
 * @returns {boolean} true when handled (the caller prevents the default)
 */
export function handleKeyDown(event, { controller, runner, allowStart }) {
  if (controller.keydown(event, { allowStart })) return true
  if (event.code !== 'Escape' || !runner.isActive) return false
  runner.cancel()
  return true
}

/**
 * Window listeners for the shortcut; returns a function that removes them.
 * @param {Window} window
 * @param {Document} document
 * @param {() => ShortcutController} controller the current controller (rebuilt on settings change)
 * @param {DictationRunner} runner
 */
function listenForShortcut(window, document, controller, runner) {
  /** @param {KeyboardEvent} event */
  const onKeyDown = (event) => {
    const allowStart = !runner.isActive && isTextField(document.activeElement)
    if (!handleKeyDown(event, { controller: controller(), runner, allowStart })) return
    event.preventDefault()
    event.stopPropagation()
  }
  /** @param {KeyboardEvent} event */
  const onKeyUp = (event) => {
    if (controller().keyup(event)) event.preventDefault()
  }
  const onBlur = () => controller().reset()
  window.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('keyup', onKeyUp, true)
  window.addEventListener('blur', onBlur)
  return () => {
    window.removeEventListener('keydown', onKeyDown, true)
    window.removeEventListener('keyup', onKeyUp, true)
    window.removeEventListener('blur', onBlur)
  }
}

/**
 * A shortcut controller for `settings`, in step with the runner's state.
 * @param {ClientSettings} settings
 * @param {DictationRunner} runner
 * @param {Document} document
 */
function buildController(settings, runner, document) {
  const controller = new ShortcutController({
    shortcut: parseShortcut(settings.shortcut),
    mode: settings.shortcutMode,
    onStart: () => runner.begin(/** @type {HTMLElement} */ (document.activeElement), null, settings),
    onStop: () => runner.stop(),
    onCancel: () => runner.cancel(),
  })
  controller.setRecording(runner.isActive)
  return controller
}

/**
 * @param {{ actions: UiActions, document: Document, window: Window }} options
 * @returns {() => void} removes everything and cancels a running dictation
 */
export function startDictationUi({ actions, document, window }) {
  const bubble = createBubble(document)
  let settings = DEFAULT_SETTINGS
  let controller = null
  const runner = new DictationRunner({ actions, bubble, onIdle: () => controller.setRecording(false) })

  const createController = () => buildController(settings, runner, document)
  controller = createController()

  const loadSettings = () =>
    actions
      .settings({})
      .then((answer) => {
        if (!isSettings(answer)) return
        settings = answer
        controller = createController()
      })
      .catch((error) => console.warn('Dictation: settings could not be loaded', error?.code ?? error?.name))

  /** @param {HTMLElement} field @param {Element} button */
  const onMicPress = (field, button) => {
    if (runner.isActive) {
      runner.stop()
      return
    }
    controller.setRecording(true)
    runner.begin(field, button, settings)
  }

  const stopListening = listenForShortcut(window, document, () => controller, runner)
  window.addEventListener('focus', loadSettings)
  const detachButtons = attachComposerButtons(document, { onPress: onMicPress })
  loadSettings()

  return () => {
    stopListening()
    window.removeEventListener('focus', loadSettings)
    detachButtons()
    runner.cancel()
    bubble.hide()
  }
}
