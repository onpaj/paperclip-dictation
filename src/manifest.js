import { DEFAULTS, LANGUAGES, LIMITS, SHORTCUT_MODES, TERMS_MAX_LENGTH } from './server/config.js';

/** @type {import('@paperclipai/plugin-sdk').PaperclipPluginManifestV1} */
const manifest = {
  id: 'paperclip-dictation',
  apiVersion: 1,
  version: '0.1.0',
  displayName: 'Dictation',
  description: 'Voice dictation for Paperclip.',
  author: 'paperclip-dictation contributors',
  categories: ['ui'],
  capabilities: ['ui.action.register'],
  entrypoints: { worker: './dist/worker.js', ui: './dist/ui' },
  instanceConfigSchema: {
    type: 'object',
    properties: {
      shortcut: {
        type: 'string',
        title: 'Shortcut',
        description: 'Key combination that starts and stops dictation, for example Ctrl+Shift+Space or F8.',
        default: DEFAULTS.shortcut,
      },
      shortcutMode: {
        type: 'string',
        title: 'Shortcut mode',
        description:
          'Auto: tap to start and stop, or hold to talk. Toggle: press to start, press again to stop. Hold: talk while the keys are held.',
        enum: SHORTCUT_MODES,
        default: DEFAULTS.shortcutMode,
      },
      stopAfterSilenceSeconds: {
        type: 'number',
        title: 'Stop after silence (seconds, 0 = never)',
        description: 'Dictation stops by itself after this many seconds without speech. 0 never stops it.',
        minimum: LIMITS.stopAfterSilenceSeconds.min,
        maximum: LIMITS.stopAfterSilenceSeconds.max,
        default: DEFAULTS.stopAfterSilenceSeconds,
      },
      language: {
        type: 'string',
        title: 'Language',
        description: 'Spoken language, or auto to detect it.',
        enum: LANGUAGES,
        default: DEFAULTS.language,
      },
      threads: {
        type: 'number',
        title: 'CPU threads',
        description: 'How many CPU threads the speech model may use.',
        minimum: LIMITS.threads.min,
        maximum: LIMITS.threads.max,
        default: DEFAULTS.threads,
      },
      keepLoadedMinutes: {
        type: 'number',
        title: 'Keep the model loaded (minutes)',
        description:
          'How long the model stays in memory after the last dictation. 0 unloads it after each dictation.',
        minimum: LIMITS.keepLoadedMinutes.min,
        maximum: LIMITS.keepLoadedMinutes.max,
        default: DEFAULTS.keepLoadedMinutes,
      },
      removeFillers: {
        type: 'boolean',
        title: 'Remove filler words',
        description: 'Drop fillers such as "um", "uh" and "ehm" from the text.',
        default: DEFAULTS.removeFillers,
      },
      terms: {
        type: 'string',
        title: 'Term list',
        description: 'One per line: `wrong words => Right`, or a single term to fix its capitals.',
        maxLength: TERMS_MAX_LENGTH,
        default: '',
      },
    },
  },
  ui: {
    slots: [
      { type: 'appShellOverlay', id: 'dictation', displayName: 'Dictation', exportName: 'Dictation' },
    ],
  },
};

export default manifest;
