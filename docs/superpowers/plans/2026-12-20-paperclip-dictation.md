# Paperclip Dictation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Paperclip plugin that transcribes dictation on the Paperclip server phrase by phrase while the user speaks, started by a configurable shortcut or a mic button, with no Python and clear errors.

**Architecture:** The browser captures 16 kHz mono PCM and sends it as 500 ms chunks to the plugin worker through `feed` actions. The worker runs one dictation session per recording. A session puts the chunks back in order, cuts them into phrases with Silero voice activity detection, and queues each phrase for the one shared Parakeet model in `transcribe-cpp`. Every `feed` and `finish` response returns the phrases decoded since the previous response, and the browser inserts them at the caret.

**Tech Stack:** Node.js 24 ES modules (plain JS, JSDoc types), `@paperclipai/plugin-sdk` 2026.1214.0, `transcribe-cpp` 0.6.0, esbuild, React (provided by the host) for the one overlay component, `node:test`, `playwright-core` with the system Chrome for the browser test.

**Spec:** `docs/spec.md` (requirements R1 to R20 are referenced by number below).

**Reference code:** Orca at commit `4341ecae513b794c6c866f023200b5e97d4c898a` (MIT), https://github.com/stablyai/orca. Files named below as `orca:<path>`.

## Global Constraints

- Plugin id `paperclip-dictation`, display name `Dictation`, version `0.1.0`, MIT licence. `NOTICE` names Orca (`Copyright (c) 2026 Lovecast Inc.`, MIT) for the ported segmenter and filler list.
- No code, text or assets from `Sheepsticked/paperclip-voice` (no licence). Paperclip's own DOM selectors are facts and may be used.
- No Python, no shell install script, no GPU code. Worker dependencies: `@paperclipai/plugin-sdk`, `transcribe-cpp` only.
- `transcribe-cpp` and `koffi` stay external in the worker bundle (native code); the plugin is installed from its folder, where `node_modules` exists.
- Sample rate 16000 everywhere. Audio on the wire: little-endian Int16 PCM, base64, inside `{ audio: { value } }` (the host redacts fields named `value` in its logs).
- Never log audio or transcript text. Logs carry codes, counts and milliseconds.
- Every action returns within 20 s (`ACTION_WAIT_MS = 20_000`), under the host's 30 s limit.
- Error codes are a closed set, defined once in `src/shared/errors.js`: `model-downloading`, `model-failed`, `bad-request`, `unknown-session`, `too-long`, `transcription-failed`.
- Files under 300 lines, functions under 50 lines, no mutation of arguments.
- Commit messages: `<type>: <description>` (feat, fix, test, docs, chore), ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. Feeds arriving out of order or twice (two actions in flight over a slow tailnet): audio must be processed once, in `seq` order, and phrases inserted in `index` order. Tests in Task 6 and Task 9.
2. The server falling behind (CPU busy with agents): `finish` must return `done: false` after 20 s instead of timing out, and the client must keep calling it. Tests in Task 6 and Task 9.
3. Focus moving away from the field during a recording: text keeps going into the field the dictation started in, never into another field. Test in Task 8.
4. The shortcut pressed while typing in a non-text element, or held with key auto-repeat: repeats must not toggle again; outside a text field it does nothing. Tests in Task 7.
5. A worker restart or a session that expired (60 s with no call): the client gets `unknown-session`, shows a message and stops cleanly. Tests in Task 6 and Task 9.

---

## File Structure

```
package.json, build.mjs, LICENSE, NOTICE, README.md, .gitignore
src/manifest.js              manifest and settings schema
src/worker.js                registers the actions; wiring only
src/shared/pcm.js            Float32 <-> Int16 base64
src/shared/errors.js         error codes and DictationError
src/server/config.js         raw settings -> Config
src/server/text.js           fillers, term list, phrase cleanup
src/server/models.js         model files, download with hash check, status
src/server/segmenter.js      PhraseSegmenter (Silero pauses, 20 s bound)
src/server/recognizer.js     shared model, serial decode queue, idle unload
src/server/sessions.js       SessionManager: ordering, phrases, finish, expiry
src/ui/index.jsx             overlay component: actions -> startDictationUi
src/ui/app.js                startDictationUi: settings, shortcut, buttons, sessions
src/ui/session.js            DictationSession: capture -> feed loop -> finish loop
src/ui/capture.js            microphone -> 16 kHz chunks and level
src/ui/shortcut.js           parse, match, ShortcutController (auto/toggle/hold)
src/ui/insert.js             withSpacing, FieldTarget (caret-stable insertion)
src/ui/composer.js           mic buttons next to the composer "+"
src/ui/bubble.js             status bubble and messages
src/ui/messages.js           error code -> user text
test/*.test.js               one file per module; test/browser.test.js drives Chrome
```

