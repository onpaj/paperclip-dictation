import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveConfig, clientSettings, LANGUAGES } from '../src/server/config.js';
import manifest from '../src/manifest.js';

test('defaults', () => {
  assert.deepEqual(resolveConfig(undefined), {
    shortcut: 'Ctrl+Shift+Space',
    shortcutMode: 'auto',
    stopAfterSilenceSeconds: 60,
    language: 'auto',
    threads: 4,
    keepLoadedMinutes: 15,
    removeFillers: true,
    terms: [],
    invalidShortcut: null,
  });
});

test('partial or non-object input gives defaults for the rest', () => {
  assert.equal(resolveConfig({ threads: 8 }).threads, 8);
  assert.equal(resolveConfig({ threads: 8 }).language, 'auto');
  assert.deepEqual(resolveConfig(null), resolveConfig(undefined));
  assert.deepEqual(resolveConfig('x'), resolveConfig(undefined));
});

test('clamps numbers', () => {
  const silence = (v) => resolveConfig({ stopAfterSilenceSeconds: v }).stopAfterSilenceSeconds;
  assert.equal(silence(-5), 60);
  assert.equal(silence(600), 600);
  assert.equal(silence(601), 600);
  assert.equal(silence(0), 0);
  assert.equal(silence('abc'), 60);
  const threads = (v) => resolveConfig({ threads: v }).threads;
  assert.equal(threads(0), 4);
  assert.equal(threads(1), 1);
  assert.equal(threads(99), 16);
  const keep = (v) => resolveConfig({ keepLoadedMinutes: v }).keepLoadedMinutes;
  assert.equal(keep(0), 0);
  assert.equal(keep(5000), 1440);
  assert.equal(keep(-1), 15);
});

test('rejects unknown enum values', () => {
  assert.equal(resolveConfig({ shortcutMode: 'x' }).shortcutMode, 'auto');
  assert.equal(resolveConfig({ shortcutMode: 'hold' }).shortcutMode, 'hold');
  assert.equal(resolveConfig({ language: 'xx' }).language, 'auto');
  assert.equal(resolveConfig({ language: 'cs' }).language, 'cs');
});

test('LANGUAGES holds auto plus 25 codes', () => {
  assert.equal(LANGUAGES.length, 26);
  assert.equal(LANGUAGES[0], 'auto');
});

test('keeps booleans and falls back for wrong types', () => {
  assert.equal(resolveConfig({ removeFillers: false }).removeFillers, false);
  assert.equal(resolveConfig({ removeFillers: 'no' }).removeFillers, true);
  assert.equal(resolveConfig({ shortcut: '  ' }).shortcut, 'Ctrl+Shift+Space');
  assert.equal(resolveConfig({ shortcut: 'F8' }).shortcut, 'F8');
});

test('an unparseable shortcut or a bare Escape falls back to the default and is flagged', () => {
  for (const bad of ['Ctrl+', 'Ctrl+Shift', 'Ctrl+A+B', 'Hyper+Space', 'Escape', 'escape']) {
    const config = resolveConfig({ shortcut: bad });
    assert.equal(config.shortcut, 'Ctrl+Shift+Space', bad);
    assert.equal(config.invalidShortcut, bad, bad);
  }
  assert.equal(resolveConfig({ shortcut: ' F8 ' }).invalidShortcut, null);
  assert.equal(resolveConfig({ shortcut: '' }).invalidShortcut, null);
});

test('parses the term list text', () => {
  const config = resolveConfig({ terms: 'paper clip => Paperclip\nGitHub' });
  assert.deepEqual(config.terms, [
    { from: 'paper clip', to: 'Paperclip' },
    { from: null, to: 'GitHub' },
  ]);
});

test('clientSettings exposes only what the browser needs', () => {
  assert.deepEqual(clientSettings(resolveConfig({ shortcut: 'F8' })), {
    shortcut: 'F8',
    shortcutMode: 'auto',
    stopAfterSilenceSeconds: 60,
  });
});

test('manifest schema lists every Config key with the same defaults', () => {
  const schema = manifest.instanceConfigSchema;
  assert.equal(schema.type, 'object');
  const { invalidShortcut, ...resolved } = resolveConfig(undefined);
  const defaults = { ...resolved, terms: '' };
  assert.deepEqual(Object.keys(schema.properties).sort(), Object.keys(defaults).sort());
  for (const [key, prop] of Object.entries(schema.properties)) {
    assert.deepEqual(prop.default, defaults[key], key);
    assert.ok(prop.type && prop.title && prop.description, key);
  }
  assert.deepEqual(schema.properties.language.enum, LANGUAGES);
  assert.deepEqual(schema.properties.shortcutMode.enum, ['auto', 'toggle', 'hold']);
});

// Paperclip compiles instanceConfigSchema with Ajv (strict) plus ajv-formats and its own
// "secret-ref"; any other format makes saving the settings fail with a 500. Its settings
// form shows a multi-line field for a string whose maxLength is above 200.
const PAPERCLIP_FORMAT_HINTS = new Set(['date', 'time', 'date-time', 'duration', 'uri', 'email', 'uuid', 'secret-ref']);
const PAPERCLIP_TEXTAREA_MIN_LENGTH = 200;

test('manifest schema uses only formats Paperclip can validate', () => {
  for (const [key, prop] of Object.entries(manifest.instanceConfigSchema.properties)) {
    if (prop.format !== undefined) assert.ok(PAPERCLIP_FORMAT_HINTS.has(prop.format), `${key}: ${prop.format}`);
  }
});

test('term list is a multi-line field in the Paperclip settings form', () => {
  const { terms } = manifest.instanceConfigSchema.properties;
  assert.ok(terms.maxLength > PAPERCLIP_TEXTAREA_MIN_LENGTH);
});
