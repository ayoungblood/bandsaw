# MIGRATION.md - bandsaw → akirayoungblood.com

Plan for moving bandsaw from its standalone repository into akirayoungblood.com as the tool `/projects/bandsaw/`. Status: steps 1–4 carried out 2026-11-07 (see `PLAN.md` Status and the site `CONTINUITY.md`); real-device checks and step 5 remain.

## Target conventions (from the site repo)

* Astro 7.3 (bundles Vite 8.3), static output, TypeScript 5.9 with `astro/tsconfigs/strict`. Code style uses semicolons and single quotes.
* No UI framework. Pages are `.astro` markup plus a vanilla `client.ts` with a `mount…(root)` function and a scoped `page.css`, as in `src/tools/gooey/`.
* Tools use a thin route in `src/pages/tools/<name>/index.astro`, with source in `src/tools/<name>/`. The tool is listed in `src/pages/tools/index.astro` (section "Music"), and its docs go in `requirements/projects/<name>/`.
* `Layout.astro` `standalone` mode (no site nav/footer), as used by midifall and gooey.
* Unit tests use `node:test` + `node:assert/strict` run by `tsx --test`. The directories are listed explicitly in the `npm test` script, and test files import sources with `.ts` extensions.
* Browser tests use Playwright (`tests/browser/*.spec.ts`) on Chrome, Firefox and WebKit. Chrome is muted with `--mute-audio` and Firefox with `media.volume_scale` 0. WebKit can't be muted, so specs that make sound skip it.
* AudioWorklets are already loaded with `?worker&url`, the same pattern bandsaw uses (`src/projects/monoxide/worklet-url.ts`). `worklet-env.d.ts` declares worklet globals ambiently for the whole project.
* The site requires responsive design and mobile support. It also lists Edge, Opera and Firefox derivatives, which are all Chromium or Gecko and so are already covered.

## Dependency changes

| bandsaw | In the site | Action |
|---|---|---|
| `signalsmith-stretch` ^1.3.2 | absent | **Add** to `dependencies` |
| `vite` ^8.3.6 | Astro bundles 8.3.3 | Drop; nothing used needs a version above 8.3.3 |
| `svelte`, `@sveltejs/vite-plugin-svelte`, `svelte-check`, `@tsconfig/svelte` | absent | **Drop**: port the UI to vanilla TS (see below) |
| `vitest` | absent | **Drop**: convert tests to `node:test` |
| `typescript` ^6 | ^5.9.3 | Use the site's 5.9. Bandsaw uses nothing TS 6-specific; confirm with `npm run check` (`astro check`) |
| e2e harness (raw CDP, `node:test`) | `@playwright/test` | Rewrite as Playwright specs. This also gives Firefox and WebKit coverage, which bandsaw has never had |

Net: one new runtime dependency (`signalsmith-stretch`), no new dev dependencies.

## Code changes

1. **Library code** (`src/lib/{dsp,waveform,audio}` → `src/bandsaw/{dsp,waveform,audio}/`): move it unchanged apart from adding semicolons. It is already framework-independent. Keep it tool-local; promote pieces such as `notes.ts` to `src/lib/` only when a second tool needs them.
2. **`Engine.create()` imports**: `engine.ts` statically imports `grain.ts`, which uses `?worker&url`, and `playback.ts`, which imports `signalsmith-stretch`. Neither loads under `tsx`. Vitest's `vi.mock` hid this; `node:test` can't do that without an experimental flag. Fix: move the real wiring into a separate `audio/create.ts` (or use dynamic imports inside `create()`), so `engine.ts` only depends on the `PlaybackLike` and `GrainLike` interfaces.
3. **Worklet typings**: `grain-processor.ts` declares the worklet globals module-locally, so it doesn't clash with the site's ambient `worklet-env.d.ts`. Keep that. Move `signalsmith-stretch.d.ts` along with the audio code.
4. **UI port, Svelte → vanilla TS** (~970 lines):
   * Markup goes into `index.astro` and `App.svelte`'s logic into `client.ts` (`mountBandsaw(root)`).
   * Each component becomes a small module: `waveform-view.ts`, `transport.ts`, `pitch-panel.ts`, `file-drop.ts`.
   * Reactivity is just "engine `subscribe` → update DOM" plus the existing per-frame rAF loop. Nothing needs fine-grained reactivity.
   * The scoped Svelte CSS moves into `page.css` under a `.bandsaw` root.
   * Keep bandsaw's palette scoped, as midifall does, but inherit the site's fonts. Space Mono already gives tabular figures.
   * Native range inputs stay. Switching speed/grain to the site's `mx-knob` controls is optional later polish.
