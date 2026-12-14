import { FFT, nextPow2 } from './fft.ts';

export interface PitchResult {
  /** Detected fundamental in Hz, or 0 when no pitch was found. */
  hz: number;
  /** MPM clarity (normalized NSDF peak height), 0..1. */
  clarity: number;
}

const SILENCE_POWER = 1e-6; // mean square at -60 dBFS RMS
const KEY_RATIO = 0.9;

/** McLeod Pitch Method. Uses FFT-based autocorrelation so it is cheap enough to run every frame. */
export class PitchDetector {
  private readonly windowSize: number;
  private readonly sampleRate: number;
  private readonly tauMin: number;
  private readonly tauMax: number;
  private readonly fft: FFT;
  private readonly re: Float32Array;
  private readonly im: Float32Array;
  private readonly sumSq: Float64Array; // sumSq[i] = sum of squares of the first i samples
  private readonly nsdf: Float32Array;
  private readonly keys: Int32Array;

  constructor(windowSize: number, sampleRate: number, minHz = 30, maxHz = 5000) {
    this.windowSize = windowSize;
    this.sampleRate = sampleRate;
    this.tauMin = Math.max(1, Math.floor(sampleRate / maxHz));
    this.tauMax = Math.min(Math.ceil(sampleRate / minHz), windowSize - 2);
    const fftSize = nextPow2(windowSize * 2); // zero-padding avoids circular wrap
    this.fft = new FFT(fftSize);
    this.re = new Float32Array(fftSize);
    this.im = new Float32Array(fftSize);
    this.sumSq = new Float64Array(windowSize + 1);
    this.nsdf = new Float32Array(this.tauMax + 2);
    this.keys = new Int32Array(this.tauMax + 1);
  }

  /** samples.length must equal windowSize. */
  detect(samples: Float32Array): PitchResult {
    const { windowSize: n, re, im, sumSq, nsdf, keys, tauMin, tauMax } = this;
    for (let i = 0; i < n; i++) {
      const x = samples[i];
      re[i] = x;
      sumSq[i + 1] = sumSq[i] + x * x;
    }
    const total = sumSq[n];
    if (total / n < SILENCE_POWER) return { hz: 0, clarity: 0 };
    re.fill(0, n);
    im.fill(0);

    // Autocorrelation via Wiener-Khinchin: |FFT|^2 then inverse.
    this.fft.forward(re, im);
    for (let i = 0; i < re.length; i++) {
      re[i] = re[i] * re[i] + im[i] * im[i];
      im[i] = 0;
    }
    this.fft.inverse(re, im);

    // NSDF(tau) = 2 r(tau) / m'(tau), m'(tau) = sum of squares of both overlapping segments.
    for (let t = 0; t <= tauMax + 1; t++) {
      const m = sumSq[n - t] + total - sumSq[t];
      nsdf[t] = m > 0 ? (2 * re[t]) / m : 0;
    }

    // Key maximum: highest point of each positive lobe (skipping the lobe at tau = 0).
    let count = 0;
    let highest = 0;
    let t = 0;
    while (t <= tauMax && nsdf[t] > 0) t++;
    while (t <= tauMax) {
      while (t <= tauMax && nsdf[t] <= 0) t++;
      let best = -1;
      while (t <= tauMax && nsdf[t] > 0) {
        if (t >= tauMin && (best < 0 || nsdf[t] > nsdf[best])) best = t;
        t++;
      }
      // Skip lobes whose top is cut off by either range edge.
      if (best >= 0 && nsdf[best - 1] <= nsdf[best] && nsdf[best + 1] <= nsdf[best]) {
        keys[count++] = best;
        if (nsdf[best] > highest) highest = nsdf[best];
      }
    }
    if (count === 0) return { hz: 0, clarity: 0 };

    let pick = keys[0];
    for (let i = 0; i < count; i++) {
      if (nsdf[keys[i]] >= KEY_RATIO * highest) {
        pick = keys[i];
        break;
      }
    }

    // Parabolic interpolation of the peak position and height.
    const a = nsdf[pick - 1];
    const b = nsdf[pick];
    const c = nsdf[pick + 1];
    const denom = a - 2 * b + c;
    const shift = denom < 0 ? Math.max(-1, Math.min(1, (0.5 * (a - c)) / denom)) : 0;
    const tau = pick + shift;
    const clarity = Math.min(1, b - 0.25 * (a - c) * shift);
    return { hz: this.sampleRate / tau, clarity };
  }
}
