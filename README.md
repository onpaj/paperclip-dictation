# paperclip-dictation

Voice dictation for Paperclip. Press a shortcut in any text field, speak, and the text appears in the field while you talk. Speech is recognised on the Paperclip server with NVIDIA Parakeet TDT 0.6B v3 (25 European languages, including Czech and English). Audio never leaves your server. There are no cloud services and no API keys.

## Requirements

- Paperclip with plugin SDK 2026.1214.0 or a compatible version.
- Node 24 on the Paperclip server.
- About 1.2 GB of free RAM while the model is loaded, and 750 MB of disk for the models.
- A browser page served over HTTPS or from `localhost`. Browsers only give the microphone to such pages.

## Install

Build the plugin in its folder:

```sh
npm ci && npm run build
```

Then ask Paperclip to install it from that folder. Use the absolute path of the folder and an admin token:

```sh
curl -X POST "https://<paperclip-host>/api/plugins/install" \
  -H "Authorization: Bearer <board token>" \
  -H "Content-Type: application/json" \
  -d '{"packageName": "/absolute/path/to/paperclip-dictation", "isLocalPath": true}'
```

To upgrade, pull the new code, run `npm ci && npm run build` again, and call:

```sh
curl -X POST "https://<paperclip-host>/api/plugins/<id>/upgrade" \
  -H "Authorization: Bearer <board token>"
```

`<id>` is the plugin id that the install call returned.

The folder must stay in place after the install. The plugin loads its native speech library from its `node_modules`.

### First start

On first start the worker downloads two models into `$XDG_DATA_HOME/paperclip-dictation/models` (default `~/.local/share/paperclip-dictation/models`):

| File | Size |
| --- | --- |
| `parakeet-tdt-0.6b-v3-Q8_0.gguf` | 740 MB |
| `silero-vad-v6.2-F32.gguf` | 1.2 MB |

Both files are checked against a fixed size and SHA-256 hash. Until the download is done, the dictation button shows the progress. If the download fails, the worker tries again about once a minute while someone uses dictation.

## Settings

Open the plugin settings in Paperclip. Every setting is optional. A value that is missing or out of range falls back to the default. A number above the maximum is set to the maximum.

| Setting | Default | What it does |
| --- | --- | --- |
| Shortcut | `Ctrl+Shift+Space` | The key combination that starts and stops dictation. |
| Shortcut mode | `auto` | `auto`, `toggle` or `hold`. See below. |
| Stop after silence (seconds) | `60` | Dictation stops by itself after this many seconds without speech. `0` never stops it. Range 0 to 600. |
| Language | `auto` | The spoken language, or `auto` to detect it. Codes: `bg hr cs da nl en et fi fr de el hu it lv lt mt pl pt ro sk sl es sv ru uk`. |
| CPU threads | `4` | How many CPU threads the speech model may use. Range 1 to 16. |
| Keep the model loaded (minutes) | `15` | How long the model stays in memory after the last dictation. `0` unloads it after each dictation. Range 0 to 1440. |
| Remove filler words | on | Drops fillers such as "um", "uh" and "ehm". |
| Term list | empty | Fixes names and words the model gets wrong. See below. |

Setting the language to the one you speak is faster and a little more accurate than `auto`.

## Using it

Click into a text field, press the shortcut, and speak. Text is inserted phrase by phrase, into the field where you started. Press the shortcut again to stop. A recording stops by itself after 10 minutes.

Shortcut syntax: modifiers and one key, joined with `+`. Modifiers are `Ctrl`, `Alt` (or `Option`), `Shift` and `Meta` (or `Cmd`). The key is a letter, a digit, `Space`, a function key such as `F8`, or a browser key code such as `Backquote`. Examples: `Ctrl+Shift+Space`, `Alt+D`, `F8`.