5. **Docs**:
   * `REQUIREMENTS.md` and `PLAN.md` go to `docs/`.
   * bandsaw's `CONTINUITY.md` entries become a `## bandsaw` section in the site's `CONTINUITY.md`. Drop entries made obsolete: TS 7 pin, svelte-check quirks, Vitest, the raw-CDP harness.
   * Add `MIGRATION.md`'s decisions there too, and a line to the site `README.md`.
6. **Tests**:
   * The 93 unit tests go to `tests/bandsaw/*.test.ts`, with `tests/bandsaw/*.test.ts` added to `npm test`. `expect` becomes `assert`, plus a small `close()` helper like monoxide's. `vi.fn` becomes `node:test`'s `mock.fn`.
   * The 40 e2e tests go to `tests/browser/bandsaw.spec.ts`:
     * The audio tap becomes `page.addInitScript`, file loading `setInputFiles`, and Shift `keyboard.down('Shift')`.
     * The WAV fixture generator becomes a spec helper writing to `test-results/`.
     * Specs that produce sound skip WebKit, matching the site's convention.
     * Playwright's Chromium already disables background throttling, so the rAF-stall flags aren't needed.

## Touch support (decided: full support)

Add these to the requirements during the move. They replace bandsaw's "desktop only" target with the site's browser and mobile targets. Mouse and keyboard behavior is unchanged; branch on `PointerEvent.pointerType`.

* **Waveform gestures** (`touch-action: none` on the canvas so the page doesn't scroll or zoom):
  * Tap to seek.
  * One-finger drag to pan.
  * Two-finger pinch to zoom around the midpoint.
  * Drag an A/B marker to move it. Touch targets are at least 44 px wide, so the hit zone is wider than the drawn line.
* **Scrub**:
  * Press and hold (~300 ms, little movement) to start the grain at the finger. This replaces Shift.
  * Dragging while holding moves the grain; lifting the finger stops it and resumes playback if it was playing.
  * The pitch readout follows the finger, or the playhead when nothing is touched, since there is no hover.
* **Loop**: buttons for Set A and Set B (at the playhead) replace `[`/`]`. Loop and Clear buttons already exist. Drag-to-select stays mouse-only, because one-finger drag pans.
* **Layout**: responsive down to phone width. The transport wraps into rows, the pitch panel stacks below the waveform, and buttons are touch-sized. Keyboard hints are hidden on touch-only devices (`@media (hover: none)`).
* **iOS audio**:
  * Resume the AudioContext on the first `pointerup`/`touchend`.
  * Set `navigator.audioSession.type = 'playback'` where supported (Safari 17+), so the ringer switch doesn't silence Web Audio.
  * Mobile Safari memory is limited: a 10-minute stereo file needs ~200 MB+ across the decoded buffer, the mono mixdown and the worklet copies. Measure this, and consider a duration warning.
* **Tests**:
  * Add Playwright mobile projects (an iPhone profile on WebKit, a Pixel profile on Chromium, `hasTouch`). Playwright's `touchscreen` only taps.
  * Drive drag, long-press and pinch with CDP `Input.dispatchTouchEvent` on Chromium. On WebKit, use synthetic `PointerEvent`s.
  * Real-device checks (iPhone, Android) stay manual.

## Steps

1. Add `signalsmith-stretch` to the site; copy the library code and its unit tests, converted; `npm test` and `npm run check` pass.
2. Port the UI (vanilla TS) and add the route, listing entry and docs; check manually with `make preview` at `/projects/bandsaw/`.
3. Port the e2e suite to Playwright and run `npm run test:browser` on all three engines. Fix Firefox/WebKit issues, the first real test of the open items in bandsaw's PLAN.md.
4. Add touch support and responsive layout, with mobile Playwright projects; then do real-device checks.
5. Once the site version passes, delete this repo. Confirm with the user before deleting.

## Decisions

* **Mobile**: full touch support (above).
* **UI**: port Svelte to vanilla TS, consistent with the site's other tools. This reverses bandsaw's earlier Svelte choice; no framework is added to the site.
* **This repo**: delete after the site version is verified.
