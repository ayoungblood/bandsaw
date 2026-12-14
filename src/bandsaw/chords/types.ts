/** Shared chord types (see requirements/projects/bandsaw/CHORDS.md). Pitch classes are 0–11 with C = 0. */

export type ChordQuality = 'maj' | 'min' | 'dim' | 'aug' | 'sus2' | 'sus4' | '7' | 'maj7' | 'm7';

/** Chord tones above the root in semitones, root first. */
export const INTERVALS: Record<ChordQuality, readonly number[]> = {
  maj: [0, 4, 7],
  min: [0, 3, 7],
  dim: [0, 3, 6],
  aug: [0, 4, 8],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  '7': [0, 4, 7, 10],
  maj7: [0, 4, 7, 11],
  m7: [0, 3, 7, 10],
};

export const QUALITIES = Object.keys(INTERVALS) as ChordQuality[];

/** A tonal center. */
export interface Key {
  tonic: number;
  minor: boolean;
}

/**
 * One chord per run of beats with the same chord, snapped to the grid. `startBeat`/`endBeat` (exclusive) are beat indices
 * into the grid (`beatTime`); `t0`/`t1` are those times clipped to the audio. No chord: `root`, `quality` and `bass` are null.
 */
export interface Chord {
  t0: number;
  t1: number;
  startBeat: number;
  endBeat: number;
  root: number | null;
  quality: ChordQuality | null;
  bass: number | null; // slash bass: a chord tone other than the root; null in root position
  confidence: number; // 0–1, mean template similarity over the block (0 for no chord)
}

/**
 * Audio analysis independent of the grid. Frame i is centred at `i * hop` seconds. Chroma is 12 bins per frame
 * (`treble[i * 12 + pc]`), already corrected by `tuning`.
 */
export interface ChordFrames {
  hop: number; // seconds between frames
  duration: number; // seconds of audio
  tuning: number; // whole-file offset from A4 = 440 Hz in cents, in [−50, 50)
  treble: Float32Array; // harmony chroma, sums to 1 per frame (0 for silent frames)
  bass: Float32Array; // bass chroma, sums to 1 per frame (0 when no bass is found)
  level: Float32Array; // RMS of the harmony signal around the frame (linear, full scale = 1)
}
