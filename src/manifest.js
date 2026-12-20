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
  ui: {
    slots: [
      { type: 'appShellOverlay', id: 'dictation', displayName: 'Dictation', exportName: 'Dictation' },
    ],
  },
};

export default manifest;