The shortcut matches the physical key position (the browser's `KeyboardEvent.code`), not the letter printed on the key. On a QWERTZ keyboard, `Ctrl+Shift+Z` is the key labelled Y. A shortcut that cannot be read, or one on `Escape`, is replaced by `Ctrl+Shift+Space` and the server log notes `invalid-shortcut`.

Modes:

- `auto`: tap the shortcut to start, and tap again to stop. Or hold it and talk; dictation stops when you let go. A press shorter than 0.4 seconds counts as a tap.
- `toggle`: press to start, press again to stop.
- `hold`: talk while the keys are held. A new press while recording also stops it.

The shortcut starts dictation only when a text field has the focus. While recording, it always stops it.

Escape cancels the recording, also while the last phrases are still being transcribed after you stopped. Nothing more is inserted, text already inserted stays, and the audio on the server is dropped.

## Term list

One entry per line. Empty lines and lines that start with `#` are ignored.

- `wrong words => Right`: replaces the words the model wrote with the text on the right. Matching ignores capitals.
- A single term on its own line: fixes its capitals. A term of 4 or more characters with a lowercase letter also fixes every word that starts with it, so `Paperclip` fixes `paperclipu` to `Paperclipu`. Shorter terms and abbreviations such as `PR` or `NATO` match whole words only, so `PR` leaves `protože` alone.

Example:

```
vzhod tetu => Shoptetu
Paperclip
```

With this list, "pošli to na vzhod tetu" becomes "pošli to na Shoptetu", and "otevři paperclip" becomes "otevři Paperclip".

## Troubleshooting

These are the messages the plugin shows.

| Message | What to do |
| --- | --- |
| Microphone access is blocked. Allow it in the browser's site settings. | Open the site settings in the browser, allow the microphone for the Paperclip address, and try again. |
| No microphone found. | Connect a microphone and check that the system sees it. |
| The microphone is used by another app. | Close the other app (a call, a recorder) and try again. |
| The microphone needs an HTTPS page. | Open Paperclip over HTTPS or from `localhost`. |
| The speech model is downloading (N %). Try again in a moment. | Wait. This only happens after the first start or after the model files were removed. |
| The speech model could not be downloaded. Check the Paperclip server log. | Check that the server can reach `huggingface.co` and has 750 MB of free disk. The download is retried automatically. |
| Paperclip did not answer. Check the connection and try again. | Check the network between the browser and the server. Check that Paperclip is running. |
| Part of the recording could not be transcribed. | Say that part again. If it keeps happening, check the server log and the free RAM. |
| Recordings stop after 10 minutes. | Start a new recording. |
| The recording was interrupted on the server. Start again. | The plugin was restarted, or the browser lost contact for over a minute. Start again. |
| The text could not be put into the field. It was copied to the clipboard instead. | Paste the text with Ctrl+V (Cmd+V on a Mac). |
| The text could not be put into the field. | The field does not accept text. Click into another field and dictate again. |
| Dictation failed. Try again. | Any other error. Check the server log. |

If dictation is slow, lower the load on the server, raise the thread count, or pick a language instead of `auto`.

## Privacy

Audio goes from the browser to the Paperclip server over the connection you already use for Paperclip. It is recognised in memory on that server and is never written to disk and never sent anywhere else. The logs hold error codes, counts and times. They never hold audio or text.

## Speed

Measured on an Intel i5-6267U (macOS 12.7.6, 4 threads), without a GPU:

| Speech | Decode time |
| --- | --- |
| 5.4 s of Czech | 3.0 s |
| 15.3 s of Czech | 8.2 s |
| 40.1 s of Czech | 21.4 s |

The model uses about 1.15 GB of RAM. Speech is cut into phrases at pauses of 0.6 s, or at 8 s of continuous speech. Each phrase is decoded while you talk, so the text follows you with a short delay. When a phrase is cut in the middle of a sentence, the plugin removes the full stop at the cut and starts the next phrase in lower case, so the sentence reads as one. A name or a sentence that really starts there loses its capital too, unless a term in the term list restores it.

### End-to-end

40 s of continuous Czech speech fed in real time: all phrases but the last arrive while speaking; text complete 4.3 s after stop (8 s phrase limit). With natural pauses in speech the wait after stop is shorter, about half the length of the last phrase.

To repeat the real-model test, put `parakeet-tdt-0.6b-v3-Q8_0.gguf` in a folder and run:

```sh
DICTATION_MODELS_DIR=<folder> node --test test/e2e-real.test.js
```

The test feeds a 40 s recording at real-time pace and may download the Silero model into that folder. Without the variable it is skipped. `npm test` skips it.

## Credits

- [Orca](https://github.com/stablyai/orca) (MIT, Lovecast Inc.): the dictation design and the phrase segmenter (ported; see `NOTICE`).
- [transcribe.cpp](https://github.com/handy-computer/transcribe-cpp) (MIT): the speech engine, used through the `transcribe-cpp` package.
- Parakeet TDT 0.6B v3 by NVIDIA (CC-BY-4.0): the speech model, in GGUF form.
- Silero VAD (MIT): detects when you speak.

## Licence

MIT. See `LICENSE` and `NOTICE`.
