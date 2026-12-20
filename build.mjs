import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { createPluginBundlerPresets } from '@paperclipai/plugin-sdk/bundlers';

const NATIVE_EXTERNALS = ['transcribe-cpp', 'koffi'];

const presets = createPluginBundlerPresets({
  manifestEntry: 'src/manifest.js',
  workerEntry: 'src/worker.js',
  uiEntry: 'src/ui/index.jsx',
});

export const workerOptions = {
  ...presets.esbuild.worker,
  external: [...(presets.esbuild.worker.external ?? []), ...NATIVE_EXTERNALS],
};
export const manifestOptions = presets.esbuild.manifest;
export const uiOptions = { ...presets.esbuild.ui, jsx: 'automatic' };

export async function buildAll() {
  await Promise.all([workerOptions, manifestOptions, uiOptions].map((options) => build(options)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await buildAll();
}
