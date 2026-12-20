import { useEffect, useRef } from 'react'
import { usePluginAction } from '@paperclipai/plugin-sdk/ui'
import { startDictationUi } from './app.js'

const ACTION_KEYS = ['settings', 'status', 'feed', 'finish', 'cancel']

/** App-shell overlay: keyboard shortcut, composer mic buttons and the status bubble. Renders nothing. */
export function Dictation() {
  const latest = useRef({})
  latest.current = {
    settings: usePluginAction('settings'),
    status: usePluginAction('status'),
    feed: usePluginAction('feed'),
    finish: usePluginAction('finish'),
    cancel: usePluginAction('cancel'),
  }

  useEffect(() => {
    // Stable wrappers, so a re-render with new action functions does not restart dictation.
    const actions = Object.fromEntries(
      ACTION_KEYS.map((key) => [key, (params) => latest.current[key](params)]),
    )
    return startDictationUi({ actions, document, window })
  }, [])

  return null
}
