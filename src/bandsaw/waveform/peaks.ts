const BASE = 32; // samples per level-0 block; each higher level is 2× coarser

/** Multi-resolution min/max summary of a mono signal for fast waveform drawing at any zoom. */
export class PeakPyramid {
  private readonly data: Float32Array;
  private readonly mins: Float32Array[] = [];
  private readonly maxs: Float32Array[] = [];

  constructor(mono: Float32Array) {
    this.data = mono;
    let count = Math.ceil(mono.length / BASE);
    let min = new Float32Array(count);
    let max = new Float32Array(count);
    for (let b = 0; b < count; b++) {
      const end = Math.min(mono.length, (b + 1) * BASE);
      let lo = mono[b * BASE];
      let hi = lo;
      for (let i = b * BASE + 1; i < end; i++) {
        const v = mono[i];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      min[b] = lo;
      max[b] = hi;
    }
    this.mins.push(min);
    this.maxs.push(max);
    while (count > 1) {
      const next = Math.ceil(count / 2);
      const nMin = new Float32Array(next);
      const nMax = new Float32Array(next);
      for (let b = 0; b < next; b++) {
        const j = 2 * b + 1 < count ? 2 * b + 1 : 2 * b;
        nMin[b] = Math.min(min[2 * b], min[j]);
        nMax[b] = Math.max(max[2 * b], max[j]);
      }
      this.mins.push(nMin);
      this.maxs.push(nMax);
      min = nMin;
      max = nMax;
      count = next;
    }
  }

  /**
   * For each of `columns` pixel columns, column i spanning samples
   * [startSample + i * samplesPerPixel, startSample + (i + 1) * samplesPerPixel),
   * writes the min and max sample value. samplesPerPixel may be fractional or < 1.
   * Columns entirely outside the audio get 0 / 0.
   *
   * With samplesPerPixel >= 1 a column holds the samples with integer index in its span (exact).
   * Below 1 it holds the sample under the column (min = max).
   */
  query(startSample: number, samplesPerPixel: number, columns: number, outMin: Float32Array, outMax: Float32Array): void {
    const n = this.data.length;
    for (let i = 0; i < columns; i++) {
      const s0 = startSample + i * samplesPerPixel;
      const s1 = startSample + (i + 1) * samplesPerPixel;
      let first = Math.ceil(s0);
      let end = Math.ceil(s1);
      if (first >= end) {
        // no sample starts inside the column: use the one it lies within
        first = Math.floor(s0);
        end = first + 1;
      }
      if (first < 0) first = 0;
      if (end > n) end = n;
      if (first >= end) {
        outMin[i] = 0;
        outMax[i] = 0;
      } else {
        this.range(first, end, outMin, outMax, i);
      }
    }
  }

  /** Min/max over samples [first, end), non-empty. Exact: raw edges plus a bottom-up walk over blocks. */
  private range(first: number, end: number, outMin: Float32Array, outMax: Float32Array, i: number): void {
    const d = this.data;
    let lo = Infinity;
    let hi = -Infinity;
    const blockStart = Math.ceil(first / BASE) * BASE;
    const blockEnd = Math.floor(end / BASE) * BASE;
    if (blockStart >= blockEnd) {
      for (let k = first; k < end; k++) {
        const v = d[k];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    } else {
      for (let k = first; k < blockStart; k++) {
        const v = d[k];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      for (let k = blockEnd; k < end; k++) {
        const v = d[k];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      let l = blockStart / BASE;
      let r = blockEnd / BASE;
      for (let level = 0; l < r; level++) {
        const mn = this.mins[level];
        const mx = this.maxs[level];
        if (l & 1) {
          if (mn[l] < lo) lo = mn[l];
          if (mx[l] > hi) hi = mx[l];
          l++;
        }
        if (r & 1) {
          r--;
          if (mn[r] < lo) lo = mn[r];
          if (mx[r] > hi) hi = mx[r];
        }
        l >>= 1;
        r >>= 1;
      }
    }
    outMin[i] = lo;
    outMax[i] = hi;
  }
}
