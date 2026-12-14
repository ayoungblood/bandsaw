import { FFT } from './fft.ts';

export interface SpectralPeak {
  /** Interpolated peak frequency in Hz. */
  hz: number;
  /** Level relative to the strongest peak in the result (strongest = 0 dB). */
  db: number;
}

export interface PeakOptions {
  maxPeaks?: number; // default 5
  minHz?: number; // default 30
  maxHz?: number; // default 5000
  thresholdDb?: number; // default -30, relative to the strongest peak
}

/** Absolute floor for the strongest peak, in dB re a full-scale sine. Below this the input counts as silence. */
const FLOOR_DB = -80;
const PREFILTER_DB = 3; // slack for interpolated peaks exceeding their bin value

/** Hann-windowed FFT peak picker with parabolic interpolation on log magnitude. */
export class PeakFinder {
  private readonly fftSize: number;
  private readonly sampleRate: number;
  private readonly fft: FFT;
  private readonly window: Float32Array;
  private readonly re: Float32Array;
  private readonly im: Float32Array;
  private readonly db: Float32Array;
  private readonly candHz: Float32Array;
  private readonly candDb: Float32Array;

  constructor(fftSize: number, sampleRate: number) {
    this.fftSize = fftSize;
    this.sampleRate = sampleRate;
    this.fft = new FFT(fftSize);
    this.window = new Float32Array(fftSize);
    for (let i = 0; i < fftSize; i++) {
      this.window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / fftSize);
    }
    this.re = new Float32Array(fftSize);
    this.im = new Float32Array(fftSize);
    const bins = fftSize / 2 + 1;
    this.db = new Float32Array(bins);
    this.candHz = new Float32Array(bins);
    this.candDb = new Float32Array(bins);
  }

  /** Bin spacing of `spectrum`, Hz. */
  get binHz(): number {
    return this.sampleRate / this.fftSize;
  }

  /** Magnitude per bin (0…fftSize/2) of the last `find()` input, in dB re a full-scale sine. Shared and overwritten by the next call; read-only. */
  get spectrum(): Float32Array {
    return this.db;
  }

  /** samples.length must equal fftSize. Returns peaks sorted strongest first; empty for silence. */
  find(samples: Float32Array, options: PeakOptions = {}): SpectralPeak[] {
    const { maxPeaks = 5, minHz = 30, maxHz = 5000, thresholdDb = -30 } = options;
    const { fftSize: n, re, im, db, candHz, candDb } = this;
    const binHz = this.sampleRate / n;
    for (let i = 0; i < n; i++) re[i] = samples[i] * this.window[i];
    im.fill(0);
    this.fft.forward(re, im);

    // dB re a full-scale sine: a Hann-windowed sine of amplitude 1 peaks at n/4.
    const lo = Math.max(2, Math.ceil(minHz / binHz));
    const hi = Math.min(n / 2 - 2, Math.floor(maxHz / binHz));
    const norm = 4 / n;
    let maxBin = -Infinity;
    for (let k = 0; k <= n / 2; k++) {
      db[k] = 10 * Math.log10(((re[k] * re[k] + im[k] * im[k]) * norm * norm) + 1e-20);
      if (k >= lo && k <= hi && db[k] > maxBin) maxBin = db[k];
    }
    if (maxBin + PREFILTER_DB < FLOOR_DB) return [];

    let count = 0;
    let top = -Infinity;
    for (let k = lo; k <= hi; k++) {
      const b = db[k];
      if (b <= db[k - 1] || b < db[k + 1] || b < maxBin + thresholdDb - PREFILTER_DB) continue;
      const a = db[k - 1];
      const c = db[k + 1];
      const shift = (0.5 * (a - c)) / (a - 2 * b + c);
      candHz[count] = (k + shift) * binHz;
      candDb[count] = b - 0.25 * (a - c) * shift;
      if (candDb[count] > top) top = candDb[count];
      count++;
    }
    if (count === 0 || top < FLOOR_DB) return [];

    const peaks: SpectralPeak[] = [];
    for (let i = 0; i < count; i++) {
      if (candDb[i] >= top + thresholdDb) peaks.push({ hz: candHz[i], db: candDb[i] - top });
    }
    peaks.sort((p, q) => q.db - p.db);
    return peaks.slice(0, maxPeaks);
  }
}
