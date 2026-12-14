# TEMPO.md - bandsaw tempo grid

Plan for the "Tempo" feature in `REQUIREMENTS.md`. Status: implemented 2026-11-08 (workstreams 1–5 plus an independent review whose 10 findings were fixed); see CONTINUITY.md for decisions and validation. Outstanding: listening tests and real-recording/real-device checks.

## Decisions

Owner decisions (2026-11-07):

* Auto follows tempo drift: it produces a list of beat times. Manual is one constant BPM plus an offset.
* Auto guesses the downbeat from accent strength; the user can shift it ±1 beat.
* Auto is correctable (×2, ÷2, downbeat shift), and Manual starts from the auto result.
* All four extras are in scope: snap to beats, a bar.beat readout, a metronome click, and tap tempo.

Defaults chosen during planning (revisit if wrong):

* BPM counts the denominator note. For compound meters (6/8, 9/8, 12/8), Auto treats the detected pulse as a dotted quarter and splits it into 3 eighth-note beats. ×2/÷2 fixes a wrong guess.
* Bar 1 starts at the offset (Manual) or at the first downbeat (Auto). Earlier bars are numbered 0, −1, ….
* Snap applies only when setting loop points, never to seeks. Holding Alt bypasses it for mouse drags; on touch, the bypass is the snap control set to Off.
* Tap tempo needs at least 4 taps and resets after a 2 s real-time gap. It uses the median interval of the last 8 taps, measured in track time (`engine.position`), so it works at any speed. It is available in Manual mode only.
* Auto analysis runs lazily: the first time Auto is selected for a file, in a Web Worker, cached per file. Changing the time signature reruns only downbeat selection, which is cheap.

## Architecture

```
src/bandsaw/
  tempo/
    grid.ts           Grid model: beats, snapping, bar.beat lookup (pure)
    onset.ts          onset-strength envelope from mono audio (pure)
    track.ts          tempo estimation + dynamic-programming beat tracker + beat refinement (pure)
    downbeat.ts       downbeat phase from accent strength (pure)
    fit.ts            least-squares constant-tempo fit, ×2/÷2 (pure)
    tap.ts            tap-tempo accumulator (pure)
    tempo.worker.ts   runs onset → track in a worker
    analyze.ts        main-thread wrapper: worker lifecycle, cancellation, per-file cache
  audio/metronome.ts  lookahead click scheduler
  tempo-panel.ts      UI module (mode, BPM, signature, offset, tap, auto corrections, snap, click)
```

### Grid model (`grid.ts`)

One representation serves both modes, so drawing, snap and readout share one code path:

```ts
interface Grid {
  beats: Float64Array;   // sorted beat times in seconds, covering the whole track
  beatsPerBar: number;   // time-signature numerator
  downbeat: number;      // index of bar 1, beat 1 in `beats`
  subdivision: number;   // denominator, for labels only
}
```

* Manual builds `beats` from BPM and offset, extended back to 0 and forward to the duration. At 300 BPM, 10 minutes is 3000 beats, which is trivial.
* Times before the first beat or after the last are extrapolated at the local period.
* Functions:
  * `beatsIn(grid, t0, t1)` yields the beats to draw, by binary search.
  * `snap(grid, t, resolution)` interpolates subdivisions linearly between neighbouring beats, so snapping still works on a drifting grid.
  * `barBeatAt(grid, t)` returns `{ bar, beat, fraction }`.
  * `fromManual(bpm, offset, sig, duration)`.

### Auto pipeline (in the worker)

1. **Onset envelope** (`onset.ts`):
   * Decimate the mono mixdown to ~11 kHz, then take an STFT (1024-sample frame, hop ~5.8 ms).
   * Compute log-magnitude spectral flux (positive differences only, summed over bands), then remove a local mean and half-wave rectify.
   * Also keep a low-band (< 200 Hz) flux for accent and downbeat scoring.
