import { extractWindow } from '../dsp/buffer.ts';
import { nextPow2 } from '../dsp/fft.ts';
import { PitchDetector } from '../dsp/mpm.ts';
import { decimate, onsetEnvelope } from '../tempo/onset.ts';
import type { PitchTrack } from './types.ts';

/** Seconds between pitch-track frames. */
export const HOP = 0.01;

const FACTOR = 2; // decimation before MPM: ~22 kHz is plenty for fundamentals up to 5 kHz
const BLOCK = 200; // frames (2 s): audio is decimated, and onsets found and normalised, per block
const MARGIN = 0.5; // seconds of audio either side of a block, so its onset envelope matches the whole file's
// Onset normalisation: a peak of the onset envelope counts (≥ 1) when it reaches ONSET_RELATIVE of the local
// strong-onset level (the mean of the top ONSET_TOP fraction of peaks within ±ONSET_CONTEXT blocks, ~±10 s) and
// the absolute ONSET_FLOOR (log-flux units). Local, so a region's onsets don't wait for the whole file.
// Tuned on synthetic melodies: attacks reach 0.36–2 of that level, while sustained bass (E2 and below, whose
// harmonics the 46 ms flux frames don't resolve) ripples at f0 with peaks up to ~0.3 of it.
const ONSET_RELATIVE = 0.35;
const ONSET_TOP = 0.1;
const ONSET_FLOOR = 2;
const ONSET_CONTEXT = 5;

/** An empty track covering [0, duration]: frame i at i·HOP, nothing computed. */
export function createPitchTrack(duration: number): PitchTrack {
  const n = Math.max(1, Math.floor(duration / HOP) + 1);
  return {
    hop: HOP,
    hz: new Float32Array(n),
    clarity: new Float32Array(n),
    onset: new Float32Array(n),
    level: new Float32Array(n),
    computed: new Uint8Array(n),
  };
}

/**
 * Frame-wise MPM pitch, level and onset strength of mono audio, for the note bars. Pitch runs on a 2× decimated copy
 * with the readout's window (next power of two ≥ 80 ms), centred on each frame. The copy is decimated lazily per
 * block, so the first frames don't wait for the whole file; `mono` is released once all of it is decimated.
 */
export class PitchTracker {
  private mono: Float32Array | null;
  private readonly x: Float32Array;
  private readonly rate: number;
  private readonly peak: number;
  private readonly window: Float32Array;
  private readonly detector: PitchDetector;
  private readonly size: number; // samples of x per block
  private readonly decimated: Uint8Array; // per block of x
  private undecimated: number;
  private readonly raw: Float32Array; // un-normalised onset peaks per frame
  private readonly rawDone: Uint8Array; // per block
  private readonly scale: Float64Array; // per block, NaN until known

  constructor(mono: Float32Array, sampleRate: number) {
    this.mono = mono;
    this.x = new Float32Array(Math.ceil(mono.length / FACTOR));
    this.rate = sampleRate / FACTOR;
    let peak = 0;
    for (let i = 0; i < mono.length; i++) peak = Math.max(peak, Math.abs(mono[i]));
    this.peak = peak;
    this.window = new Float32Array(nextPow2(Math.ceil(0.08 * this.rate)));
    this.detector = new PitchDetector(this.window.length, this.rate);
    const frames = Math.floor(mono.length / sampleRate / HOP) + 1;
    const blocks = Math.ceil(frames / BLOCK);
    this.size = Math.round(BLOCK * HOP * this.rate);
    this.decimated = new Uint8Array(Math.ceil(this.x.length / this.size));
    this.undecimated = this.decimated.length;
    this.raw = new Float32Array(frames);
    this.rawDone = new Uint8Array(blocks);
    this.scale = new Float64Array(blocks).fill(NaN);
  }

