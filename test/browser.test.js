// End-to-end test of the browser side in real Chrome with a fake microphone.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const CHROME_PATH = '/Applications/Google Chrome.app';
const WAV = fileURLToPath(new URL('./fixtures/cs-short.wav', import.meta.url));
const PAGE = fileURLToPath(new URL('./fixtures/page.html', import.meta.url));
const APP = fileURLToPath(new URL('../src/ui/app.js', import.meta.url));
const LEXICAL = fileURLToPath(new URL('./fixtures/lexical-editor.js', import.meta.url));
const SHORTCUT = 'Control+Shift+Space';
const RECORD_MS = 3000;
const PHRASE_EVERY = 4;

/** Chrome via playwright-core's channel lookup; skip the file when it is missing. */
const hasChrome = existsSync(CHROME_PATH) || existsSync('/usr/bin/google-chrome') || existsSync('/opt/google/chrome/chrome');
const skip = hasChrome ? false : 'Google Chrome is not installed; the browser test needs it (channel "chrome").';

async function bundle(entry, globalName) {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    globalName,
  });
  return result.outputFiles[0].text;
}

function serve(files) {
  const server = createServer((request, response) => {
    const file = files[new URL(request.url, 'http://localhost').pathname];
    if (!file) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': file.type }).end(file.body);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

/** The text the stubs produce for a session that sent `chunks` chunks. */
function expectedText(chunks) {
  const words = Array.from({ length: Math.ceil(chunks / PHRASE_EVERY) }, (_, n) => `slovo${n}`);
  return [...words, 'konec'].join(' ');
}

describe('dictation in Chrome', { skip }, () => {
  let browser;
  let server;
  let baseUrl;

  before(async () => {
    const files = {
      '/': { type: 'text/html', body: readFileSync(PAGE) },
      '/app.js': { type: 'text/javascript', body: await bundle(APP, 'DictationApp') },
      '/lexical.js': { type: 'text/javascript', body: await bundle(LEXICAL, 'LexicalEditor') },
    };
    server = await serve(files);
    baseUrl = `http://127.0.0.1:${server.address().port}/`;
    browser = await chromium.launch({
      channel: 'chrome',
      args: [
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        `--use-file-for-fake-audio-capture=${WAV}`,
        '--autoplay-policy=no-user-gesture-required',
      ],
    });
  });

  after(async () => {
    await browser?.close();
    await new Promise((resolve) => (server ? server.close(resolve) : resolve()));
  });

  async function openPage(options = {}) {
    const page = await browser.newPage();
    page.on('pageerror', (error) => assert.fail(`page error: ${error.message}`));
    await page.goto(baseUrl);
    await page.evaluate((stubOptions) => window.__start(stubOptions), options);
    await page.waitForFunction(() => window.__calls.settings > 0);
    return page;
  }

  const calls = (page) => page.evaluate(() => window.__calls);
  const bubbleText = (page) => page.locator('[role="status"]').textContent();

  test('shortcut dictates into the focused textarea in order', async () => {
    const page = await openPage();
    await page.focus('#first');
    await page.keyboard.press(SHORTCUT);
    await page.waitForTimeout(RECORD_MS);
    await page.keyboard.press(SHORTCUT);
    await page.waitForFunction(() => document.querySelector('#first').value.endsWith('konec'));
    const { finish, feed } = await calls(page);
    assert.equal(finish.length, 2);
    assert.equal(finish[1].chunks, feed.length);
    assert.ok(feed.length >= 4, `only ${feed.length} chunks in ${RECORD_MS} ms`);
    assert.ok(feed.every((call) => call.bytes > 0));
    assert.equal(await page.inputValue('#first'), expectedText(feed.length));
    assert.ok((await page.evaluate(() => window.__inputs.first)) > 0);
    await page.close();
  });

  test('mic button dictates into its composer contenteditable', async () => {
    const page = await openPage();
    assert.equal(await page.locator('#composer [data-dictation-mic]').count(), 1);
    await page.evaluate(() => document.querySelector('.add').after(document.createElement('span')));
    await page.waitForTimeout(50);
    assert.equal(await page.locator('#composer [data-dictation-mic]').count(), 1);
    await page.click('#editor');
    await page.keyboard.type('Ahoj');
    await page.click('[data-dictation-mic]');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'editor');
    assert.equal(await page.getAttribute('[data-dictation-mic]', 'data-state'), 'recording');
    await page.waitForTimeout(RECORD_MS);
    await page.click('[data-dictation-mic]');
    await page.waitForFunction(() => document.querySelector('#editor').textContent.endsWith('konec'));
    const { feed } = await calls(page);
    assert.equal(await page.textContent('#editor'), `Ahoj ${expectedText(feed.length)}`);
    assert.ok((await page.evaluate(() => window.__inputs.editor)) > 0);
    assert.equal(await page.getAttribute('[data-dictation-mic]', 'data-state'), 'idle');
    await page.close();
  });

  for (const typed of ['', 'Ahoj']) {
    test(`phrases follow each other in a Lexical editor like Paperclip's composer (typed "${typed}")`, async () => {
      const page = await openPage();
      await page.click('#rich');
      await page.keyboard.type(typed);
      await page.keyboard.press(SHORTCUT);
      await page.waitForTimeout(RECORD_MS);
      await page.keyboard.press(SHORTCUT);
      await page.waitForFunction(() => window.__richText().includes('konec'));
      const { feed } = await calls(page);
      const expected = [typed, expectedText(feed.length)].filter(Boolean).join(' ');
      assert.equal(await page.evaluate(() => window.__richText()), expected);
      await page.close();
    });
  }

  test('text keeps going to the starting field after focus moves', async () => {
    const page = await openPage();
    await page.focus('#first');
    await page.keyboard.press(SHORTCUT);
    await page.waitForTimeout(500);
    await page.click('#second');
    await page.waitForTimeout(RECORD_MS);
    await page.keyboard.press(SHORTCUT);
    await page.waitForFunction(() => document.querySelector('#first').value.endsWith('konec'));
    const { feed } = await calls(page);
    assert.equal(await page.inputValue('#first'), expectedText(feed.length));
    assert.equal(await page.inputValue('#second'), '');
    await page.close();
  });

  test('the shortcut outside a text field does nothing', async () => {
    const page = await openPage();
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press(SHORTCUT);
    await page.waitForTimeout(1000);
    const { status, feed } = await calls(page);
    assert.equal(status, 0);
    assert.equal(feed.length, 0);
    await page.close();
  });

  test('Escape cancels and the server cancel is called', async () => {
    const page = await openPage();
    await page.focus('#first');
    await page.keyboard.press(SHORTCUT);
    await page.waitForFunction(() => window.__calls.feed.length >= 2);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.__calls.cancel.length > 0);
    const before = await calls(page);
    await page.waitForTimeout(1000);
    const afterwards = await calls(page);
    assert.equal(afterwards.cancel.length, 1);
    assert.equal(afterwards.cancel[0].sessionId, before.feed[0].sessionId);
    assert.equal(afterwards.finish.length, 0);
    assert.equal(afterwards.feed.length, before.feed.length);
    assert.equal(await page.locator('[role="status"]').isVisible(), false);
    await page.close();
  });

  test('Escape while transcribing cancels, calls the server cancel and keeps the inserted text', async () => {
    const page = await openPage({ finishNeverDone: true });
    await page.focus('#first');
    await page.keyboard.press(SHORTCUT);
    await page.waitForFunction(() => window.__calls.feed.length >= 2);
    await page.keyboard.press(SHORTCUT);
    await page.waitForFunction(() => window.__calls.finish.length >= 2);
    assert.match(await bubbleText(page), /Transcribing/);
    const inserted = await page.inputValue('#first');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.__calls.cancel.length > 0);
    const cancelled = await calls(page);
    await page.waitForTimeout(1000);
    const afterwards = await calls(page);
    assert.equal(afterwards.cancel.length, 1);
    assert.equal(afterwards.cancel[0].sessionId, cancelled.feed[0].sessionId);
    assert.ok(afterwards.finish.length <= cancelled.finish.length + 1, `${afterwards.finish.length} finish calls`);
    assert.equal(await page.locator('[role="status"]').isVisible(), false);
    assert.equal(await page.inputValue('#first'), inserted);
    await page.close();
  });

  test('a downloading model shows its percent and does not record', async () => {
    const page = await openPage({ status: { state: 'downloading', percent: 42 } });
    await page.focus('#first');
    await page.keyboard.press(SHORTCUT);
    await page.waitForFunction(() => document.querySelector('[role="status"]')?.textContent.includes('42 %'));
    await page.waitForTimeout(1000);
    assert.equal((await calls(page)).feed.length, 0);
    assert.match(await bubbleText(page), /downloading \(42 %\)/);
    await page.close();
  });

  test('an unknown-session answer shows the message and stops', async () => {
    const page = await openPage({ feedError: 'unknown-session' });
    await page.focus('#first');
    await page.keyboard.press(SHORTCUT);
    await page.waitForFunction(() => document.querySelector('[role="status"]')?.textContent.includes('interrupted'));
    await page.waitForTimeout(1500);
    const stopped = await calls(page);
    assert.ok(stopped.feed.length <= 2, `${stopped.feed.length} feeds after the error`);
    assert.equal(stopped.finish.length, 0);
    await page.keyboard.press(SHORTCUT);
    await page.waitForFunction((count) => window.__calls.feed.length > count, stopped.feed.length);
    const restarted = await calls(page);
    assert.notEqual(restarted.feed.at(-1).sessionId, stopped.feed[0].sessionId);
    await page.close();
  });

  test('text the field refused stays visible when the clipboard fails, until Escape', async () => {
    // The field is removed while the first feed is in flight, so slovo0 is refused too.
    const page = await openPage({ minFeedDelayMs: 500 })
    await page.evaluate(() => {
      navigator.clipboard.writeText = () => Promise.reject(new DOMException('blocked', 'NotAllowedError'))
    })
    await page.focus('#first')
    await page.keyboard.press(SHORTCUT)
    await page.waitForFunction(() => window.__calls.feed.length >= 1)
    await page.evaluate(() => document.querySelector('#first').remove())
    const bubble = page.locator('[role="status"]')
    await page.waitForFunction(() => document.querySelector('[role="status"]')?.textContent.includes('konec'))
    const text = await bubble.textContent()
    assert.match(text, /^The text could not be put into the field\./)
    assert.doesNotMatch(text, /clipboard/)
    assert.match(text, /slovo0/)
    await page.waitForTimeout(500)
    assert.equal(await bubble.isVisible(), true)
    await page.keyboard.press('Escape')
    assert.equal(await bubble.isVisible(), false)
    await page.close()
  })
});