---

### Task 1: Scaffold, PCM codec and the native-bundle check

**Files:**
- Create: `package.json`, `build.mjs`, `.gitignore`, `LICENSE`, `NOTICE`, `src/shared/pcm.js`, `src/shared/errors.js`, `src/manifest.js` (minimal, settings come in Task 3), `src/worker.js` (empty `definePlugin` with `runWorker`)
- Test: `test/pcm.test.js`, `test/build.test.js`

**Interfaces:**
- Produces: `encodePcm16(samples: Float32Array): string` (base64), `decodePcm16(base64: string): Float32Array`, `SAMPLE_RATE = 16000`; `ERROR_CODES` (frozen array of the six codes), `class DictationError extends Error { code }`, `isDictationError(e): boolean`.

- [ ] **Step 1:** `package.json`: `"type": "module"`, `"private": true` until publishing, scripts `build: node build.mjs`, `test: node --test test/`, `paperclipPlugin` with `manifest: ./dist/manifest.js`, `worker: ./dist/worker.js`, `ui: ./dist/ui`; dependencies `@paperclipai/plugin-sdk@2026.1214.0`, `transcribe-cpp@0.6.0`; devDependencies `esbuild@^0.25`, `playwright-core@^1.64`. `build.mjs` uses `createPluginBundlerPresets` from `@paperclipai/plugin-sdk/bundlers` (entries `src/manifest.js`, `src/worker.js`, `src/ui/index.jsx`), with `external: ['transcribe-cpp', 'koffi']` added to the worker preset and `jsx: 'automatic'` on the UI preset. `.gitignore`: `node_modules/`, `dist/`, `*.gguf`.
- [ ] **Step 2: Write failing tests** in `test/pcm.test.js`:
  - `round-trips samples within one Int16 step`: `[0, 0.5, -0.5, 1, -1]` encode then decode, each within `1/32768`.
  - `clips samples outside -1..1`: `[2, -2]` decodes to `[32767/32768, -1]`.
  - `rejects base64 with an odd byte count`: `decodePcm16('AAA=')` throws `DictationError` with code `bad-request`.
  - In `test/build.test.js`, `worker bundle keeps transcribe-cpp external`: run the build, read `dist/worker.js`, assert it contains `from "transcribe-cpp"` or `import("transcribe-cpp")`, and that importing `transcribe-cpp` from the project root succeeds.
- [ ] **Step 3:** Run `npm install && npm test`. Expected: FAIL (modules missing).
- [ ] **Step 4:** Implement `src/shared/pcm.js` and `src/shared/errors.js`; minimal `src/manifest.js` (`id: 'paperclip-dictation'`, `apiVersion: 1`, `capabilities: ['ui.action.register']`, one `appShellOverlay` slot `exportName: 'Dictation'`); `src/worker.js` with an empty `setup`; `src/ui/index.jsx` exporting `Dictation` that returns `null`. `LICENSE` is MIT, `Copyright (c) 2026 paperclip-dictation contributors`. `NOTICE` lists the Orca files ported in Tasks 2 and 5 with Orca's copyright line.
- [ ] **Step 5:** Run `npm test`. Expected: PASS.
- [ ] **Step 6: Commit** `chore: scaffold the plugin with PCM codec and build`.

### Task 2: Text pipeline

**Files:** Create `src/server/text.js`. Test: `test/text.test.js`.

**Interfaces:**
- Produces: `parseTerms(source: string): Term[]` where `Term = { from: string | null, to: string }`; `createTextPipeline({ removeFillers: boolean, terms: Term[] }): (text: string) => string`.

