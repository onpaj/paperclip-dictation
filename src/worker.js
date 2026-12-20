/**
 * Plugin worker: wires the model store, recognizer and sessions to the
 * actions the browser calls. The handlers themselves live in server/handlers.js.
 */
import { definePlugin, runWorker } from '@paperclipai/plugin-sdk';
import { createConfigSource, createHandlers } from './server/handlers.js';
import { createModelKeeper } from './server/model-keeper.js';
import { ModelStore, defaultModelsDir } from './server/models.js';
import { Recognizer } from './server/recognizer.js';
import { SessionManager } from './server/sessions.js';
import { createTextPipeline } from './server/text.js';

const SWEEP_INTERVAL_MS = 15_000;

/** @type {() => void} */
let stopWorker = () => {};

/**
 * The text pipeline for the current config, rebuilt only when the config changes.
 * @param {() => import('./server/config.js').Config} current
 */
function textPipelineFor(current) {
  let cachedFor = null;
  let pipeline = (text) => text;
  return () => {
    const config = current();
    if (config !== cachedFor) {
      cachedFor = config;
      pipeline = createTextPipeline(config);
    }
    return pipeline;
  };
}

/** @param {import('@paperclipai/plugin-sdk').PluginContext} ctx */
function startServices(ctx) {
  const config = createConfigSource({ read: () => ctx.config.get(), logger: ctx.logger });
  const models = new ModelStore({ dir: defaultModelsDir() });
  const keeper = createModelKeeper({ models, logger: ctx.logger });
  keeper.ensure();
  const recognizer = new Recognizer({ models, config: config.current, logger: ctx.logger });
  const sessions = new SessionManager({ recognizer, textPipeline: textPipelineFor(config.current), logger: ctx.logger });
  return { config, models, keeper, recognizer, sessions };
}

const plugin = definePlugin({
  async setup(ctx) {
    const { config, models, keeper, recognizer, sessions } = startServices(ctx);
    const handlers = createHandlers({ config, models, keeper, sessions, logger: ctx.logger });
    for (const [key, handle] of Object.entries(handlers)) ctx.actions.register(key, handle);
    const sweeper = setInterval(() => sessions.sweep(), SWEEP_INTERVAL_MS);
    sweeper.unref?.();
    stopWorker = () => {
      clearInterval(sweeper);
      recognizer.dispose();
    };
  },
  async onShutdown() {
    stopWorker();
  },
});

export default plugin;
runWorker(plugin, import.meta.url);
