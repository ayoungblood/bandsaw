import { GrainCore, readAt } from './grain-core.ts';

const XFADE_SECONDS = 0.008; // cycle changes, grain <-> cycle, start and stop
export const SEAM_SECONDS = 0.005; // longest seam crossfade (also at most half a period)
const MAX_VOICES = 8;

/**
 * Framework- and Web Audio-independent scrub engine (runs inside the grain worklet): a GrainCore at the cursor, plus
 * Cycle mode, which loops exactly one wave period [start, start + period) in fractional samples (cubic interpolation,
 * phase wrapping at `period`), so its pitch is exactly sampleRate / period. Transpose (`setPitch`) scales both: the
 * grain and the cycle's phase advance by the pitch ratio per sample, so the cycle sounds at sampleRate × ratio / period.
 *
 * Seam: over the last min(period / 2, SEAM) samples of each pass the loop crossfades into the audio just before its
 * start, so wrapping back to `start` is continuous even when the sound decays. A new cycle is a new voice at the same
 * fractional phase as the newest one (the main thread anchors cycles at the fundamental's rising zero crossing, so they
 * line up) and the voices are mixed by their normalized, linearly ramped gains. The grain keeps running at the cursor,
 * so falling back (a null cycle) is a crossfade too: out = (1 − mix) · grain + mix · level · cycles, where `level` is
 * the cycle's start/stop envelope. With no cycle ever set, the output is exactly the GrainCore's.
 */
export class ScrubCore {
  private readonly grain: GrainCore;
  private src: Float32Array = new Float32Array(0);
  private readonly step: number; // gain change per sample of a crossfade
  private readonly maxSeam: number;
  private active = false;
  private level = 0;
  private mix = 0; // 0 grain, 1 cycle
  private mixTarget = 0;
  private pitch = 1;
  private count = 0;
  private newest = 0;
  private fresh = false; // the newest voice hasn't rendered yet, so another change in the same block replaces it
  private readonly start = new Float64Array(MAX_VOICES);
  private readonly period = new Float64Array(MAX_VOICES);
  private readonly phase = new Float64Array(MAX_VOICES);
  private readonly gain = new Float64Array(MAX_VOICES);
  private readonly fading = new Uint8Array(MAX_VOICES);

  constructor(sampleRate: number) {
    this.grain = new GrainCore(sampleRate);
    this.step = 1 / (XFADE_SECONDS * sampleRate);
    this.maxSeam = SEAM_SECONDS * sampleRate;
  }

  setSource(mono: Float32Array): void {
    this.src = mono;
    this.grain.setSource(mono);
  }

  setPosition(centerSample: number): void {
    this.grain.setPosition(centerSample);
  }

  setGrainLength(samples: number): void {
    this.grain.setGrainLength(samples);
  }

  /** Playback ratio of the transposition (2 ** (cents / 1200)). */
  setPitch(ratio: number): void {
    this.pitch = ratio;
    this.grain.setPitch(ratio);
  }

  setActive(active: boolean): void {
    this.active = active;
    this.grain.setActive(active);
  }

  /** The cycle to loop (samples), or null for the grain. Nearly identical cycles (< 0.5 sample, 0.2¢) are ignored. */
  setCycle(cycle: { start: number; period: number } | null): void {
    if (cycle && !(cycle.period >= 1)) cycle = null;
    this.mixTarget = cycle ? 1 : 0;
    if (this.level === 0 && this.grain.idle) this.mix = this.mixTarget; // silent: nothing to crossfade
    if (!cycle) return;
    const { start, period } = cycle;
    const n = this.newest;
    if (this.level === 0 || this.mix === 0) this.count = 0; // the old cycles are inaudible
    else if (this.count && Math.abs(start - this.start[n]) < 0.5 && Math.abs(period / this.period[n] - 1) < 1e-4) return;
    let v = 0;
    if (!this.count) {
      this.count = 1;
      this.gain[v] = 1;
      this.phase[v] = 0;
    } else {
      v = this.fresh ? n : this.alloc(); // a change within one block replaces the voice that hasn't sounded yet
      if (v !== n) {
        for (let k = 0; k < this.count; k++) this.fading[k] = 1;
        this.gain[v] = 0;
      }
      this.phase[v] = (this.phase[n] / this.period[n]) * period;
    }
    this.start[v] = start;
    this.period[v] = period;
    this.fading[v] = 0;
    this.newest = v;
    this.fresh = true;
  }

  /** Inactive and nothing still sounding. */
  get idle(): boolean {
    return this.grain.idle && this.level === 0;
  }

  /** Fills out (any length) with mono output. */
  process(out: Float32Array): void {
    this.grain.process(out);
    this.fresh = false;
    const { step } = this;
    for (let i = 0; i < out.length; i++) {
      this.level = this.active ? Math.min(1, this.level + step) : Math.max(0, this.level - step);
      this.mix = this.mixTarget ? Math.min(1, this.mix + step) : Math.max(0, this.mix - step);
      if (this.mix === 0 || this.level === 0) {
        this.count = 0; // inaudible: drop the cycles (the next one starts afresh)
        out[i] *= 1 - this.mix;
        continue;
      }
      out[i] = (1 - this.mix) * out[i] + this.mix * this.level * this.cycleSample();
    }
  }

  /** The normalized mix of the cycle voices; advances them one sample. */
  private cycleSample(): number {
    const { start, period, phase, gain, fading, step } = this;
    let acc = 0;
    let sum = 0;
    for (let v = 0; v < this.count; v++) {
      const g = fading[v] ? gain[v] - step : Math.min(1, gain[v] + step);
      if (g <= 0) {
        this.remove(v--);
        continue;
      }
      gain[v] = g;
      const p = phase[v];
      const P = period[v];
      let y = readAt(this.src, start[v] + p);
      const seam = Math.min(P / 2, this.maxSeam);
      const u = p - (P - seam);
      if (u > 0) y += (0.5 - 0.5 * Math.cos((Math.PI * u) / seam)) * (readAt(this.src, start[v] + p - P) - y);
      acc += g * y;
      sum += g;
      const next = p + this.pitch;
      phase[v] = next >= P ? next % P : next;
    }
    return sum > 0 ? acc / sum : 0;
  }

  /** A free voice slot; a full pool reuses the quietest fading voice. */
  private alloc(): number {
    if (this.count < MAX_VOICES) return this.count++;
    let v = -1;
    for (let k = 0; k < MAX_VOICES; k++) if (k !== this.newest && (v < 0 || this.gain[k] < this.gain[v])) v = k;
    return v;
  }

  private remove(v: number): void {
    const last = --this.count;
    this.start[v] = this.start[last];
    this.period[v] = this.period[last];
    this.phase[v] = this.phase[last];
    this.gain[v] = this.gain[last];
    this.fading[v] = this.fading[last];
    if (this.newest === last) this.newest = v;
  }
}
