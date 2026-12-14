import type { Grid, ManualTempo } from './types.ts';

const mod = (a: number, n: number): number => ((a % n) + n) % n;

/**
 * Least-squares line through (beat index, time): bpm = 60 / slope. The offset is the fitted time at the
 * grid's downbeat index, so bar numbering carries over. Does not clamp bpm to the UI's range (`bpmRange`).
 */
export function fitManual(grid: Grid): ManualTempo {
  const b = grid.beats;
  const n = b.length;
  if (n < 2) return { bpm: 120, offset: (n ? b[0] : 0) + grid.downbeat * 0.5 };
  const mx = (n - 1) / 2;
  let my = 0;
  for (let i = 0; i < n; i++) my += b[i];
  my /= n;
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i++) {
    sxy += (i - mx) * (b[i] - my);
    sxx += (i - mx) ** 2;
  }
  const slope = sxy / sxx;
  return { bpm: 60 / slope, offset: my + slope * (grid.downbeat - mx) };
}

/** Inserts a midpoint between every pair of beats; the downbeat index doubles (normalised like `shiftDownbeat`). */
export function doubleTime(grid: Grid): Grid {
  const b = grid.beats;
  const out = new Float64Array(Math.max(2 * b.length - 1, 0));
  for (let i = 0; i < b.length; i++) {
    out[2 * i] = b[i];
    if (i + 1 < b.length) out[2 * i + 1] = (b[i] + b[i + 1]) / 2;
  }
  return { ...grid, beats: out, downbeat: mod(grid.downbeat * 2, grid.beatsPerBar) };
}

/** Keeps the beats with the downbeat's index parity; the downbeat index halves (normalised like `shiftDownbeat`). */
export function halfTime(grid: Grid): Grid {
  const parity = mod(grid.downbeat, 2);
  const out = new Float64Array(Math.max(Math.ceil((grid.beats.length - parity) / 2), 0));
  for (let k = 0; k < out.length; k++) out[k] = grid.beats[2 * k + parity];
  return { ...grid, beats: out, downbeat: mod((grid.downbeat - parity) / 2, grid.beatsPerBar) };
}

/** Moves the downbeat by `delta` beats; its index is normalised to [0, beatsPerBar), the first bar line. */
export function shiftDownbeat(grid: Grid, delta: number): Grid {
  return { ...grid, downbeat: mod(grid.downbeat + delta, grid.beatsPerBar) };
}
