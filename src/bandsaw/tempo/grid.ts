import type { BarBeat, BeatEvent, Grid, ManualTempo, SnapResolution, TimeSignature } from './types.ts';

/** Beat period used when a grid has fewer than two beats (TempoStore never produces one). */
const FALLBACK_PERIOD = 0.5;

/** Minimum on-screen spacing in pixels: beat lines, subdivision lines, and (after thinning) bar lines. */
const MIN_BEAT_PX = 4;
const MIN_SUB_PX = 12;
const MIN_BAR_PX = 24;

const mod = (a: number, n: number): number => ((a % n) + n) % n;

/**
 * Constant grid with period 60/bpm covering [0, duration]: it includes the beat at or just before 0 and
 * the one at or just after `duration`. `downbeat` is the index of the beat at `m.offset`; when the offset
 * lies far outside the track that index falls outside the array (negative or ≥ length), and bar numbering
 * still works through extrapolation in `beatTime`.
 */
export function fromManual(m: ManualTempo, sig: TimeSignature, duration: number): Grid {
  const period = 60 / m.bpm;
  const first = Math.floor(-m.offset / period); // beat index (relative to the downbeat) at or before 0
  const last = Math.max(Math.ceil((duration - m.offset) / period), first + 1);
  const beats = new Float64Array(last - first + 1);
  for (let k = 0; k < beats.length; k++) beats[k] = m.offset + (first + k) * period;
  return { beats, beatsPerBar: sig.beatsPerBar, unit: sig.unit, downbeat: 0 - first }; // `0 -` avoids −0
}

/**
 * Time of beat index `i`, extrapolated outside the array at the period of the first/last interval.
 * Fractional indices interpolate linearly between neighbouring beats.
 */
export function beatTime(grid: Grid, i: number): number {
  const b = grid.beats;
  const n = b.length;
  if (n < 2) return (n ? b[0] : 0) + i * FALLBACK_PERIOD;
  if (i <= 0) return b[0] + i * (b[1] - b[0] || FALLBACK_PERIOD);
  if (i >= n - 1) return b[n - 1] + (i - (n - 1)) * (b[n - 1] - b[n - 2] || FALLBACK_PERIOD);
  const k = Math.floor(i);
  return b[k] + (i - k) * (b[k + 1] - b[k]);
}

/** Fractional beat index at time `t`: the inverse of `beatTime`, found by binary search. */
export function beatPosition(grid: Grid, t: number): number {
  const b = grid.beats;
  const n = b.length;
  if (n < 2) return (n ? t - b[0] : t) / FALLBACK_PERIOD;
  if (t <= b[0]) return (t - b[0]) / (b[1] - b[0] || FALLBACK_PERIOD);
  if (t >= b[n - 1]) return n - 1 + (t - b[n - 1]) / (b[n - 1] - b[n - 2] || FALLBACK_PERIOD);
  let lo = 0; // invariant: b[lo] <= t < b[hi]
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (b[mid] <= t) lo = mid;
    else hi = mid;
  }
  return lo + (t - b[lo]) / (b[hi] - b[lo]);
}

/** Bar and beat at time `t`; bar 1 starts at the downbeat, earlier bars are 0, −1, …. */
export function barBeatAt(grid: Grid, t: number): BarBeat {
  let p = beatPosition(grid, t) - grid.downbeat;
  const r = Math.round(p);
  if (Math.abs(p - r) < 1e-9) p = r; // exact beat times must not land just below their beat
  const i = Math.floor(p);
  return {
    bar: Math.floor(i / grid.beatsPerBar) + 1,
    beat: mod(i, grid.beatsPerBar) + 1,
    fraction: p - i,
  };
}

/** `bar.beat`, e.g. "12.3", "0.4", "−1.2" (U+2212 minus, as in `formatCents`). */
export function formatBarBeat(bb: BarBeat): string {
  // Bar padded to 3 columns (like %3d) so the readout keeps its width during playback.
  return `${`${bb.bar < 0 ? '−' : ''}${Math.abs(bb.bar)}`.padStart(3)}.${bb.beat}`;
}