- [ ] **Step 1: Write failing tests:**
  - `removes Czech and English fillers`: `"Ehm, pošli to, hmm, zítra."` becomes `"Pošli to, zítra."`; `"So um I think uh yes"` becomes `"So I think yes"`.
  - `keeps words that only contain a filler`: `"Umbrella a hmota"` is unchanged.
  - `leaves fillers when the setting is off`.
  - `replaces a phrase case-insensitively on word boundaries`: terms from `"vzhod tetu => Shoptetu"`; `"reklamace Vzhod tetu dnes"` becomes `"reklamace Shoptetu dnes"`; `"vzhod tetudnes"` is unchanged.
  - `fixes the capitalisation of a single term`: terms from `"Paperclip"`; `"do paperclipu"` becomes `"do Paperclipu"` (a term matches at a word start and keeps the rest of the word).
  - `parseTerms ignores blank lines and # comments and trims`.
  - `returns empty string for whitespace-only text`.
- [ ] **Step 2:** Run `node --test test/text.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.** Fillers: `ehm, hm, hmm, eh, em, eee, ééé, um, uh, er, erm`, matched as whole words with an optional following comma, case-insensitive, Unicode-aware (`\p{L}` boundaries, flag `u`). After removal, collapse double spaces, drop a space before punctuation, and capitalise the first letter if the removed filler started the text. Regex special characters in terms are escaped. Phrase rules run before casing rules, both after filler removal.
- [ ] **Step 4:** Run the test. Expected: PASS.
- [ ] **Step 5: Commit** `feat: filler removal and term list`.

### Task 3: Settings

**Files:** Create `src/server/config.js`; modify `src/manifest.js`. Test: `test/config.test.js`.

**Interfaces:**
- Produces: `resolveConfig(raw: unknown): Config` with
  `Config = { shortcut: string, shortcutMode: 'auto'|'toggle'|'hold', stopAfterSilenceSeconds: number, language: string, threads: number, keepLoadedMinutes: number, removeFillers: boolean, terms: Term[] }`;
  `clientSettings(config: Config): { shortcut, shortcutMode, stopAfterSilenceSeconds }`; `LANGUAGES` (array of `auto` plus Parakeet v3's 25 codes: `bg hr cs da nl en et fi fr de el hu it lv lt mt pl pt ro sk sl es sv ru uk`).

- [ ] **Step 1: Write failing tests:**
  - `defaults`: `resolveConfig(undefined)` equals `{ shortcut: 'Ctrl+Shift+Space', shortcutMode: 'auto', stopAfterSilenceSeconds: 60, language: 'auto', threads: 4, keepLoadedMinutes: 15, removeFillers: true, terms: [] }`.
  - `clamps numbers`: `stopAfterSilenceSeconds: -5` becomes `60`, `600` becomes `600`, `601` becomes `600`, `0` stays `0`; `threads` limited to 1..16; `keepLoadedMinutes` to 0..1440.
  - `rejects unknown enum values`: `shortcutMode: 'x'` gives `'auto'`, `language: 'xx'` gives `'auto'`.
  - `parses the term list text` through `parseTerms`.
  - `manifest schema lists every Config key with the same defaults` (import the manifest and compare against `resolveConfig(undefined)`; `terms` is a multiline string in the schema, default `''`).
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement** `resolveConfig` and the manifest's `instanceConfigSchema` (titles and short descriptions in plain English: "Shortcut" with the example `Ctrl+Shift+Space` or `F8`, "Shortcut mode", "Stop after silence (seconds, 0 = never)", "Language", "CPU threads", "Keep the model loaded (minutes)", "Remove filler words", "Term list" with "One per line: `wrong words => Right`, or a single term to fix its capitals").
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat: plugin settings`.

### Task 4: Model download

**Files:** Create `src/server/models.js`. Test: `test/models.test.js`.

