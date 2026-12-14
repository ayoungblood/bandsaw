import { FFT, nextPow2 } from '../dsp/fft.ts';

/** Onset-strength envelopes; frame i is at time `offset + i / rate` seconds. */
export interface Onsets {
  full: Float32Array; // full-band log spectral flux, local mean removed, half-wave rectified
  low: Float32Array; // the same below LOW_HZ, for accent
  rate: number; // frames per second
  offset: number; // seconds
  /** Strongest onset within ±radius s of `time`, from a short-window (11.6 ms, 1.45 ms hop) flux; 0 if none. */
  refine(time: number, radius: number): { time: number; strength: number };
}

const TARGET_RATE = 11025;
const HOP_SECONDS = 0.0058;
const FRAME_SECONDS = 0.04; // rounded up to a power of two: 512 samples (46 ms) at 11 kHz
const FINE_FRAME_SECONDS = 0.01; // 128 samples (11.6 ms) at 11 kHz, for timing
const FINE_HOP_SECONDS = 0.00145;
const LOW_HZ = 200;
const COMPRESSION = 1e4; // log(1 + γ|X|) with |X| = 1 for the loudest sine: ~80 dB of range
// Flux peaks a little after the onset (Hann edge plus log rise), later over a louder background. Measured on
// clicks at 0 to −20 dB, alone and over noise and a sine: the 46 ms envelope peaks 0–8 ms late, the fine flux
// within a ~2 ms spread.
const LATENCY = 0.0055;
const FINE_LATENCY = 0.0025;
const MEAN_SECONDS = 0.5; // local-mean window
const SILENCE = 1e-6; // decimated peak below which the input counts as silent (−120 dBFS)

/**
 * Low-pass (Blackman-windowed sinc, −6 dB at 0.45 of the output rate, ~0.27 of it wide) and keep every
 * `factor`-th sample. Zero-phase: output j is at input sample j·factor. Fills only out[from, to) when given.
 */
export function decimate(
  x: Float32Array,
  factor: number,
  out: Float32Array = new Float32Array(Math.ceil(x.length / factor)),
  from = 0,
  to = out.length,
): Float32Array {
  if (factor <= 1) {
    out.set(x.subarray(from, to), from);
    return out;
  }
  const half = 10 * factor;
  const taps = 2 * half + 1;
  const h = new Float32Array(taps);
  const fc = 0.45 / factor;
  let sum = 0;
  for (let k = 0; k < taps; k++) {
    const n = k - half;
    const sinc = n === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * n) / (Math.PI * n);
    const w = 0.42 + 0.5 * Math.cos((Math.PI * n) / (half + 1)) + 0.08 * Math.cos((2 * Math.PI * n) / (half + 1));
    h[k] = sinc * w;
    sum += h[k];
  }
  for (let k = 0; k < taps; k++) h[k] /= sum;
  for (let j = from; j < to; j++) {
    const start = j * factor - half;
    const k0 = Math.max(0, -start);
    const k1 = Math.min(taps, x.length - start);
    let acc = 0;
    for (let k = k0; k < k1; k++) acc += h[k] * x[start + k];
    out[j] = acc;
  }
  return out;
}

/**
 * Onset strength from mono audio: decimate to ~11 kHz, Hann STFT (46 ms frames, hop ~5.8 ms), log-magnitude
 * positive spectral flux (full band and < 200 Hz), then local-mean removal and half-wave rectification.
 * Frame i's flux covers the samples that entered the window in the last hop, so it is timed at their middle,
 * less LATENCY. `refine` repeats this with short frames around one time, for precise pulse placement.
 * `peak` (the input's peak by default) sets the log compression, so slices of one file can share it.
 */
