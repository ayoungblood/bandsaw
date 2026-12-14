import { hzToNote } from '../dsp/notes.ts';

/** The log frequency axis of the spectrum panel, matching the peak list's range. */
export const MIN_HZ = 30;
export const MAX_HZ = 5000;
const OCTAVES = Math.log2(MAX_HZ / MIN_HZ);

/** Position of `hz` on an axis `length` px long (0 at MIN_HZ). */
export const hzToX = (hz: number, length: number): number => (Math.log2(hz / MIN_HZ) / OCTAVES) * length;
export const xToHz = (x: number, length: number): number => MIN_HZ * 2 ** ((x / length) * OCTAVES);

export interface AxisMark {
  hz: number;
  label: string;
}

/** Every C on the axis for the A4 reference (C1…C8 at 440 Hz). */
export function cMarks(a4 = 440): AxisMark[] {
  const marks: AxisMark[] = [];
  for (let midi = 12; midi <= 132; midi += 12) {
    const hz = a4 * 2 ** ((midi - 69) / 12);
    if (hz >= MIN_HZ && hz <= MAX_HZ) marks.push({ hz, label: hzToNote(hz, a4).label });
  }
  return marks;
}

/**
 * Maps FFT bins onto `length` axis pixels. Pixel p takes the max of the bins in [xToHz(p), xToHz(p + 1)); where a
 * pixel holds no bin (low frequencies), it interpolates between the two bins around its center (`end === start`).
 */
export interface PoolPlan {
  length: number;
  start: Int32Array;
  end: Int32Array; // exclusive
  frac: Float32Array;
  /** Highest bin read. */
  maxBin: number;
}

export function poolPlan(length: number, binHz: number, bins: number): PoolPlan {
  const plan = { length, start: new Int32Array(length), end: new Int32Array(length), frac: new Float32Array(length), maxBin: 0 };
  const bin = (x: number) => xToHz(x, length) / binHz;
  for (let p = 0; p < length; p++) {
    const s = Math.min(Math.ceil(bin(p)), bins - 1);
    const e = Math.min(Math.ceil(bin(p + 1)), bins);
    if (e > s) {
      plan.start[p] = s;
      plan.end[p] = e;
    } else {
      const c = bin(p + 0.5);
      const k = Math.min(Math.floor(c), bins - 2);
      plan.start[p] = plan.end[p] = k;
      plan.frac[p] = c - k;
    }
    plan.maxBin = Math.max(plan.maxBin, plan.end[p] > plan.start[p] ? plan.end[p] - 1 : plan.start[p] + 1);
  }
  return plan;
}

/** Applies `plan` to per-bin values (e.g. dB) into `out` (length `plan.length`). */
export function pool(plan: PoolPlan, input: ArrayLike<number>, out: Float32Array): void {
  const { start, end, frac } = plan;
  for (let p = 0; p < plan.length; p++) {
    const s = start[p];
    const e = end[p];
    if (e > s) {
      let m = input[s];
      for (let k = s + 1; k < e; k++) if (input[k] > m) m = input[k];
      out[p] = m;
    } else {
      out[p] = input[s] + (input[s + 1] - input[s]) * frac[p];
    }
  }
}