**Interfaces:**
- Produces: `MODEL_FILES` (`parakeet` and `vad` entries: `{ name, url, sizeBytes, sha256 }`), `defaultModelsDir(): string` (`$XDG_DATA_HOME` or `~/.local/share`, plus `paperclip-dictation/models`), `class ModelStore { constructor({ dir, fetch = globalThis.fetch }); ensure(): Promise<{ parakeet: string, vad: string }>; get status(): { state: 'downloading'|'ready'|'error', percent: number, message?: string } }`.
- Values (pinned, from `orca:src/main/speech/speech-model-gguf-downloads.ts` and `orca:src/main/speech/model-download-catalog.ts`):
  - parakeet: `https://huggingface.co/handy-computer/parakeet-tdt-0.6b-v3-gguf/resolve/85ac09ea12fc4b1112fa76810059364bc6adc9de/parakeet-tdt-0.6b-v3-Q8_0.gguf`, `739508576` bytes, sha256 `5859f77944efcd8eafa23a6350731960b2b55b2203df51f319665c807d802cc7`
  - vad: `https://huggingface.co/handy-computer/silero-vad-v6.2-gguf/resolve/97bbd75179f535e4708bccdf61e9278b8b60dfc7/silero-vad-v6.2-F32.gguf`, `1241056` bytes, sha256 `0d871a800c420fdd5d1b17a3aea4296d1c39608f0ff4a9295eb76457eb1c88e6`

- [ ] **Step 1: Write failing tests** with a temp dir and a fake `fetch` serving small bodies whose `sizeBytes` and `sha256` are overridden through a constructor option `files` (default `MODEL_FILES`):
  - `downloads, verifies and returns paths`; status goes `downloading` to `ready` with `percent: 100`.
  - `skips files already present with the right size` (fake fetch not called).
  - `rejects a hash mismatch, leaves no file and reports error` (status `error`, message names the file; no `*.part` left).
  - `one ensure() runs at a time`: two concurrent calls make one fetch per file.
  - `a failed ensure() can be retried`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement.** Stream the response body to `<name>.part` while hashing with `node:crypto`, check size and hash, then `rename` to `<name>`. `percent` counts bytes over the total of all files. Create the directory with `recursive: true`.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat: model download with hash check`.

### Task 5: Phrase segmenter

**Files:** Create `src/server/segmenter.js`. Test: `test/segmenter.test.js`.

**Interfaces:**
- Consumes: a VAD stream `{ streamFeed(pcm): Promise<{ probs: number[] }>, streamFlush(): Promise<{ probs: number[] }> }` and `frameSamples` (512 for Silero).
- Produces: `class PhraseSegmenter { constructor(vad, { frameSamples, sampleRate = 16000 }); push(samples: Float32Array): Promise<Float32Array[]>; flush(): Promise<Float32Array[]>; get silentMs(): number }`. Constants exported: `PAUSE_SECONDS = 0.6`, `PREROLL_SECONDS = 0.4`, `MIN_SPEECH_SECONDS = 0.25`, `MAX_PHRASE_SECONDS = 20`, `QUIET_SEARCH_SECONDS = 3`, `SPEECH_PROBABILITY = 0.5`, `SILENCE_PROBABILITY = 0.35`.

Port `orca:src/main/speech/stt-vad-pause-segmenter.ts` (the `route`, preroll and VAD-failure logic) to JS. Replace Orca's `OfflineAudioChunker` with this rule: when an open phrase reaches `MAX_PHRASE_SECONDS`, cut it after the frame with the lowest speech probability within its last `QUIET_SEARCH_SECONDS`, emit the part before the cut, and keep the rest as the start of the next phrase. `silentMs` is the length of trailing frames below `SILENCE_PROBABILITY` since the last speech frame (or since the start, if no speech yet). On a VAD error, log nothing here (the session logs), emit held audio in `MAX_PHRASE_SECONDS` pieces, and continue without the VAD.

- [ ] **Step 1: Write failing tests** with a fake VAD that returns given probabilities per 512-sample frame (feed audio whose sample values encode the frame index so the test can check which frames came out):
  - `emits a phrase after 0.6 s of silence, with 0.4 s preroll`.
  - `a click shorter than 0.25 s does not end a phrase`.
  - `drops silence between phrases`.
  - `cuts a 25 s phrase at the quietest frame of its last 3 s`: probabilities 0.9 except one 0.6 frame at 18.5 s; first phrase ends after that frame, the rest continues.
  - `flush returns the open phrase and drops trailing silence`.
  - `silentMs counts trailing silence`: after 1 s speech then 2 s silence, `silentMs` is 2000 ± 32.
  - `keeps working when the VAD throws`: the held audio comes out in pieces no longer than 20 s.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat: phrase segmenter on Silero pauses (ported from Orca)`.

