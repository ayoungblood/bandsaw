import { extractWindow } from '../dsp/buffer.ts';
import { PeakFinder } from '../dsp/spectrum.ts';
import { decimate } from '../tempo/onset.ts';
import type { ChordFrames } from './types.ts';

const HARMONY_RATE = 11025; // target rate for the harmony signal: covers partials up to 5 kHz
const BASS_FACTOR = 4; // further decimation for the bass signal (~2.8 kHz)
const HARMONY_FFT = 2048; // 186 ms: 5.4 Hz bins, with peak interpolation enough above ~110 Hz; longer smears chord changes
const BASS_FFT = 1024; // 372 ms at the bass rate: 2.7 Hz bins for low notes
const HOP_SECONDS = 0.0464; // 512 samples at 11025 Hz
const TREBLE_HZ: [number, number] = [110, 5000];
const BASS_HZ: [number, number] = [40, 250];
const TREBLE_PEAKS = 40;
const TREBLE_DB = -40; // peaks weaker than this, relative to the strongest, are ignored
const BASS_DB = -6; // the bass note is the lowest peak this close to the strongest (skips harmonics of a weak root)
const COMPRESSION = 0.5; // peak weight = amplitude^COMPRESSION, so a few loud partials don't swamp the rest
const SILENT_RMS = 1e-4; // −80 dBFS: frames below this have no chroma
const SUB = 3; // fine chroma bins per semitone, for the tuning estimate

/**
 * Chroma of one signal: Hann-windowed spectral peaks (parabolic interpolation) folded onto `SUB` bins per semitone
 * (linear split between the two nearest bins), bin 0 = C at A4 = 440 Hz. Frame i is centred at sample `i * hop`.
 */
function fineChroma(x: Float32Array, rate: number, hop: number, frames: number, size: number, band: [number, number], bass: boolean): Float32Array {
  const finder = new PeakFinder(size, rate);
  const buf = new Float32Array(size);
  const fine = new Float32Array(frames * 12 * SUB);
  const bins = 12 * SUB;
  const options = { maxPeaks: bass ? 8 : TREBLE_PEAKS, minHz: band[0], maxHz: band[1], thresholdDb: bass ? BASS_DB : TREBLE_DB };
  for (let i = 0; i < frames; i++) {
    extractWindow(x, i * hop, buf);
    let peaks = finder.find(buf, options);
    if (bass && peaks.length > 1) peaks = [peaks.reduce((a, b) => (b.hz < a.hz ? b : a))];
    for (const { hz, db } of peaks) {
      const p = (((SUB * (69 + 12 * Math.log2(hz / 440))) % bins) + bins) % bins;
      const j = Math.floor(p);
      const w = 10 ** ((db * COMPRESSION) / 20);
      fine[i * bins + j] += w * (1 - (p - j));
      fine[i * bins + ((j + 1) % bins)] += w * (p - j);
    }
  }
  return fine;
}

/** Offset of equal temperament from A4 = 440 Hz in cents, [−50, 50): the circular mean of the fine bins' semitone phase. */
function estimateTuning(fine: Float32Array): number {
  let s = 0;
  let c = 0;
  for (let k = 0; k < fine.length; k++) {
    const phase = (2 * Math.PI * (k % (12 * SUB))) / SUB;
    s += fine[k] * Math.sin(phase);
    c += fine[k] * Math.cos(phase);
  }
  return s === 0 && c === 0 ? 0 : (Math.atan2(s, c) / (2 * Math.PI)) * 100;
}

/** Folds fine bins to 12 pitch classes after removing `tuning` cents, normalising each frame to sum 1. */
function fold(fine: Float32Array, frames: number, tuning: number): Float32Array {
  const bins = 12 * SUB;
  const out = new Float32Array(frames * 12);
  const pc = Array.from({ length: bins }, (_, j) => (((Math.round(j / SUB - tuning / 100) % 12) + 12) % 12));
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let j = 0; j < bins; j++) {
      out[i * 12 + pc[j]] += fine[i * bins + j];
      sum += fine[i * bins + j];
    }
    if (sum > 0) for (let k = 0; k < 12; k++) out[i * 12 + k] /= sum;
  }
  return out;
}

/**
 * Per-frame treble chroma (from `harmony`) and bass chroma (from `bass`, whose lowest strong peak in 40–250 Hz is the
 * bass note; pass the mix again to read a bass line out of it). Both are mono at `sampleRate`. Pitch classes are
 * corrected by a whole-file tuning estimate, so recordings off A4 = 440 Hz still bin correctly.
 */
export function analyzeFrames(harmony: Float32Array, bass: Float32Array, sampleRate: number): ChordFrames {
  const factor = Math.max(1, Math.round(sampleRate / HARMONY_RATE));
  const rate = sampleRate / factor;
  const hop = Math.round(HOP_SECONDS * rate);
  const duration = harmony.length / sampleRate;
  const frames = Math.max(1, Math.floor(duration / (hop / rate)) + 1);

  const xh = decimate(harmony, factor);
  const xb = decimate(bass === harmony ? xh : decimate(bass, factor), BASS_FACTOR);
  const treble = fineChroma(xh, rate, hop, frames, HARMONY_FFT, TREBLE_HZ, false);
  const low = fineChroma(xb, rate / BASS_FACTOR, hop / BASS_FACTOR, frames, BASS_FFT, BASS_HZ, true);
  const tuning = estimateTuning(treble);

  const level = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    const from = Math.max(0, i * hop - hop);
    const to = Math.min(xh.length, i * hop + hop);
    for (let k = from; k < to; k++) sum += xh[k] * xh[k];
    level[i] = to > from ? Math.sqrt(sum / (to - from)) : 0;
  }
  const out: ChordFrames = { hop: hop / rate, duration, tuning, treble: fold(treble, frames, tuning), bass: fold(low, frames, tuning), level };
  for (let i = 0; i < frames; i++) if (level[i] < SILENT_RMS) out.treble.fill(0, i * 12, i * 12 + 12);
  return out;
}
