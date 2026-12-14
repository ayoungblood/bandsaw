/** Synthetic melodies for the note-bar tests (44.1 kHz, deterministic). */
import { SR } from './tempo-fixtures.ts';
import { createPitchTrack, PitchTracker } from '../src/bandsaw/notes/pitch-track.ts';
import type { PitchTrack } from '../src/bandsaw/notes/types.ts';

export interface Tone {
  midi: number; // may be fractional (detuned)
  t0: number;
  t1: number;
  legato?: boolean; // joins the previous tone with no envelope dip (no onset)
  vibrato?: [cents: number, hz: number];
}

export const midiHz = (midi: number): number => 440 * 2 ** ((midi - 69) / 12);

/**
 * Phase-continuous tones: 5 ms attack, 10 ms release (both skipped across a legato join), `harmonics` partials
 * with 1/k amplitudes, peak amplitude `amp`.
 */
export function melody(tones: Tone[], seconds: number, harmonics = 1, amp = 0.5): Float32Array {
  const out = new Float32Array(Math.round(seconds * SR));
  let norm = 0;
  for (let k = 1; k <= harmonics; k++) norm += 1 / k;
  let phase = 0;
  tones.forEach((tone, n) => {
    const joinsNext = tones[n + 1]?.legato && tones[n + 1].t0 === tone.t1;
    const i0 = Math.round(tone.t0 * SR);
    const i1 = Math.min(out.length, Math.round(tone.t1 * SR));
    if (!tone.legato) phase = 0;
    for (let i = i0; i < i1; i++) {
      const t = i / SR;
      let env = 1;
      if (!tone.legato) env = Math.min(env, (t - tone.t0) / 0.005);
      if (!joinsNext) env = Math.min(env, (tone.t1 - t) / 0.01);
      const [depth, rate] = tone.vibrato ?? [0, 0];
      const hz = midiHz(tone.midi) * 2 ** ((depth * Math.sin(2 * Math.PI * rate * (t - tone.t0))) / 1200);
      phase += (2 * Math.PI * hz) / SR;
      let s = 0;
      for (let k = 1; k <= harmonics; k++) s += Math.sin(k * phase) / k;
      out[i] += (amp * Math.max(0, env) * s) / norm;
    }
  });
  return out;
}

/** Tones on consecutive cells from cell `start`: [midi, cells][], with `at(cell)` the time of a cell boundary. */
export function onCells(notes: [number, number][], at: (cell: number) => number, start = 0): Tone[] {
  let c = start;
  return notes.map(([midi, cells]) => ({ midi, t0: at(c), t1: at((c += cells)) }));
}

/** Pitch track of `x` (fully computed, with onsets). */
export function trackOf(x: Float32Array, sampleRate = SR): PitchTrack {
  const track = createPitchTrack(x.length / sampleRate);
  const tracker = new PitchTracker(x, sampleRate);
  tracker.computeFrames(track, 0, track.hz.length);
  return track;
}