### Task 6: Recognizer and sessions

**Files:** Create `src/server/recognizer.js`, `src/server/sessions.js`. Test: `test/sessions.test.js`, `test/recognizer.test.js`.

**Interfaces:**
- Consumes: `ModelStore` (Task 4), `PhraseSegmenter` (Task 5), `createTextPipeline` (Task 2), `decodePcm16`, `DictationError` (Task 1).
- Produces:
  - `class Recognizer { constructor({ models: ModelStore, config: () => Config, load = TranscribeModel.load, now = Date.now }); createVad(): Promise<{ vad, frameSamples }>; transcribe(pcm: Float32Array): Promise<string>; dispose(): void }`. `transcribe` calls run one at a time in arrival order. The Parakeet model and the Silero model load on first use (Silero with `backend: 'cpu'`), with `nThreads` from config; `language` is passed when it is not `auto`. The models are disposed after `keepLoadedMinutes` without a call (0 disposes after each call). A config change in `threads` disposes them so the next call reloads.
  - `class SessionManager { constructor({ recognizer, textPipeline: () => (text) => string, now = Date.now, logger }); feed({ sessionId, seq, audio }): Promise<FeedResult>; finish({ sessionId, chunks }): Promise<FinishResult>; cancel({ sessionId }): void; sweep(): void }`
  - `FeedResult = { phrases: Phrase[], pending: number, silentMs: number }`, `FinishResult = { phrases: Phrase[], done: boolean }`, `Phrase = { index: number, text: string }`.
  - Constants: `SESSION_IDLE_MS = 60_000`, `MAX_SESSION_SECONDS = 600`, `ACTION_WAIT_MS = 20_000`.

Behaviour: `seq` 0 creates the session (it asks the recognizer for a VAD; while models are not ready the call throws `DictationError('model-downloading')`). Chunks are buffered and processed strictly in `seq` order; a `seq` already seen is ignored. Each phrase from the segmenter gets the next `index` and is queued on the recognizer; empty text after the pipeline is still delivered (so the client can count it) but as `text: ''`. Each response hands over the phrases finished since the last response (each phrase is handed over once). `finish` waits for chunks `0..chunks-1`, flushes the segmenter and waits for all queued phrases, but at most `ACTION_WAIT_MS`; then `done` says whether everything was handed over. A later `finish` continues waiting. Audio past `MAX_SESSION_SECONDS` throws `too-long`. A decode failure logs `{ code: 'transcription-failed', ms }` and delivers that phrase as `{ index, text: '', failed: true }`. `sweep()` drops sessions with no call for `SESSION_IDLE_MS`; the worker runs it every 15 s. Unknown `sessionId` on a non-zero `seq` or on `finish` throws `unknown-session`.

- [ ] **Step 1: Write failing tests** in `test/sessions.test.js` with a fake recognizer (`transcribe` resolves after a controllable promise, `createVad` returns a fake VAD that marks a frame as speech when its first sample is non-zero):
  - `delivers phrases in index order across feeds`.
  - `processes out-of-order chunks in seq order` (send seq 1 before seq 0).
  - `ignores a duplicate seq`.
  - `finish waits for all chunks and phrases and returns done: true`.
  - `finish returns done: false after ACTION_WAIT_MS and a second finish completes it` (fake timers via an injected `wait(ms)` or `node:test` mock timers).
  - `reports model-downloading while models are not ready`.
  - `rejects unknown sessions` and `drops idle sessions on sweep`.
  - `throws too-long past 600 s of audio`.
  - `a failed decode yields an empty failed phrase and later phrases still arrive`.
  - `cancel drops queued phrases and the session`.
- [ ] **Step 2:** In `test/recognizer.test.js`, with a fake `load`: `decodes one at a time`, `unloads after keepLoadedMinutes idle`, `reloads after a threads change`. Add `real model transcribes Czech` that is skipped unless `DICTATION_MODELS_DIR` is set; it uses `test/fixtures/cs-short.wav` (make it with `say -v Zuzana -o x.aiff "Prosím zkontroluj objednávku číslo dvanáct." && afconvert -f WAVE -d LEI16@16000 -c 1 x.aiff test/fixtures/cs-short.wav`) and asserts the text contains `objednávku` and `12`.
- [ ] **Step 3:** Run `node --test test/sessions.test.js test/recognizer.test.js`. Expected: FAIL.
- [ ] **Step 4: Implement** both files.
- [ ] **Step 5:** Run. Expected: PASS.
- [ ] **Step 6: Commit** `feat: dictation sessions with ordered phrase delivery`.