  /** Fills frames [from, to) with hz, clarity, onset and level, and marks them computed. */
  computeFrames(track: PitchTrack, from: number, to: number): void {
    const { rate, window, detector } = this;
    from = Math.max(0, from);
    to = Math.min(to, track.hz.length, this.raw.length);
    if (to <= from) return;
    const half = window.length / 2;
    this.decimate(from * HOP * rate - half, (to - 1) * HOP * rate + half);
    for (let i = from; i < to; i++) {
      extractWindow(this.x, i * HOP * rate, window);
      const { hz, clarity } = detector.detect(window);
      track.hz[i] = hz;
      track.clarity[i] = clarity;
      let sum = 0;
      for (let j = 0; j < window.length; j++) sum += window[j] * window[j];
      track.level[i] = 10 * Math.log10(sum / window.length / (this.peak * this.peak)); // -Infinity in silence
    }
    for (let k = Math.floor(from / BLOCK); k * BLOCK < to; k++) {
      const s = this.blockScale(k);
      for (let i = Math.max(from, k * BLOCK), end = Math.min(to, (k + 1) * BLOCK); i < end; i++) track.onset[i] = this.raw[i] * s;
    }
    track.computed.fill(1, from, to);
  }

  /** Decimates up to `seconds` more of the audio not yet decimated (in order), releasing `mono` when all is. */
  decimateAhead(seconds: number): void {
    let left = Math.ceil((seconds * this.rate) / this.size);
    for (let b = 0; b < this.decimated.length && left > 0; b++) {
      if (this.decimated[b]) continue;
      this.decimate(b * this.size, b * this.size + 1);
      left--;
    }
  }

  /** Makes sure x[from, to) (sample indices, clamped) is decimated. */
  private decimate(from: number, to: number): void {
    const { size } = this;
    const last = Math.min(this.decimated.length - 1, Math.floor((to - 1) / size));
    for (let b = Math.max(0, Math.floor(from / size)); b <= last; b++) {
      if (this.decimated[b]) continue;
      decimate(this.mono!, FACTOR, this.x, b * size, Math.min(this.x.length, (b + 1) * size));
      this.decimated[b] = 1;
      if (--this.undecimated === 0) this.mono = null;
    }
  }

  /**
   * The factor that normalises block k's onset peaks: 1 / max(ONSET_RELATIVE × mean of the strongest ONSET_TOP of
   * the peaks within ±ONSET_CONTEXT blocks, ONSET_FLOOR).
   */
  private blockScale(k: number): number {
    if (this.scale[k] === this.scale[k]) return this.scale[k];
    const { raw, rawDone } = this;
    const peaks: number[] = [];
    for (let b = Math.max(0, k - ONSET_CONTEXT), last = Math.min(rawDone.length - 1, k + ONSET_CONTEXT); b <= last; b++) {
      if (!rawDone[b]) this.blockOnsets(b);
      for (let i = b * BLOCK, end = Math.min(raw.length, (b + 1) * BLOCK); i < end; i++) if (raw[i] > 0) peaks.push(raw[i]);
    }
    peaks.sort((a, b) => b - a);
    const top = Math.max(1, Math.round(ONSET_TOP * peaks.length));
    let sum = 0;
    for (let j = 0; j < top && j < peaks.length; j++) sum += peaks[j];
    return (this.scale[k] = 1 / Math.max((ONSET_RELATIVE * sum) / top, ONSET_FLOOR));
  }

  /**
   * Fills `raw` for block k's frames from the tempo onset envelope (full band) of the block plus MARGIN either
   * side: only envelope peaks are kept, each placed in its nearest frame; all other frames are 0.
   */
  private blockOnsets(k: number): void {
    const { x, rate, raw } = this;
    const a = Math.max(0, Math.floor((k * BLOCK * HOP - MARGIN) * rate));
    const e = Math.min(x.length, Math.ceil(((k + 1) * BLOCK * HOP + MARGIN) * rate));
    this.decimate(a, e);
    const { full, rate: envRate, offset } = onsetEnvelope(x.subarray(a, e), rate, this.peak);
    const i0 = k * BLOCK;
    const i1 = Math.min(raw.length, i0 + BLOCK);
    for (let j = 1; j < full.length - 1; j++) {
      const v = full[j];
      if (!(v > 0 && v > full[j - 1] && v >= full[j + 1])) continue;
      const i = Math.round((a / rate + offset + j / envRate) / HOP);
      if (i >= i0 && i < i1) raw[i] = Math.max(raw[i], v);
    }
    this.rawDone[k] = 1;
  }
}
