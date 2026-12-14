/** Synthetic chord progressions for the chord tests (44.1 kHz, deterministic). */
import { melody, onCells } from './note-fixtures.ts';
import type { Tone } from './note-fixtures.ts';
import { click, rng, SR } from './tempo-fixtures.ts';
import { INTERVALS } from '../src/bandsaw/chords/types.ts';
import type { ChordQuality } from '../src/bandsaw/chords/types.ts';
import type { Grid } from '../src/bandsaw/tempo/types.ts';

/** `beats` beats of a chord (root pitch class, quality, optional bass pitch class), or a rest when `root` is null. */
export interface Spec {
  root: number | null;
  quality?: ChordQuality;
  bass?: number;
  beats: number;
}

export const chord = (root: number, quality: ChordQuality, beats: number, bass?: number): Spec => ({ root, quality, beats, bass });
export const rest = (beats: number): Spec => ({ root: null, beats });

/** Beat times at constant tempo, `count` beats plus one. */
export const steady = (bpm: number, count: number): Float64Array => Float64Array.from({ length: count + 1 }, (_, i) => (i * 60) / bpm);

/** Beat times of a tempo that ramps linearly from `from` to `to` BPM. */
export function ramp(from: number, to: number, count: number): Float64Array {
  const beats = new Float64Array(count + 1);
  for (let i = 1; i <= count; i++) beats[i] = beats[i - 1] + 60 / (from + ((to - from) * (i - 0.5)) / count);
  return beats;
}

export const gridOf = (beats: Float64Array): Grid => ({ beats, beatsPerBar: 4, unit: 4, downbeat: 0 });

export interface RenderOptions {
  harmonics?: number;
  drums?: boolean; // noise hat on every beat and a 50 Hz kick on beat 1 of each bar
  a4?: number; // reference pitch the recording is tuned to
}

/** Per-beat spec of a progression (one entry per beat of the grid). */
export function perBeat(specs: Spec[]): Spec[] {
  return specs.flatMap((s) => Array.from({ length: s.beats }, () => s));
}

/**
 * Audio of a progression on the given beat times: upper voices in the octave above middle C, bass (the chord root
 * unless `bass` is given) in the octave from C2, harmonic tones with 1/k partials.
 */
export function render(specs: Spec[], beats: Float64Array, { harmonics = 4, drums = false, a4 = 440 }: RenderOptions = {}): Float32Array {
  const seconds = beats[beats.length - 1];
  const out = new Float32Array(Math.round(seconds * SR));
  const detune = 12 * Math.log2(a4 / 440);
  const at = (i: number) => beats[i];
  const tones: Tone[] = [];
  let start = 0;
  for (const s of specs) {
    if (s.root !== null) {
      const t0 = at(start);
      const t1 = at(start + s.beats);
      for (const interval of INTERVALS[s.quality ?? 'maj']) tones.push({ midi: 60 + ((s.root + interval) % 12) + detune, t0, t1 });
      tones.push({ midi: 36 + (s.bass ?? s.root) + detune, t0, t1 });
    }
    start += s.beats;
  }
  const mix = melody(tones, seconds, harmonics, 0.12);
  out.set(mix.subarray(0, out.length));
  if (drums) {
    const rand = rng(5);
    for (let i = 0; i < beats.length - 1; i++) {
      click(out, beats[i], 0.3, i % 4 === 0 ? 50 : 0, rand);
      click(out, (beats[i] + beats[i + 1]) / 2, 0.15, 0, rand);
    }
  }
  return out;
}

/** Notes of a bass-only version of `render` (for a separate bass signal): the bass voices alone. */
export function renderBass(specs: Spec[], beats: Float64Array, harmonics = 4, a4 = 440): Float32Array {
  const detune = 12 * Math.log2(a4 / 440);
  const tones: Tone[] = [];
  let start = 0;
  for (const s of specs) {
    if (s.root !== null) tones.push(...onCells([[36 + (s.bass ?? s.root) + detune, s.beats]], (c) => beats[c], start));
    start += s.beats;
  }
  return melody(tones, beats[beats.length - 1], harmonics, 0.3);
}