### Task 7: Shortcut

**Files:** Create `src/ui/shortcut.js`. Test: `test/shortcut.test.js`.

**Interfaces:**
- Produces: `parseShortcut(text: string): { key: string, ctrl, alt, shift, meta: boolean } | null` (key compared on `KeyboardEvent.code`, e.g. `Space`, `F8`, `KeyD`; `Cmd` is an alias of `Meta`, `Option` of `Alt`); `matchesShortcut(event, shortcut): boolean`; `class ShortcutController { constructor({ mode, onStart, onStop, onCancel, now = Date.now, holdMs = 400 }); keydown(event): boolean; keyup(event): boolean; setRecording(isRecording: boolean): void }` (returns true when it handled the event; the caller then calls `preventDefault`).

- [ ] **Step 1: Write failing tests:**
  - `parses Ctrl+Shift+Space, F8, Cmd+Alt+D` and `returns null for "" and "Ctrl+"`.
  - `auto: a tap starts and the next tap stops`.
  - `auto: holding longer than 400 ms stops on release`.
  - `toggle: release never stops`. `hold: release always stops`.
  - `ignores key auto-repeat` (`event.repeat === true`).
  - `Escape cancels only while recording` and is not handled otherwise.
  - `does not start when the event target is not a text field` (the caller passes `isTextField(target)` into `keydown` through an `{ allowStart }` option; test both values).
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat: configurable dictation shortcut`.

### Task 8: Text insertion, composer buttons, bubble and messages

**Files:** Create `src/ui/insert.js`, `src/ui/composer.js`, `src/ui/bubble.js`, `src/ui/messages.js`. Test: `test/insert.test.js` (pure parts), `test/messages.test.js`; DOM behaviour is covered in Task 9's browser test.

**Interfaces:**
- Produces:
  - `withSpacing(text: string, before: string, after: string): string` (space before unless `before` is empty or ends in whitespace; space after unless `after` is empty or starts with whitespace or `.,;:!?)`).
  - `isTextField(node): boolean` (`textarea`, `input` of type text/search, or `[contenteditable="true"]`).
  - `class FieldTarget { constructor(field: Element); insert(text: string): void }`: remembers the caret at creation, inserts at the end of its own previous insertion so later phrases follow earlier ones even when focus moved. For `textarea`/`input` it uses `setRangeText` and dispatches an `input` event (`InputEvent`, `inputType: 'insertText'`), so React sees the change. For contenteditable it restores its saved `Range`, focuses the field and uses `document.execCommand('insertText')`; if focus is in another field, it restores focus to the previously focused element afterwards.
  - `attachComposerButtons(document, { onPress(field: Element, button: Element) }): () => void` with the anchors `[data-testid="task-chat-composer-add"]`, `[data-testid="issue-chat-composer-add"]`, `button[aria-label="Attach files"]`; the mic is inserted after the anchor, copies its class names, has `aria-label="Dictate"`, and a `MutationObserver` adds it to composers that appear later. The field for a button is the first text field in the nearest ancestor that has one.
  - `createBubble(document): { showRecording({ field, elapsedMs, level, pending }), showWorking({ field, pending }), showMessage({ field, text }), hide() }`, positioned above the field, inline styles only, `role="status"`.
  - `messageFor(code: string, detail?: { percent?: number }): string` with exactly these texts:
    - `mic-denied`: "Microphone access is blocked. Allow it in the browser's site settings."
    - `mic-missing`: "No microphone found."
    - `insecure`: "The microphone needs an HTTPS page."
    - `model-downloading`: "The speech model is downloading ({percent} %). Try again in a moment."
    - `model-failed`: "The speech model could not be downloaded. Check the Paperclip server log."
    - `unreachable`: "Paperclip did not answer. Check the connection and try again."
    - `transcription-failed`: "Part of the recording could not be transcribed."
    - `too-long`: "Recordings stop after 10 minutes."
    - `unknown-session`: "The recording was interrupted on the server. Start again."
    - `bad-request` and anything else: "Dictation failed. Try again."
- [ ] **Step 1: Write failing tests** for `withSpacing` (`("b", "a", "")` gives `" b"`, `("b", "a ", "c")` gives `"b c"`, `("b", "", ".")` gives `"b"`) and `messageFor` (every code above, percent substituted, an unknown code falls back).
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement** the four files.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat: insertion, composer mic, status bubble and messages`.

