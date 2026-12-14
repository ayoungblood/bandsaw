/**
 * Framework- and Web Audio-independent grain freeze engine (runs inside the grain worklet).
 * Loops Hann-windowed grains centered on a position, overlap-added at 50%.
 *
 * A grain is a source read position and a phase. Active, a new grain spawns every hop = L/2 samples
 * (periodic Hann sums to exactly 1 there). A position change spawns one immediately; the extra
 * overlap is absorbed by dividing by max(sum of windows, 1), so start/stop fades are untouched.
 * The read position advances `pitch` source samples per output sample (1 = unchanged, 2 = an octave up) and a grain
 * spans L × pitch source samples around the center, interpolated when not on whole samples.
 */
const MAX_VOICES = 64;

/** Catmull-Rom interpolation of `src` at a fractional sample, zero past either end. */
export function readAt(src: Float32Array, pos: number): number {
  const i = Math.floor(pos);
  const f = pos - i;
  const n = src.length;
  if (f === 0) return i >= 0 && i < n ? src[i] : 0;
  const inside = i >= 1 && i + 2 < n;
  const x0 = inside ? src[i - 1] : i - 1 >= 0 && i - 1 < n ? src[i - 1] : 0;
  const x1 = inside ? src[i] : i >= 0 && i < n ? src[i] : 0;
  const x2 = inside ? src[i + 1] : i + 1 >= 0 && i + 1 < n ? src[i + 1] : 0;
  const x3 = inside ? src[i + 2] : i + 2 >= 0 && i + 2 < n ? src[i + 2] : 0;
  const c2 = x0 - 2.5 * x1 + 2 * x2 - 0.5 * x3;
  const c3 = 0.5 * (x3 - x0) + 1.5 * (x1 - x2);
  return ((c3 * f + c2) * f + 0.5 * (x2 - x0)) * f + x1;
}

export class GrainCore {
  private src: Float32Array = new Float32Array(0);
  private center = 0;
  private length: number; // even, samples
  private active = false;
  private pitch = 1;
  private untilSpawn = 0; // samples until the next spawn; <= 0 spawns on the next sample
  private count = 0;
  private readonly pos = new Float64Array(MAX_VOICES); // next source sample to read
  private readonly phase = new Int32Array(MAX_VOICES);
  private readonly len = new Int32Array(MAX_VOICES);

  constructor(sampleRate: number) {
    this.length = evenLength(0.05 * sampleRate);
  }

  setSource(mono: Float32Array): void {
    this.src = mono;
  }

  /** Center of the grain, in samples. A change starts a new grain immediately. */
  setPosition(centerSample: number): void {
    const changed = Math.floor(centerSample) !== Math.floor(this.center);
    this.center = centerSample;
    if (changed) this.untilSpawn = 0;
  }

  setGrainLength(samples: number): void {
    this.length = evenLength(samples);
  }

  /** Source samples read per output sample; grains already sounding follow at once, from where they are. */
  setPitch(ratio: number): void {
    this.pitch = ratio;
  }

  /** false lets grains already sounding finish their window, so stopping never clicks. */
  setActive(active: boolean): void {
    if (active && !this.active) this.untilSpawn = 0;
    this.active = active;
  }

  /** Inactive and no grains still sounding. */
  get idle(): boolean {
    return !this.active && this.count === 0;
  }

  /** Fills out (any length) with mono output. */
  process(out: Float32Array): void {
    const { src, pos, phase, len } = this;
    for (let i = 0; i < out.length; i++) {
      if (this.active && this.untilSpawn-- <= 0) {
        this.spawn();
        this.untilSpawn = this.length / 2 - 1;
      }
      let acc = 0;
      let sumW = 0;
      for (let v = 0; v < this.count; v++) {
        const n = phase[v];
        const l = len[v];
        const w = 0.5 * (1 - Math.cos((2 * Math.PI * n) / l));
        acc += w * readAt(src, pos[v]);
        pos[v] += this.pitch;
        sumW += w;
        if (++phase[v] >= l) {
          // swap-remove the finished voice and revisit its slot
          const last = --this.count;
          pos[v] = pos[last];
          phase[v] = phase[last];
          len[v] = len[last];
          v--;
        }
      }
      out[i] = sumW > 1 ? acc / sumW : acc;
    }
  }

  private spawn(): void {
    let v = this.count;
    if (v === MAX_VOICES) {
      // pool full: replace the oldest grain, which is the closest to silent
      v = 0;
      for (let k = 1; k < MAX_VOICES; k++) if (this.phase[k] > this.phase[v]) v = k;
    } else this.count++;
    this.pos[v] = Math.floor(this.center) - (this.length / 2) * this.pitch;
    this.phase[v] = 0;
    this.len[v] = this.length;
  }
}

/** Grain length must be even so the half-length hop gives an exact overlap sum. */
function evenLength(samples: number): number {
  return Math.max(2, 2 * Math.round(samples / 2));
}
