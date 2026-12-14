/** Shared tempo types (see requirements/projects/bandsaw/TEMPO.md). */

export interface TimeSignature {
  beatsPerBar: number; // numerator, 1–16
  unit: number; // denominator: 2, 4, 8 or 16; BPM counts this note value
}

/**
 * Beat grid for both modes. `beats` are the times of every `unit`-note beat in seconds, sorted.
 * Times outside [beats[0], beats[last]] are extrapolated at the nearest local period, so any integer
 * beat index (including negative ones) has a time.
 */
export interface Grid {
  beats: Float64Array;
  beatsPerBar: number;
  unit: number;
  downbeat: number; // index into `beats` of bar 1, beat 1
}

export interface ManualTempo {
  bpm: number; // 20–300, or 60–900 in compound meters (see `bpmRange`)
  offset: number; // seconds: time of bar 1, beat 1 (may be negative or past 0)
}

export type SnapResolution = 'off' | 'bar' | 'beat' | 'half' | 'quarter';

/** `bar` is 1 at the downbeat (0, −1, … before it); `beat` is 1-based; `fraction` in [0, 1). */
export interface BarBeat {
  bar: number;
  beat: number;
  fraction: number;
}

/** A click for the metronome: track time in seconds, and whether it is beat 1 of a bar. */
export interface BeatEvent {
  time: number;
  accent: boolean;
}

/** Beat events with time in [t0, t1), in order. */
export type BeatSource = (t0: number, t1: number) => BeatEvent[];

/** Output of automatic analysis (before the time signature is applied). */
export interface AutoResult {
  pulses: Float64Array; // detected pulse times in seconds (follows drift)
  accent: Float32Array; // accent strength per pulse (low-band weighted), for downbeat choice
  bpm: number; // average pulse tempo
  confidence: number; // 0–1
  lowConfidence: boolean;
}