### Task 9: Capture, dictation session, app and worker wiring

**Files:** Create `src/ui/capture.js`, `src/ui/session.js`, `src/ui/app.js`; modify `src/ui/index.jsx`, `src/worker.js`. Test: `test/worker.test.js`, `test/browser.test.js`, `test/fixtures/page.html`.

**Interfaces:**
- Consumes: everything above.
- Produces:
  - `startCapture({ onChunk(samples: Float32Array), onLevel(rms: number) }): Promise<{ stop(): void }>`: `getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } })`, `new AudioContext({ sampleRate: 16000 })`, an AudioWorklet loaded from a Blob URL, falling back to `ScriptProcessorNode` (4096) when `addModule` fails; chunks of 8000 samples (500 ms). Maps `NotAllowedError` to `mic-denied`, `NotFoundError` to `mic-missing`, a missing `navigator.mediaDevices` to `insecure` (as `DictationError`).
  - `class DictationSession { constructor({ actions, field, bubble, settings, now }); start(): Promise<void>; stop(): Promise<void>; cancel(): void }`: `sessionId` from `crypto.randomUUID()`; sends each chunk as `feed({ sessionId, seq, audio: { value } })` with at most 2 in flight; inserts returned phrases in `index` order (holding later ones until earlier ones arrive), skipping empty text; stops itself at 600 s or when `silentMs >= stopAfterSilenceSeconds * 1000` (unless 0); on stop calls `finish({ sessionId, chunks })` until `done: true`, inserting phrases from each answer; shows `transcription-failed` once if any phrase came back `failed`; any thrown error or `{ error }` answer shows `messageFor(code)` and ends the session (a rejected action is `unreachable`). Calls `cancel` on the server when cancelled.
  - `startDictationUi({ actions, document, window }): () => void`: loads `settings` once (and on window focus), wires `ShortcutController` to `keydown`/`keyup` on `window` (capture phase), wires `attachComposerButtons`, keeps at most one `DictationSession`, calls `status` before starting so a downloading model shows its percent instead of starting.
  - `index.jsx`: `Dictation` component that maps `usePluginAction` for `settings`, `status`, `feed`, `finish`, `cancel` into `actions` and calls `startDictationUi` in an effect, returning its cleanup.
  - `worker.js`: on `setup`, creates `ModelStore` (starts `ensure()` in the background, logging failures), `Recognizer`, `SessionManager`, a 15 s `sweep` interval; registers actions `settings` (returns `clientSettings(config)`), `status` (returns `ModelStore.status`), `feed`, `finish`, `cancel`. Handlers read config with `ctx.config.get()` (missing config means defaults), validate params (`sessionId` a string of at most 64 characters, `seq` and `chunks` non-negative integers, `audio.value` a string of at most 64 KB), and turn a `DictationError` into `{ error: code, percent? }`; any other error is logged (`ctx.logger.error` with code and message, no audio or text) and returned as `{ error: 'bad-request' }`. `onShutdown` clears the interval and disposes the recognizer.
- [ ] **Step 1: Write failing tests** in `test/worker.test.js` with a fake `ctx` (actions map, `config.get`, `logger`) and injected fakes for the store and recognizer (export `createHandlers(deps)` from `worker.js` for this):
  - `settings returns the client settings with defaults`.
  - `feed validates params` (`seq: -1`, missing audio, 70 KB audio each give `{ error: 'bad-request' }`).
  - `feed maps DictationError to its code` (`model-downloading` with `percent`).
  - `logs no audio or text` (spy on logger, assert no argument contains the phrase text or the base64).
