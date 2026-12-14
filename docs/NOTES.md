# NOTES.md - bandsaw note bars

Plan for "Note Bars" in `REQUIREMENTS.md`. Status: implemented (2026-11-09; details and measurements in `CONTINUITY.md`, bandsaw section). Outstanding:

* Retuned 2026-11-21 on Demucs stems of four CC songs (`CONTINUITY.md`): recall of clear notes 0.56 → 0.90. Still untuned: the onset detector itself, and full mixes without separation.
* iOS memory: the worker briefly holds a full-rate copy of the mono audio (~106 MB for 10 minutes at 44.1 kHz) plus the decimated copy (~53 MB), on top of the main thread's mono. Untested on low-memory iPhones.

## Decisions

Owner decisions (2026-11-08):

* A tempo grid is required.
* Bars are snapped to grid cells, piano-roll style.
* Color is by pitch class.

Defaults chosen during planning (revisit if wrong):

* The analysis cell is a sixteenth note. A note needs at least 2 cells (an eighth note). Compound meters use the same rule, measured from the grid's beat unit (an eighth note in 6/8 is one beat).
* "Steady" means at least 75% of a cell's pitch frames are within ±40¢ of the cell's median, with median clarity ≥ 0.8 (was 80%, ±35¢, 0.9 from fixtures; retuned on real stems 2026-11-21).
* "Lands near a grid line": an onset peak within ±max(25 ms, ⅛ of a cell) of the note's first cell boundary, or a pitch change of ≥ 70¢ across that boundary (legato), or the previous cell being mostly unpitched or ≥ 70¢ away without being steady (entry, scoop). A note with none of these isn't shown. Notes quieter than 40 dB below the file's sample peak are dropped.
* Notes toggle default: on. The lane is a fixed-height strip (~22 CSS px) at the bottom of the canvas, below the waveform.

## Architecture

The work splits into two stages:

1. An expensive **pitch track**, computed once per file in a worker. It is independent of the grid and of A4.
2. A cheap **segmentation**, run on the main thread whenever the grid changes.

```
src/bandsaw/
  notes/
    pitch-track.ts   frame-wise MPM pitch track: hz, clarity, onset per frame, per 2 s block (pure)
    segment.ts       grid cells → steady cells → merged notes (pure)
    color.ts         pitch class/octave → OKLCH color (pure)
    notes.worker.ts  computes the pitch track progressively, in prioritized chunks
    track-notes.ts   main-thread wrapper: worker lifecycle, chunk priority
  waveform/render.ts note lane drawing
```

### Pitch track

* **Frames:** a 10 ms hop. The MPM window is the same as the readout's (≥ 80 ms, for low bass), run on a 2× decimated copy (~22 kHz) to halve the cost. Store `hz` and `clarity` as Float32Arrays per frame.
* **Onsets:** the tempo onset envelope (`tempo/onset.ts`), computed by the worker per 2 s block with the pitch frames (block ± 0.5 s, so it matches a whole-file envelope) and normalised against the peaks within ±10 s. A frame counts as computed only once its onset is known, so segmentation never reads a missing onset as "no onset" (that merged repeated notes).
* **Cost:** a 10-minute file is 60k frames. At roughly 0.2–0.3 ms per decimated MPM frame, that is ~15 s in total, too slow to do all at once. So the worker computes in ~2 s chunks.
  * Chunks are prioritized: visible range first, then outward from the playhead. The main thread sends the current view each time it changes.
  * Partial results stream back, and segmentation runs on what has arrived.
  * Measure the real cost first. If it is small enough, compute the whole track at once and drop the prioritization.
* **Memory:** two Float32Arrays at 100 frames/s is ~0.5 MB for 10 minutes. The worker needs the mono copy, like tempo analysis; consider sharing one worker for both.

### Segmentation (`segment.ts`)

* For each sixteenth-note cell (subdivided linearly between beats, so drifting grids work): take the median pitch in cents, the fraction of frames within ±35¢, and the median clarity. A cell is steady if both thresholds pass.
* Merge adjacent steady cells whose medians are within ±35¢ of each other into a run.
* Keep a run if it is ≥ 2 cells long and its first boundary passes the onset or legato test.
* A run ends at a pitch change, an unsteady cell, or a new onset on the same pitch (a repeated note), which splits it.
* The output is `{ startCell, endCell, t0, t1, hz, cents }[]`. Label text and color are derived when drawing, so an A4 change only relabels.

### Rendering

* Notes are drawn in the lane:
  * Rounded rectangles filled with the pitch-class color.
  * The label (`C#3 +8¢`) is drawn inside the bar when it fits, falls back to `C#3`, and is omitted when there's no room.
  * A text color picked for contrast.
* Only notes in the visible range are drawn, by binary search over notes sorted by t0. No per-frame allocation.
* **Color** (`color.ts`): hue = 30° × pitch class, offset so C sits at a clear red. OKLCH chroma ~0.13; lightness 0.55–0.80 across octaves 1–6, clamped. Check contrast against the lane background and the label text.

### UI and state

* The `notes` flag lives in `TempoStore`, persisted the same way as snap and click (kept across file loads).
* A Notes toggle sits in the tempo row (`data-notes`, `.on` + `aria-pressed`).
* The lane adds its height to the view's minimum height, so the canvas grows only when the view is at that minimum (mobile). On a taller, flex-filled view the waveform gives up the lane's 22 px instead, which avoids a vertical page scrollbar.
* Hover or touch on a bar does nothing new for now; the existing pitch readout already follows the cursor.

## Workstreams

1. **Pure modules** (`pitch-track.ts`, `segment.ts`, `color.ts`) with unit tests on synthetic signals:
   * a sine melody on a 120 BPM grid gives exact notes and cents;
   * detuned notes (+8¢) report +8¢;
   * vibrato within ±60¢ is steady and ±100¢ is not;
   * a repeated note splits on the onset;
   * a legato pitch change splits without an onset;
   * a note shorter than an eighth is dropped;
   * an off-grid start snaps to the nearest line; an entry from silence needs no onset; a note 45 dB down is dropped;
   * a drifting grid works;
   * silence and noise give no notes;
   * bass at E1 and B0 works;
   * color hue and lightness mapping, and contrast.
   Benchmark the pitch track on 10 minutes.
2. **Worker and chunk prioritization** (`notes.worker.ts`, `track-notes.ts`): streaming, abort on new file, cache. Verify in dev and the build on all three engines, as with the tempo worker.
3. **UI:** the lane and drawing, the toggle, and the store wiring; re-segment on grid change and relabel on A4 change.
4. **Browser tests:** a generated melody fixture on a known grid shows bars at the expected cells with the expected labels and colors. Also check the A4 relabel, the toggle, no bars with tempo Off, no bars on noise, the mobile layout, and that the visible range fills within ~1 s on a 10-minute file.
5. **Independent review**, then fixes, then the full suite and docs.

1 and 2 can run in parallel. 3 needs the interfaces of 1 and 2. 4 and 5 run after 3.

## Risks

* **Real recordings:** reverb tails, slides and vibrato will suppress many notes. That is acceptable by design, but tune the thresholds on real isolated parts before calling it done.
* **Low notes:** a B0 needs a ≥ 65 ms window, which is coarse against sixteenth cells at fast tempos (a sixteenth at 180 BPM is 83 ms). Cells at the start and end of a note will look unsteady, so require only the interior cells to pass and let the edge cells inherit.
* **Octave errors in MPM** (common on bass): don't correct them automatically. Run-level medians smooth out single-frame jumps.
