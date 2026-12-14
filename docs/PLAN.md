# PLAN.md - bandsaw

Implementation plan for the MVP in `REQUIREMENTS.md`. Keep exported library signatures stable; if a change is unavoidable, update every caller and note it here.

## Commands

Run from the site root:

* `make preview` (dev server, `/projects/bandsaw/`), `npm run build`, `npm run preview`
* `npm run check` (astro check), `npm test` (`tests/bandsaw/*.test.ts`, `node:test` via tsx)
* `npm run test:browser` (Playwright; bandsaw specs in `tests/browser/bandsaw*.spec.ts`)

## Architecture

```
src/pages/index.astro   thin route
src/bandsaw/
  index.astro, page.css      markup and scoped styles (.bandsaw root)
  client.ts                  mountBandsaw(root): app shell, keyboard shortcuts, rAF loop, iOS audio unlock
  waveform-view.ts, transport.ts, pitch-panel.ts, file-drop.ts, format.ts
                             UI modules (thin: wire Engine/Analyzer state to the DOM)
  dsp/                       pure TS, no Web Audio: notes, fft, mpm, spectrum, buffer, analysis
  waveform/                  peaks (min/max pyramid), viewport (zoom/pan math), render (Canvas 2D)
  audio/                     grain-core (pure OLA), grain-processor (worklet), grain (node wrapper),
                             playback (Signalsmith Stretch wrapper), engine (orchestrator, interfaces only),
                             create (createEngine(): real AudioContext/Playback/GrainPlayer wiring)
```

Data flow:

1. `Engine.load(file)` decodes to an `AudioBuffer`, makes a mono mixdown, and hands the buffer to `Playback` (stereo, Signalsmith Stretch) and the mono copy to `GrainPlayer`.
2. `createEngine()` builds the engine; the UI builds a `PeakPyramid` and an `Analyzer` from `engine.mono`.
3. Each animation frame, the UI reads `engine.position`, redraws the waveform, and runs `Analyzer.analyze()` at the cursor (or the playhead when the mouse is off the waveform).
4. Holding Shift over the waveform (or a ~300 ms long-press on touch) calls `engine.startGrain` / `moveGrain` / `stopGrain`.

Key decisions (see `CONTINUITY.md` for rationale):

* Analysis reads the original mono audio on the main thread, never the audio output.
* The grain engine is one long-lived worklet; position changes are messages, not new nodes.
* The loop region uses Signalsmith's native `loopStart`/`loopEnd`.
* `engine.ts` depends only on the `PlaybackLike`/`GrainLike` interfaces, so it loads under tsx; the real wiring is in `create.ts`.
* The grain worklet is bundled with Vite's `?worker&url` import as a static asset; Signalsmith loads its own worklet from a Blob URL. Neither needs COOP/COEP.

## Workstreams

Historical (standalone repo, `lib/` = today's `src/bandsaw/`). Workstreams 1–5 ran in parallel; 6 ran after them.

1. **DSP** – `lib/dsp/*` with unit tests on synthetic signals (sines, harmonic stacks, noise, silence).
2. **Waveform** – `lib/waveform/*`; unit tests for `PeakPyramid` (against brute force) and `Viewport` (clamping, zoom anchor, round-trips).
3. **Grain engine** – `grain-core.ts` (tested: constant gain at 50% overlap, no discontinuities on start/stop/move, edges zero-padded), `grain-processor.ts`, `grain.ts`.
4. **Playback + Engine** – `playback.ts`, `engine.ts`, Signalsmith type declarations; unit tests for pure Engine logic (rate snapping, loop ordering, grain pause/resume) using fakes.
5. **UI** – `App.svelte`, `components/*`: file drop/picker, waveform canvas + mouse interactions, transport (play/pause, speed, loop toggle/clear, grain length, A4), pitch panel, keyboard (`Space`, `Shift`, `[`, `]`, `L`, `Esc`).
6. **Integration & verification** – make `check`, `test`, `build` pass; fix cross-module mismatches; smoke-test in a browser.

## Done Criteria (MVP)

* `npm run check`, `npm test`, `npm run build` all pass with no warnings.
* Manual browser check (Chrome, Firefox, Safari): load MP3/WAV/FLAC/M4A, play at 0.25×–1.0× without pitch change, loop A–B seamlessly, Shift-scrub without clicks, readout and peak list correct on a test tone and on an isolated instrument.

## Status

* [x] Scaffold (Vite 8, Svelte 5, TypeScript 6, Vitest, signalsmith-stretch) and interface stubs
* [x] 1 DSP
* [x] 2 Waveform
* [x] 3 Grain engine
* [x] 4 Playback + Engine
* [x] 5 UI
* [x] 6 Integration & verification (headless Chrome, dev + production build)
* [x] Migrated to the site (`MIGRATION.md`): vanilla TS UI, `node:test` units, Playwright e2e, touch support
* [ ] Manual listening test: grain clicks, loop wrap, pause fades, stretch quality at 0.25×
* [ ] Firefox and Safari pass, including Safari pinch and engine start before a user gesture
* [ ] Real MP3/FLAC/M4A files and real-device performance on long tracks
* [x] Tempo grid (manual/auto, snap, bar.beat, metronome, tap): `TEMPO.md`
* [x] Note bars: `NOTES.md`
* [x] Zoom to 0.125 ms/px, Cycle scrub mode, A4 precision, spectrum panel (`SPECTRUM.md`)
* [x] Stem separation (Demucs, WebGPU/WASM, multi-track mute/solo): `SEPARATION.md`
* [ ] Listening check of Cycle mode on real recordings; iOS A4 decimal entry in comma locales
* [x] Note bars on real recordings: thresholds retuned on Demucs stems (`NOTES.md`)
* [ ] Note bars on full mixes (no separation) and listening checks
* [x] Chords, key, transpose and stem volume: `CHORDS.md`
* [ ] Chord accuracy on songs with known charts; transpose listening check
* [x] Stem zip download and upload: `STEM-ZIPS.md`
* [ ] Stem zips: real 6-stem download/re-upload, download size and encode time on a 10-minute song
* [ ] Tempo listening tests: metronome alignment at 0.25× and across loop wraps, Auto on real recordings
* [ ] Real-device touch checks (iPhone, Android), including iOS memory on long files