- [ ] **Step 2: Write the failing browser test** `test/browser.test.js`: launch `chromium` from `playwright-core` with `channel: 'chrome'` and the flags `--use-fake-ui-for-media-stream`, `--use-fake-device-for-media-stream`, `--use-file-for-fake-audio-capture=<test/fixtures/cs-short.wav>`; serve `test/fixtures/page.html` (a textarea, a contenteditable inside a fake composer with a `data-testid="issue-chat-composer-add"` button) and a bundle of `src/ui/app.js` built with esbuild on the fly. Stub `actions` in the page: `feed` answers with phrase `{ index: n, text: 'slovo' + n }` for every 4th chunk, after a random 0 to 300 ms delay (so answers overlap); `finish` returns `done: false` once, then `done: true` with one last phrase. Tests:
  - `shortcut dictates into the focused textarea in order`: focus the textarea, press `Control+Shift+Space`, wait 3 s, press it again; the value is `slovo0 slovo1 …` in order and ends with the last finish phrase.
  - `mic button dictates into its composer's contenteditable`.
  - `text keeps going to the starting field after focus moves`.
  - `Escape cancels and the server cancel is called`.
  - `a downloading model shows its percent and does not record` (`status` returns `{ state: 'downloading', percent: 42 }`; bubble text contains `42 %`).
  - `an unknown-session answer shows the message and stops`.
  - Skip the whole file with a clear message when Chrome is not installed.
- [ ] **Step 3:** Run `npm test`. Expected: the new tests FAIL.
- [ ] **Step 4: Implement** the five files.
- [ ] **Step 5:** Run `npm run build && npm test`. Expected: all PASS.
- [ ] **Step 6: Commit** `feat: capture, sessions in the browser and worker actions`.

### Task 10: README and the real run

**Files:** Create `README.md`; Test: `test/e2e-real.test.js`.

- [ ] **Step 1: Write** `test/e2e-real.test.js`, skipped unless `DICTATION_MODELS_DIR` is set: build a `SessionManager` with the real `Recognizer` and `ModelStore` pointing at that folder, feed `test/fixtures/cs-long.wav` (40 s, made like `cs-short.wav` from the long text in the spec's measurement run: use the paragraph from the spec measurement run or write a similar 40 s Czech paragraph) in 500 ms chunks at real-time pace, then `finish`. Assert: every phrase arrives, the joined text contains `marže` and `30`, and `finish` takes under 5 s after the last chunk. Print the time from each phrase's end to its delivery.
- [ ] **Step 2:** Run it on the target machine: copy the repo there with `rsync -a --exclude node_modules --exclude dist ./ <host>:paperclip-dictation-test/`, then `ssh <host> 'cd paperclip-dictation-test && export PATH=$HOME/.local/share/node-24/bin:$PATH && npm ci && DICTATION_MODELS_DIR=<models dir> node --test test/e2e-real.test.js'` after placing `parakeet-tdt-0.6b-v3-Q8_0.gguf` (copy the downloaded Parakeet file under that name) and letting the store download the VAD. Expected: PASS; record the numbers in the README.
- [ ] **Step 3: Write README.md**: what it does (one paragraph), requirements (Paperclip with SDK 2026.1214.0 or compatible, Node 24, about 1.2 GB RAM and 750 MB disk, HTTPS or localhost for the mic), install (`npm ci && npm run build`, then `POST /api/plugins/install` with `{"packageName": "<absolute path>", "isLocalPath": true}`; upgrade with `POST /api/plugins/<id>/upgrade`), first start downloads the models, settings table (every key from Task 3 with default and meaning), shortcut and modes, term list examples (`vzhod tetu => Shoptetu`, `Paperclip`), measured speed on an Intel i5-6267U, troubleshooting by message text, privacy (audio stays on the server, nothing is logged), credits (Orca, transcribe.cpp, Parakeet CC-BY-4.0, Silero VAD MIT), licence.
- [ ] **Step 4:** Run `npm run build && npm test`. Expected: PASS (real-model tests skipped locally).
- [ ] **Step 5: Commit** `docs: README and real-model end-to-end test`.

---

## After the plan (needs the user)

Installing the plugin on the live Paperclip, removing the old `paperclip-voice` plugin, creating the GitHub repository and making it public are changes to shared systems. They are done only after the user confirms each one. After installation, update the deployment notes.
