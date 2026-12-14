# SPECTRUM.md - bandsaw spectrum panel

Plan for "Spectrum Panel" in `REQUIREMENTS.md`. Status: implemented (2026-11-09; details and measurements in `CONTINUITY.md`, bandsaw section). Outstanding: a check on real recordings and devices.

## Decisions

Owner decisions (2026-11-09):

* Both views, Spectrum and Spectrogram, behind a toggle.
* A musical log frequency axis.

Defaults chosen during planning:

* The axis spans 30 Hz–5 kHz, with a C marker per octave (C1…C8).
* The spectrogram window is ±1 s.
* Spectrum is the default view, and the toggle is kept for the session, not persisted.

## Design

* **Data:**
  * `Analyzer.analyze()` already runs the ≥ 180 ms Hann FFT for the peak list.
  * It will expose that magnitude spectrum in dB (a shared, reused `Float32Array`; read-only) instead of the panel running a second FFT. Expected cost increase: ~0.
  * The fundamental (`hz`) and `peaks` come from the same `Reading`.
* **Log axis** (`spectrum/axis.ts`, pure):
  * `x = log2(f / 30) / log2(5000 / 30) × width`.
  * C positions from `hzToNote` math.
  * Bins map to columns by max-pooling the bins that fall in each pixel column (low frequencies have fewer bins than pixels, so interpolate there).
* **Spectrum view:**
  * A canvas with a filled curve over the axis, plus a dB grid (−80…0 dBFS, referenced like PeakFinder's full-scale sine).
  * Markers for the fundamental (accent color) and the peaks (dimmer).
  * Redrawn every frame from the shared spectrum.
  * No allocations per frame.
* **Spectrogram view** (`spectrum/spectrogram.ts`):
  * Columns sit on a global time grid: hop 10 ms; the FFT is 4096 at 44.1 kHz (~93 ms), which is enough for a usable bass resolution at this size.
  * Each column is a `Uint8Array` of log-axis magnitudes for the panel height, cached in an LRU keyed by column index. ±1 s at 10 ms is 201 columns; the cache holds ~2000.
  * Each frame computes at most a budget of missing columns (~4 ms, nearest to the position first), so the view fills in progressively when jumping.
  * Rendering blits through an `ImageData` with a perceptual colormap (dark to bright, readable on the dark theme), plus a position line and fundamental and peak ticks at the position column.
  * Changing the panel height invalidates the cache.
* **UI:**
  * `<section class="spectrum">` sits next to `.pitch` in `index.astro`, with a two-button toggle (`data-spectrum-view="spectrum|spectrogram"`, `aria-pressed`).
  * It stacks under the pitch panel on narrow screens.
  * It uses theme colors from CSS custom properties, like the waveform.

## Tests

* **Unit:**
  * axis mapping and C positions;
  * bin → column pooling;
  * a spectrogram column for a sine landing in the right row;
  * the cache budget and eviction;
  * the spectrum exposed by `Analyzer` matching a direct FFT.
* **Browser:**
  * The panel renders for a 440 Hz sine, with the brightest spectrum column at x(440) ± 2 px.
  * The spectrogram shows a horizontal band at 440 and moves with the cursor.
  * The toggle works.
  * No overflow at 375/320 px, and no console errors.
  * Frame time stays fine while hovering, measured with rAF deltas in Chrome.
