import { FFT, nextPow2 } from '../dsp/fft.ts';
import { onsetEnvelope } from './onset.ts';
import type { AutoResult } from './types.ts';

const MIN_BPM = 40;
const MAX_BPM = 240;
const PRIOR_BPM = 110;
const PRIOR_OCTAVES = 1; // log-normal prior width (standard deviation in octaves)
const TIGHTNESS = 400; // DP penalty per squared log interval ratio, in onset std devs (librosa: 100; 400 resists noise)
const DOUBLE_RATIO = 0.85; // off-beats this strong relative to beats: the pulse is twice as fast
const REFINE_SECONDS = 0.02;
const BLOCK_SECONDS = 12;

/** Confidence below this gets a warning in the UI (see the confidence comment in detectTempo). */
export const LOW_CONFIDENCE = 0.5;

/**
 * Pulse tracking: tempo from the onset autocorrelation (a twice-as-fast pulse wins when off-beats are as strong
 * as beats), Ellis-2007 DP beats that follow drift, refined onto onset peaks. Silence gives no pulses.
 */
export function detectTempo(mono: Float32Array, sampleRate: number): AutoResult {
  const onsets = onsetEnvelope(mono, sampleRate);
  const { low, rate, offset } = onsets;
  const env = normalize(onsets.full);
  if (!env) return empty();
  let period = estimatePeriod(env, rate);
  let score = smooth(env, period / 32);
  let frames = trackBeats(score, period);
  const canDouble = (120 * rate) / period <= MAX_BPM;
  if (canDouble && strength(score, frames, 0.5) >= DOUBLE_RATIO * strength(score, frames, 0)) {
    period /= 2;
    score = smooth(env, period / 32);
    frames = trackBeats(score, period);
  }
  frames = trim(score, frames);
  if (frames.length < 2) return empty();

  // Move each pulse onto the strongest fine-flux onset within ±20 ms unless that onset is negligible (none
  // there), and read its accent from the envelopes.
  const n = frames.length;
  const fine = frames.map((b) => onsets.refine(offset + b / rate, REFINE_SECONDS));
  const floor = 0.1 * median(fine.map((f) => f.strength));
  const pulses = new Float64Array(n);
  const lowAt = new Float32Array(n);
  const fullAt = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    pulses[i] = fine[i].strength > floor ? fine[i].time : offset + frames[i] / rate;
    const m = Math.round((pulses[i] - offset) * rate);
    fullAt[i] = env[argmax(env, m - 2, m + 2)];
    lowAt[i] = low[argmax(low, m - 2, m + 2)];
  }
  const accent = new Float32Array(n);
  const fullMean = mean(fullAt);
  const lowMean = mean(lowAt);
  for (let i = 0; i < n; i++) accent[i] = (fullMean ? fullAt[i] / fullMean : 0) + (lowMean ? lowAt[i] / lowMean : 0);

  // Confidence: geometric mean of the autocorrelation peak-to-median height (per block, so drift doesn't
  // smear it; 0.5 counts as certain) and the on-beat contrast against grids shifted by ¼, ½ and ¾ beat.
  // Fixtures: clicks, drums, ramps 0.87–1; clicks in moderate noise 0.6; heavy noise, white noise, pads 0.18–0.26.
  const on = strength(score, frames, 0);
  const off = (strength(score, frames, 0.25) + strength(score, frames, 0.5) + strength(score, frames, 0.75)) / 3;
  const contrast = on > 0 ? Math.max(0, 1 - off / on) : 0;
  const peakiness = blockPeakiness(env, period, rate);
  const confidence = Math.sqrt(Math.min(1, peakiness / 0.5) * contrast);
  const bpm = (60 * (n - 1)) / (pulses[n - 1] - pulses[0]);
  return { pulses, accent, bpm, confidence, lowConfidence: confidence < LOW_CONFIDENCE };
}

function empty(): AutoResult {
  return { pulses: new Float64Array(0), accent: new Float32Array(0), bpm: 0, confidence: 0, lowConfidence: true };
}

/** Divide by the standard deviation; null for a flat (silent) envelope. */
function normalize(a: Float32Array): Float32Array | null {
  const m = mean(a);
  let v = 0;
  for (let i = 0; i < a.length; i++) v += (a[i] - m) ** 2;
  const sd = Math.sqrt(v / Math.max(1, a.length - 1));
  if (!(sd > 1e-9)) return null;
  return a.map((x) => x / sd);
}

function lagRange(rate: number, length: number): [number, number] {
  return [Math.floor((60 * rate) / MAX_BPM), Math.min(length - 1, Math.ceil((60 * rate) / MIN_BPM))];
}

/** Best pulse period in frames: autocorrelation weighted by a log-normal tempo prior. */
function estimatePeriod(env: Float32Array, rate: number): number {
  const [lo, hi] = lagRange(rate, env.length);
  const ac = autocorrelation(env, hi + 1);
  const center = (60 * rate) / PRIOR_BPM;
  let best = lo;
  let bestScore = -Infinity;
  for (let t = lo; t <= hi; t++) {
    const s = ac[t] * Math.exp(-0.5 * (Math.log2(t / center) / PRIOR_OCTAVES) ** 2);
    if (s > bestScore) {
      bestScore = s;
      best = t;
    }
  }
  let lag = best;
  if (best > lo && best < hi) {
    const d = ac[best - 1] - 2 * ac[best] + ac[best + 1];
    if (d < 0) lag += (0.5 * (ac[best - 1] - ac[best + 1])) / d;
  }
  return Math.max(lag, 1);
}

