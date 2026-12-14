/** Demucs whole-track normalization, segment plan and weighted overlap-add (`apply_model`, overlap 0.25, no shifts). */

export const SEGMENT = 343980;
export const STRIDE = Math.floor(0.75 * SEGMENT); // 257985

export interface Norm {
  mean: number;
  std: number;
}

/** Mean and (unbiased) std of the channel-mean signal, as demucs' `ref.mean()` / `ref.std()`; std is 1 for silence. */
export function normStats(left: Float32Array, right: Float32Array): Norm {
  const n = left.length;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += (left[i] + right[i]) / 2;
  const mean = sum / n;
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const d = (left[i] + right[i]) / 2 - mean;
    sq += d * d;
  }
  const std = Math.sqrt(sq / Math.max(1, n - 1));
  return { mean, std: std > 1e-8 ? std : 1 };
}

/** In place: `(x - mean) / std`. */
export function normalize(channel: Float32Array, { mean, std }: Norm): void {
  for (let i = 0; i < channel.length; i++) channel[i] = (channel[i] - mean) / std;
}

/** In place: `x * std + mean`. */
export function denormalize(channel: Float32Array, { mean, std }: Norm): void {
  for (let i = 0; i < channel.length; i++) channel[i] = channel[i] * std + mean;
}

/** Segment start offsets: `ceil(length / STRIDE)` of them (at least one). The last segment is zero-padded. */
export function planSegments(length: number): number[] {
  const count = Math.max(1, Math.ceil(length / STRIDE));
  return Array.from({ length: count }, (_, i) => i * STRIDE);
}

/** Triangular weight over a segment (peak 1), as demucs: `arange(1, n/2 + 1)` up then `arange(n - n/2, 0)` down. */
export function segmentWeight(length = SEGMENT): Float32Array {
  const half = Math.floor(length / 2);
  const w = new Float32Array(length);
  for (let i = 0; i < half; i++) w[i] = i + 1;
  for (let i = half; i < length; i++) w[i] = length - i;
  const max = Math.max(w[half - 1], w[half]);
  for (let i = 0; i < length; i++) w[i] /= max;
  return w;
}

/** Accumulates weighted segment outputs for `stems` stereo stems of `length` samples. */
export class OverlapAdd {
  /** `channels[stem * 2 + channel]`, valid after `finish()` as the normalized weighted average. */
  readonly channels: Float32Array[];
  private readonly sum: Float32Array;
  private readonly weight = segmentWeight();

  constructor(
    readonly stems: number,
    readonly length: number,
  ) {
    this.channels = Array.from({ length: stems * 2 }, () => new Float32Array(length));
    this.sum = new Float32Array(length);
  }

  /** `segment` holds `stems × 2 × SEGMENT` samples (stem-major, then channel); only the part inside the track is used. */
  add(offset: number, segment: Float32Array): void {
    const n = Math.min(SEGMENT, this.length - offset);
    const { weight, sum } = this;
    for (let i = 0; i < n; i++) sum[offset + i] += weight[i];
    for (let c = 0; c < this.channels.length; c++) {
      const dst = this.channels[c];
      const src = c * SEGMENT;
      for (let i = 0; i < n; i++) dst[offset + i] += weight[i] * segment[src + i];
    }
  }

  /** Divides by the summed weight (in place) and returns the channels. */
  finish(): Float32Array[] {
    for (const dst of this.channels) for (let i = 0; i < this.length; i++) dst[i] /= this.sum[i];
    return this.channels;
  }
}
