/** Shared note-bar types (see requirements/projects/bandsaw/NOTES.md). */

/**
 * Frame-wise pitch track of the whole file, filled progressively. Frame i is centred at `i * hop` seconds.
 * `computed[i] === 1` once frame i's hz, clarity and onset are all final; until then its values are meaningless
 * (segmentation must not read a missing onset as "no onset").
 */
export interface PitchTrack {
  hop: number; // seconds between frames
  hz: Float32Array; // MPM fundamental, 0 when none
  clarity: Float32Array; // MPM clarity, 0–1
  onset: Float32Array; // onset strength at the frame, normalised so ≥ 1 counts as an onset
  level: Float32Array; // RMS of the frame's pitch window, dB relative to the file's sample peak
  computed: Uint8Array;
}

/** A detected note, quantized to sixteenth-note cells of the grid. Label and color derive from `hz` at draw time. */
export interface Note {
  t0: number; // seconds, start of the first cell
  t1: number; // seconds, end of the last cell
  startCell: number; // sixteenth-cell index (cell 0 starts at the grid's beat 0)
  endCell: number; // exclusive
  hz: number; // median fundamental over the note
}