const STEPS: Record<Exclude<SnapResolution, 'off' | 'bar'>, number> = { beat: 1, half: 2, quarter: 4 };

/** Bounds for `snap`: the result lies strictly after `after` and/or strictly before `before`. */
export interface SnapLimit {
  after?: number;
  before?: number;
}

const EPS = 1e-6; // in grid steps: a bound on a grid point excludes that point

/**
 * Nearest grid point to `t` at the given resolution; subdivisions interpolate between neighbouring beats.
 * With a limit it is the nearest point strictly inside it (e.g. the first point after A when the nearest is ≤ A).
 */
export function snap(grid: Grid, t: number, res: SnapResolution, limit: SnapLimit = {}): number {
  if (res === 'off') return t;
  // Grid points are `origin + k·step` beat positions; bars count from the downbeat.
  const step = res === 'bar' ? grid.beatsPerBar : 1 / STEPS[res];
  const origin = res === 'bar' ? grid.downbeat : 0;
  const unit = (x: number) => (beatPosition(grid, x) - origin) / step;
  let k = Math.round(unit(t));
  if (limit.after !== undefined) k = Math.max(k, Math.floor(unit(limit.after) + EPS) + 1);
  if (limit.before !== undefined) k = Math.min(k, Math.ceil(unit(limit.before) - EPS) - 1);
  return beatTime(grid, origin + k * step);
}

/** Beats with time in [t0, t1), accented on bar beat 1. Partially applied it is a `BeatSource`. */
export function beatEvents(grid: Grid, t0: number, t1: number): BeatEvent[] {
  const out: BeatEvent[] = [];
  let i = Math.floor(beatPosition(grid, t0)) - 1;
  while (beatTime(grid, i) < t0) i++;
  for (let t = beatTime(grid, i); t < t1; t = beatTime(grid, ++i)) {
    out.push({ time: t, accent: mod(i - grid.downbeat, grid.beatsPerBar) === 0 });
  }
  return out;
}

export interface GridLine {
  time: number;
  kind: 'bar' | 'beat' | 'sub';
  bar?: number; // bar number, set on bar lines
}

/**
 * Lines to draw for times in [t0, t1] at `secondsPerPixel`, thinned by local on-screen spacing:
 * subdivisions (the finest of ½ / ¼ beat spaced ≥ 12 px) only when ½ beat ≥ 12 px, beats when ≥ 4 px,
 * and, when a bar is under 24 px, only every 2ⁿ-th bar counted from bar 1 (so bar numbers stay round; the
 * others' first beats draw as beat lines).
 */
export function gridLines(grid: Grid, t0: number, t1: number, secondsPerPixel: number): GridLine[] {
  const out: GridLine[] = [];
  if (!(secondsPerPixel > 0)) return out;
  const { beatsPerBar: n, downbeat: d } = grid;
  for (let i = Math.floor(beatPosition(grid, t0)); ; i++) {
    const a = beatTime(grid, i);
    if (a > t1) break;
    const b = beatTime(grid, i + 1);
    const beatPx = (b - a) / secondsPerPixel;
    if (a >= t0) {
      const bar = (i - d) / n + 1;
      let step = 0; // draw every `step`-th bar, from bar 1; a skipped bar's first beat is a beat line
      if (mod(i - d, n) === 0) {
        const barPx = (beatTime(grid, i + n) - a) / secondsPerPixel;
        for (step = 1; barPx * step < MIN_BAR_PX && step < 2 ** 30; ) step *= 2;
      }
      if (step && mod(bar - 1, step) === 0) out.push({ time: a, kind: 'bar', bar });
      else if (beatPx >= MIN_BEAT_PX) out.push({ time: a, kind: 'beat' });
    }
    if (beatPx >= 2 * MIN_SUB_PX) {
      const parts = beatPx >= 4 * MIN_SUB_PX ? 4 : 2;
      for (let s = 1; s < parts; s++) {
        const t = a + ((b - a) * s) / parts;
        if (t >= t0 && t <= t1) out.push({ time: t, kind: 'sub' });
      }
    }
  }
  return out;
}