2. **Tempo** (`track.ts`): autocorrelate the envelope and weight it with a log-normal prior centred near 110 BPM, searching 40–240 BPM.
3. **Beats** (`track.ts`): dynamic-programming beat tracker (Ellis 2007, as in librosa's `beat_track`):
   * Each beat's score is its onset strength plus the best predecessor, with a penalty on the log-ratio of the interval to the period.
   * The tightness parameter sets how much drift is allowed.
   * Backtrack from the best end beat, then trim weak leading and trailing beats.
4. **Refine**: move each beat to the envelope maximum within ±20 ms. The ~10 ms tracking hop is too coarse for the 0.5 ms/px zoom.
5. **Confidence**: combine the peak-to-median ratio of the tempo autocorrelation with the mean onset strength at beats versus off-beats. Below a threshold (tuned on fixtures), the UI shows a low-confidence warning.
6. **Downbeat** (`downbeat.ts`, also on the main thread): for each phase k in 0..N−1, sum the low-band and full-band accent at beats with index ≡ k (mod N) and pick the strongest. The UI shift buttons rotate k.

Corrections and Manual pre-fill (`fit.ts`):

* ×2 inserts midpoints.
* ÷2 drops alternate beats, keeping the downbeat's parity.
* The Manual pre-fill is a least-squares line through the beats: slope = period, and the intercept is moved to the first downbeat ≥ 0.

**Worker transfer**: post a copy of the mono mixdown, which is 10.6 MB/min (~106 MB for 10 minutes), and decimate inside the worker. Measure peak memory on a 10-minute file. If iOS can't cope, stream it in chunks, or decimate in chunks on the main thread and send ~2.6 MB/min instead. Cancel the work when a new file loads.

Build check: load the worker with `?worker` (Vite emits a bundled script). Confirm in dev and in the build on all three engines, as was done for monoxide's worklets. The `new URL()` caveat in CONTINUITY applies to worklets; check whether it also applies here.

### Metronome (`audio/metronome.ts`)

* Uses a lookahead scheduler: a ~25 ms timer that schedules clicks ≤ 150 ms ahead, playing two pre-rendered click `AudioBuffer`s (accent and normal, ~15 ms, with a fast attack and exponential decay) through `AudioBufferSourceNode`s.
* The clicks go through a gain node into `master`. Creating a node per click is fine, because the no-per-grain-node rule covers only the grain engine.
* **Timing**: a beat at track time t is heard at `anchorTime + (t − anchorPos) / rate`, the same mapping Playback uses for Signalsmith's `schedule`. Output latency is the same for clicks and music, so it cancels out.
* **Library change**: `Playback` exposes a read-only `timeline` with `{ anchorTime, anchorPos, rate, loop, playing }`, and `Engine` passes it through. The scheduler walks forward from the anchor and wraps from B to A when the loop is enabled.
* On seek, rate change, loop change, pause or grain start, it calls `stop()` on every scheduled source and clears its queue, so the clicks re-anchor without doubling.

### UI

* **Tempo row** (`tempo-panel.ts`): a second toolbar row under the transport that wraps on narrow screens. It contains:
  * the mode select (Off/Manual/Auto) and the time signature (number input plus a denominator select);
  * Manual: BPM, offset (seconds with ms, plus −10/−1/+1/+10 ms nudges), Set 1 at playhead, and Tap;
  * Auto: a status line (Analyzing…, the average BPM, a low-confidence badge), ×2, ÷2, ◀ 1 ▶ (downbeat shift), and Edit in Manual;
  * Snap (Off/Bar/Beat/½/¼) and Click (toggle plus level).
  It subscribes to a small tempo store (`{ mode, sig, manual, auto, snap, click }` plus a derived `Grid | null`), the same subscribe→DOM pattern as the engine.
* **Render** (`waveform/render.ts`): `WaveformScene` gains `grid: { beats, bars, subdivisions } | null`, which the view precomputes for the visible range each frame (`beatsIn`).
  * Lines are drawn under the waveform: beat lines faint, subdivision lines fainter, and bar lines brighter and 2 px wide on HiDPI, with bar numbers in the ruler.
  * Density thinning: subdivisions draw only when spaced ≥ 12 px, beats ≥ 4 px, and bars every 2ⁿ when bar spacing < 24 px.
  * New `WaveformColors`: `beat`, `bar`, `subdivision`.
* **Snap** (`waveform-view.ts`): loop drag, marker drag, and the `[`/`]` and Set A/B handlers in `client.ts` pass times through `snap()` when a grid exists and snap isn't Off. Alt held during a mouse drag bypasses it.
* **Readout**: `.time` gains a `.barbeat` span (`12.3`), driven per frame from the playhead, or from the cursor while hovering or touching.
* **Keys**: `T` taps (Manual mode). Key hints gain `T tap`; Alt bypasses snap.

## Workstreams

1 and 2 can run in parallel (pure modules, no UI). 3 depends on 1 and 2's interfaces. 4 can run in parallel with 3. 5 comes last.

1. **Grid + fit + tap** (`grid.ts`, `fit.ts`, `tap.ts`) with unit tests:
   * constant grid round-trips;
   * snap on constant and ramped grids;
   * bar.beat with negative bars;
   * ×2/÷2 parity;
   * the least-squares fit recovers BPM and offset;
   * the tap median ignores one outlier and resets after a gap.
2. **Auto analysis** (`onset.ts`, `track.ts`, `downbeat.ts`, worker + `analyze.ts`) with unit tests on synthetic signals:
   * click tracks at 60/120/180 BPM with offsets, where beats must be within 5 ms;
   * a tempo ramp of 100→112 BPM over 60 s, where beats must track within 10 ms;
   * accented downbeats in 3/4, 4/4 and 6/8, where the downbeat is correct;
   * a bass-like decaying-sine line;
   * silence and noise, which give low confidence and no crash.
   Benchmark a 10-minute signal under tsx and record it in CONTINUITY.
3. **UI**: tempo row, render changes, snap, readout, keyboard, and mobile layout down to 320 px.
4. **Metronome**: the Playback `timeline` change and `metronome.ts`. Unit-test the scheduling math (heard times across rate and loop wrap) with a fake timeline.
5. **Browser tests** (`tests/browser/bandsaw.spec.ts` and the touch spec):
   * grid lines appear at the expected x positions (a pixel-column probe like `playheadCols`);
   * bar.beat readout;
   * snap on drag and Set A/B;
   * tap tempo via `T` with a tolerance;
   * Auto on a generated click-track fixture (average BPM and beat lines within tolerance; ×2/÷2/shift);
   * metronome signal on the silent fixture, with timing checked against expected beats via the analyser tap. This is audible, so it skips WebKit.
   Then run the full suite, update CONTINUITY.md, and mark PLAN.md Status.

## Risks and open items

* **Beat tracking quality on isolated parts**: sustained pads, legato vocals and rubato will track poorly. Confidence and manual fallback are the mitigation. Listen-test on real recordings before calling it done.
* **Compound-meter guessing**: the dotted-quarter rule is a default; ×2/÷2 may not be enough when Auto locks onto the eighth note in 6/8. In that case add an explicit "pulse = ♪/♩." toggle.
* **Worker memory** on iOS for long files (see Worker transfer).
* **Metronome alignment**: Signalsmith's playhead ignores `ctx.outputLatency`, but clicks share the output path. Verify by ear at 0.25× and across loop wraps; also check that click scheduling survives tab backgrounding, where the timer is throttled. The lookahead may need to grow when `document.hidden`.