/** Mean over ~12 s blocks of the autocorrelation maximum within ±10% of `period`, minus the block median. */
function blockPeakiness(env: Float32Array, period: number, rate: number): number {
  const size = Math.min(env.length, Math.round(BLOCK_SECONDS * rate));
  const [lo, hi] = lagRange(rate, size);
  if (hi <= lo) return 0;
  let sum = 0;
  let count = 0;
  for (let s = 0; s + size <= env.length; s += size >> 1) {
    const ac = autocorrelation(env.subarray(s, s + size), hi + 1);
    if (!ac[0]) continue; // silent block
    const peak = ac[argmax(ac, Math.floor(period * 0.9), Math.ceil(period * 1.1))];
    sum += Math.max(0, peak - median(Array.from(ac.subarray(lo, hi + 1))));
    count++;
  }
  return count ? sum / count : 0;
}

/** Normalized autocorrelation (ac[0] = 1) of the mean-removed signal for lags < `lags`, via FFT. */
function autocorrelation(a: Float32Array, lags: number): Float32Array {
  const size = nextPow2(a.length + lags);
  const re = new Float32Array(size);
  const im = new Float32Array(size);
  const m = mean(a);
  for (let i = 0; i < a.length; i++) re[i] = a[i] - m;
  const fft = new FFT(size);
  fft.forward(re, im);
  for (let k = 0; k < size; k++) {
    re[k] = re[k] * re[k] + im[k] * im[k];
    im[k] = 0;
  }
  fft.inverse(re, im);
  const out = new Float32Array(lags);
  for (let t = 0; t < lags; t++) out[t] = re[0] > 0 ? re[t] / re[0] : 0;
  return out;
}

/** Gaussian smoothing (librosa's local score). */
function smooth(a: Float32Array, sigma: number): Float32Array {
  const r = Math.ceil(3 * sigma);
  const w = new Float32Array(2 * r + 1);
  for (let k = -r; k <= r; k++) w[k + r] = Math.exp(-0.5 * (k / sigma) ** 2);
  const out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) {
    let s = 0;
    for (let k = Math.max(-r, -i); k <= r && i + k < a.length; k++) s += w[k + r] * a[i + k];
    out[i] = s;
  }
  return out;
}

/**
 * Ellis (2007) dynamic programming: score(t) = onset(t) + max over predecessors p in [t − 2P, t − P/2] of
 * score(p) − TIGHTNESS·log((t − p)/P)², so the tracker follows drift at a cost. Backtracks from the best
 * frame in the last period.
 */
function trackBeats(onset: Float32Array, period: number): number[] {
  const n = onset.length;
  const cum = new Float64Array(n);
  const back = new Int32Array(n).fill(-1);
  const dMin = Math.max(1, Math.round(period / 2));
  const dMax = Math.round(2 * period);
  const penalty = new Float64Array(dMax + 1);
  for (let d = dMin; d <= dMax; d++) penalty[d] = -TIGHTNESS * Math.log(d / period) ** 2;
  for (let t = 0; t < n; t++) {
    let best = 0;
    for (let d = dMin; d <= dMax && d <= t; d++) {
      const v = cum[t - d] + penalty[d];
      if (v > best) {
        best = v;
        back[t] = t - d;
      }
    }
    cum[t] = onset[t] + best;
  }
  let t = argmax(cum, n - Math.round(period), n - 1);
  const beats: number[] = [];
  for (; t >= 0; t = back[t]) beats.push(t);
  return beats.reverse();
}

/** Drop weak leading and trailing beats (librosa's rule: Hann-smoothed strength under half its RMS). */
function trim(onset: Float32Array, beats: number[]): number[] {
  const s = beats.map((b) => onset[b]);
  const sm = s.map((v, i) => v + 0.5 * ((s[i - 1] ?? 0) + (s[i + 1] ?? 0)));
  const threshold = 0.5 * Math.sqrt(mean(sm.map((v) => v * v)));
  let a = 0;
  let b = beats.length;
  while (a < b && sm[a] < threshold) a++;
  while (b > a && sm[b - 1] < threshold) b--;
  return beats.slice(a, b);
}

/** Mean onset maximum (±2 frames) at `shift` of the way from each beat to the next. */
function strength(onset: Float32Array, beats: number[], shift: number): number {
  let sum = 0;
  for (let i = 0; i + 1 < beats.length; i++) {
    const t = Math.round(beats[i] + shift * (beats[i + 1] - beats[i]));
    sum += onset[argmax(onset, t - 2, t + 2)];
  }
  return beats.length > 1 ? sum / (beats.length - 1) : 0;
}

function argmax(a: ArrayLike<number>, from: number, to: number): number {
  let best = Math.max(0, from);
  for (let i = best + 1; i <= Math.min(to, a.length - 1); i++) if (a[i] > a[best]) best = i;
  return best;
}

function median(a: number[]): number {
  return a.length ? a.slice().sort((x, y) => x - y)[a.length >> 1] : 0;
}

function mean(a: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i];
  return a.length ? s / a.length : 0;
}
