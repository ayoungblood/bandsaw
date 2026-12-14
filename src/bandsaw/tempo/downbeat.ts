import type { AutoResult, Grid, TimeSignature } from './types.ts';

/** Bar phase k in [0, beatsPerBar) whose beats (index ≡ k mod beatsPerBar) have the highest mean accent. */
export function chooseDownbeat(accent: ArrayLike<number>, beatsPerBar: number): number {
  let best = 0;
  let bestMean = -Infinity;
  for (let k = 0; k < beatsPerBar; k++) {
    let sum = 0;
    let count = 0;
    for (let i = k; i < accent.length; i += beatsPerBar) {
      sum += accent[i];
      count++;
    }
    if (count && sum / count > bestMean) {
      bestMean = sum / count;
      best = k;
    }
  }
  return best;
}

/**
 * Beat grid from auto pulses. In compound meters (6/8, 9/8, 12/8) each pulse is a dotted quarter, split into 3
 * eighth beats by linear interpolation (the last reuses the previous interval); inserted beats get no accent.
 * The downbeat is the strongest bar phase.
 */
export function autoGrid(result: AutoResult, sig: TimeSignature): Grid {
  const { pulses, accent } = result;
  const split = isCompound(sig) && pulses.length > 1 ? 3 : 1;
  const beats = new Float64Array(pulses.length * split);
  const beatAccent = new Float32Array(beats.length);
  for (let i = 0; i < pulses.length; i++) {
    beats[i * split] = pulses[i];
    if (split > 1) {
      const step = (i + 1 < pulses.length ? pulses[i + 1] - pulses[i] : pulses[i] - pulses[i - 1]) / split;
      for (let j = 1; j < split; j++) beats[i * split + j] = pulses[i] + j * step;
    }
    beatAccent[i * split] = accent[i];
  }
  return { beats, beatsPerBar: sig.beatsPerBar, unit: sig.unit, downbeat: chooseDownbeat(beatAccent, sig.beatsPerBar) };
}

/** 6/8, 9/8 and 12/8: the pulse is a dotted quarter, three eighth-note beats. */
export function isCompound(sig: TimeSignature): boolean {
  return sig.unit === 8 && [6, 9, 12].includes(sig.beatsPerBar);
}