export function onsetEnvelope(mono: Float32Array, sampleRate: number, peak?: number): Onsets {
  const factor = Math.max(1, Math.round(sampleRate / TARGET_RATE));
  const fs = sampleRate / factor;
  const x = decimate(mono, factor);
  const hop = Math.round(HOP_SECONDS * fs);
  const frames = Math.ceil(x.length / hop) + 1;
  const full = new Float32Array(frames);
  const low = new Float32Array(frames);
  const rate = fs / hop;
  const offset = -0.5 / rate - LATENCY;

  if (peak === undefined) {
    peak = 0;
    for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]));
  }
  if (peak < SILENCE) return { full, low, rate, offset, refine: (time) => ({ time, strength: 0 }) };

  const spectra = new LogSpectra(x, nextPow2(Math.round(FRAME_SECONDS * fs)), peak);
  const lowBins = Math.min(spectra.bins, Math.floor((LOW_HZ * spectra.size) / fs));
  let prev = new Float32Array(spectra.bins + 1); // frame 0 ends at sample 0: silent
  const a = new Float32Array(spectra.bins + 1);
  let b = new Float32Array(spectra.bins + 1);
  for (let t = 1; t < frames; t += 2) {
    spectra.pair(t * hop, (t + 1) * hop, a, b);
    full[t] = rise(prev, a, spectra.bins);
    low[t] = rise(prev, a, lowBins);
    if (t + 1 < frames) {
      full[t + 1] = rise(a, b, spectra.bins);
      low[t + 1] = rise(a, b, lowBins);
    }
    [prev, b] = [b, prev];
  }
  const width = Math.max(1, Math.round(MEAN_SECONDS * rate));
  detrend(full, width);
  detrend(low, width);

  const fine = new LogSpectra(x, nextPow2(Math.round(FINE_FRAME_SECONDS * fs)), peak);
  const fineHop = Math.max(1, Math.round(FINE_HOP_SECONDS * fs));
  const refine = (time: number, radius: number) => {
    // Fine frame f ends at sample f·fineHop and is timed at (f − ½)·fineHop, less FINE_LATENCY.
    const frame = (t: number) => ((t + FINE_LATENCY) * fs) / fineHop + 0.5;
    const first = Math.ceil(frame(time - radius));
    const flux = new Float32Array(Math.max(0, Math.floor(frame(time + radius)) - first + 1));
    let p = new Float32Array(fine.bins + 1);
    const c = new Float32Array(fine.bins + 1);
    let d = new Float32Array(fine.bins + 1);
    fine.pair((first - 1) * fineHop, (first - 1) * fineHop, p, c);
    for (let i = 0; i < flux.length; i += 2) {
      fine.pair((first + i) * fineHop, (first + i + 1) * fineHop, c, d);
      flux[i] = rise(p, c, fine.bins);
      if (i + 1 < flux.length) flux[i + 1] = rise(c, d, fine.bins);
      [p, d] = [d, p];
    }
    let m = 0;
    for (let i = 1; i < flux.length; i++) if (flux[i] > flux[m]) m = i;
    if (!(flux[m] > 0)) return { time, strength: 0 };
    let pos = m;
    if (m > 0 && m < flux.length - 1) {
      const curve = flux[m - 1] - 2 * flux[m] + flux[m + 1];
      if (curve < 0) pos += (0.5 * (flux[m - 1] - flux[m + 1])) / curve;
    }
    return { time: ((first + pos - 0.5) * fineHop) / fs - FINE_LATENCY, strength: flux[m] };
  };
  return { full, low, rate, offset, refine };
}

/** Positive spectral difference summed over bins 1..last. */
function rise(from: Float32Array, to: Float32Array, last: number): number {
  let s = 0;
  for (let k = 1; k <= last; k++) if (to[k] > from[k]) s += to[k] - from[k];
  return s;
}

/** Log-magnitude spectra, log(1 + γ|X|), of Hann frames ending at given samples (exclusive) of `x`. */
class LogSpectra {
  readonly bins: number;
  private readonly fft: FFT;
  private readonly win: Float32Array;
  private readonly re: Float32Array;
  private readonly im: Float32Array;
  private readonly gain: number;

  constructor(
    private readonly x: Float32Array,
    readonly size: number,
    peak: number,
  ) {
    this.bins = size / 2;
    this.fft = new FFT(size);
    this.win = new Float32Array(size);
    for (let i = 0; i < size; i++) this.win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size);
    this.re = new Float32Array(size);
    this.im = new Float32Array(size);
    this.gain = (COMPRESSION * 4) / (size * peak); // Hann: a sine of amplitude `peak` peaks at size/4
  }

  /** Two real frames per complex FFT (a in re, b in im), split by conjugate symmetry; fills bins 1..size/2. */
  pair(endA: number, endB: number, a: Float32Array, b: Float32Array): void {
    const { re, im, size, x, win } = this;
    for (let i = 0; i < size; i++) {
      const ja = endA - size + i;
      const jb = endB - size + i;
      re[i] = ja >= 0 && ja < x.length ? x[ja] * win[i] : 0;
      im[i] = jb >= 0 && jb < x.length ? x[jb] * win[i] : 0;
    }
    this.fft.forward(re, im);
    const g = 0.5 * this.gain;
    for (let k = 1; k <= this.bins; k++) {
      const n = size - k;
      const ar = re[k] + re[n];
      const ai = im[k] - im[n];
      const br = im[k] + im[n];
      const bi = re[k] - re[n];
      a[k] = Math.log1p(g * Math.sqrt(ar * ar + ai * ai));
      b[k] = Math.log1p(g * Math.sqrt(br * br + bi * bi));
    }
  }
}

/** Subtract the centred `width`-frame moving mean, then half-wave rectify (in place). */
function detrend(a: Float32Array, width: number): void {
  const sum = new Float64Array(a.length + 1);
  for (let i = 0; i < a.length; i++) sum[i + 1] = sum[i] + a[i];
  const r = width >> 1;
  for (let i = 0; i < a.length; i++) {
    const lo = Math.max(0, i - r);
    const hi = Math.min(a.length, i + r + 1);
    a[i] = Math.max(0, a[i] - (sum[hi] - sum[lo]) / (hi - lo));
  }
}
