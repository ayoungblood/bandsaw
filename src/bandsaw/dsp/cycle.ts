import { SEAM_SECONDS } from '../audio/scrub-core.ts';
import { CLARITY_THRESHOLD } from './analysis.ts';
import { extractWindow } from './buffer.ts';
import { nextPow2 } from './fft.ts';
import { PitchDetector } from './mpm.ts';

/** One wave period: [start, start + period), in seconds. */
export interface Cycle {
  start: number;
  period: number;
}

/** Finds the wave period under a position for Cycle scrubbing, with the pitch readout's MPM window and clarity rule. */
export class CycleFinder {
  private readonly window: Float32Array;
  private readonly detector: PitchDetector;

  constructor(
    private readonly mono: Float32Array,
    private readonly sampleRate: number,
  ) {
    this.window = new Float32Array(nextPow2(Math.ceil(0.08 * sampleRate)));
    this.detector = new PitchDetector(this.window.length, sampleRate);
  }

  /**
   * The period around `seconds`, or null when nothing is cyclic there (no pitch, or clarity below CLARITY_THRESHOLD).
   * The loop is shifted by whole periods (keeping its phase) to lie inside the buffer with the seam crossfade's read
   * before `start` and the interpolation's 2-sample reach after the period; null if no whole-period shift fits.
   */
  find(seconds: number): Cycle | null {
    const sr = this.sampleRate;
    extractWindow(this.mono, seconds * sr, this.window);
    const { hz, clarity } = this.detector.detect(this.window);
    if (!(hz > 0) || clarity < CLARITY_THRESHOLD) return null;
    const period = sr / hz;
    const lo = Math.min(period / 2, SEAM_SECONDS * sr) + 2;
    const hi = this.mono.length - period - 2;
    let start = cycleAnchor(this.mono, seconds * sr, period);
    if (start < lo || start > hi) start += Math.ceil((lo - start) / period) * period;
    return start <= hi ? { start: start / sr, period: period / sr } : null;
  }
}

/**
 * Where a loop of `period` samples around `center` starts: the fundamental's rising zero crossing nearest
 * `center − period / 2`. The phase comes from a Hann-windowed DFT bin over 4 periods, where every harmonic falls on a null
 * of the window's spectrum. It depends only on the audio, so nearby positions within a note give anchors whole periods
 * apart, and successive loops stay in phase.
 */
export function cycleAnchor(mono: Float32Array, center: number, period: number): number {
  const n = Math.max(4, Math.round(4 * period));
  const c0 = Math.round(center) - (n >> 1);
  const w = (2 * Math.PI) / period;
  let re = 0;
  let im = 0;
  for (let k = Math.max(0, -c0); k < n && c0 + k < mono.length; k++) {
    const x = mono[c0 + k] * (0.5 - 0.5 * Math.cos((2 * Math.PI * k) / n));
    re += x * Math.cos(w * k);
    im -= x * Math.sin(w * k);
  }
  // The fundamental is ~cos(w·k + θ), θ = arg(re + i·im); it rises through zero where w·k + θ = −π/2.
  const base = c0 - period * (0.25 + Math.atan2(im, re) / (2 * Math.PI));
  return base + period * Math.round((center - period / 2 - base) / period);
}
