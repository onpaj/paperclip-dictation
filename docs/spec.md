# Paperclip dictation: specification

A Paperclip plugin for voice dictation into comments and task text. Speech is transcribed on the Paperclip
server with a local model, and the text appears in the field while the user is still talking. The design
follows the dictation in [Orca](https://github.com/stablyai/orca) (MIT): `transcribe-cpp` with Parakeet,
Silero voice activity detection, phrase-by-phrase decoding, a standalone shortcut, filler removal and a
term list.

## Why a new plugin

The plugin used until now (`Sheepsticked/paperclip-voice`) records the whole message and transcribes it
after stop with a Python helper. On a CPU-only server that is slow (about 22 s for 40 s of speech on an
Intel i5-6267U), long messages run into Paperclip's 30 s limit on a plugin action, the Python setup fails
in ways the user cannot see, and the shortcut is fixed. That repository has no licence, so this plugin
reuses none of its code.

## Requirements

### Speed and limits

- R1. Audio goes to the server in chunks of 500 ms while the user speaks. The server cuts it into phrases
  at pauses of 0.6 s or more and transcribes each phrase as soon as it ends.
- R2. Each transcribed phrase appears in the field within about one chunk (500 ms) of being decoded.
- R3. No action waits longer than 20 s. `finish` returns what is ready after 20 s with `done: false`, and
  the client calls it again until `done: true`.
- R4. A phrase is cut at 8 s of speech even without a pause, at the quietest frame of its last 3 s. At such a
  cut the full stop is dropped and the next phrase starts in lower case.
- R5. A recording stops itself after 10 minutes, or after 60 s with no speech (setting; 0 turns it off).
- R6. One model is loaded for all users and kept in memory; it is unloaded after 15 idle minutes
  (setting). Decodes run one at a time, in arrival order.

### Errors

- R7. Every failure the user can hit shows a short plain message next to the field: no microphone
  permission, no microphone, page not on HTTPS, model still downloading (with percent), model download
  failed, server not reachable, transcription failed. Nothing fails silently.
- R8. The models download by themselves on first start, are checked against a SHA-256 hash, and are put
  in place only when complete. No Python, no install script, no GPU.
- R9. The worker logs failures with their reason and never logs audio or transcript text.

### Shortcut and button

- R10. A shortcut starts and stops dictation in whatever text field has focus. The shortcut is a setting
  (default `Ctrl+Shift+Space`; any key with optional `Ctrl`, `Alt`, `Shift`, `Meta`).
- R11. Shortcut mode is a setting: `auto` (default: a tap toggles, holding longer than 400 ms records
  until release), `toggle`, `hold`.
- R12. `Escape` cancels a recording: phrases not yet inserted are dropped; text already inserted stays
  (the user can undo it).
- R13. A mic button sits next to the `+` of Paperclip's comment and task composers and does the same as a
  tap of the shortcut for that composer's field.
- R14. While recording, a small status bubble by the field shows a red dot, the elapsed time, the voice
  level and how many phrases are still being transcribed.

### Text

- R15. Filler words are removed (Czech and English: `ehm`, `hm`, `hmm`, `eh`, `em`, `eee`, `ééé`, `um`,
  `uh`, `er`, `erm`), on by default.
- R16. A term list setting, one rule per line: `wrong words => Right` replaces a phrase, matched
  case-insensitively on word boundaries; a line with a single term (`Shoptet`) fixes its capitalisation,
  also at the start of longer words (Czech endings) when it has 4 or more characters and a lowercase
  letter; shorter terms and abbreviations (`PR`, `NATO`) match whole words only.
- R17. Text is inserted at the caret of the field the dictation started in, with a space added where it
  would otherwise run into the words around it.

### Platform

- R18. Runs on the Paperclip server's Node.js (24 or later) on macOS 11+ (x64 and arm64), Linux and
  Windows, wherever `transcribe-cpp` 0.6.0 ships a prebuilt package.
- R19. Works in current Chrome, Edge, Safari and Firefox on desktop.
- R20. MIT licence. Code taken from Orca keeps its copyright line in `NOTICE`.

## Out of scope

AI clean-up of the text, cloud speech services, a model picker, a floating mic for other fields, and
reading replies aloud.

## Measured on the test host (20 December 2026)

Parakeet TDT 0.6B v3 Q8_0 through `transcribe-cpp` 0.6.0, Intel i5-6267U, macOS 12.7.6, 4 threads:
load 0.4 to 2.5 s; 5.4 s of Czech speech in 3.0 s, 15.3 s in 8.2 s, 40.1 s in 21.4 s; about 1.15 GB RSS.
Errors seen: names ("Shoptetu" as "vzhod tetu") and occasional endings. The model's own `vocabulary`
option did not fix the name.

Phrase limit (end-to-end, 40 s of continuous Czech speech in real time): 20 s limit gave 10.1 s from stop to finished text; 8 s limit: text complete 4.3 s after stop (after joining phrases across cuts); 6 s limit with 0.4 s pause 3.1 s but "Díky" came out as "Dick". The limit is 8 s with a 0.6 s pause.
