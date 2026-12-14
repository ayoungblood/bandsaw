import { extractWindow } from '../dsp/buffer.ts';
import { FFT } from '../dsp/fft.ts';
import { pool, poolPlan, type PoolPlan } from './axis.ts';

/** Column spacing on the global time grid, seconds (column i is centered on i × HOP). */
export const HOP = 0.01;
/** Seconds shown each side of the position. */
export const SPAN = 1;
/** Bottom of the dB range (0 dB = a full-scale sine, as in PeakFinder); maps to byte 0. */
export const FLOOR_DB = -80;
const CAPACITY = 2000;
const REACH = Math.ceil(SPAN / HOP) + 1; // columns each side that can reach the view

/** 256 RGBA entries from the panel background through inferno (dark to bright) for column bytes. */
export const HEAT = (() => {
  const stops = [
    [14, 16, 20], [27, 12, 65], [74, 12, 107], [120, 28, 109], [165, 44, 96],
    [207, 68, 70], [237, 105, 37], [251, 155, 6], [247, 209, 61], [252, 255, 164],
  ];
  const lut = new Uint8ClampedArray(256 * 4);
  for (let i = 0; i < 256; i++) {
    const s = (i / 255) * (stops.length - 1);
    const k = Math.min(Math.floor(s), stops.length - 2);
    for (let c = 0; c < 3; c++) lut[i * 4 + c] = Math.round(stops[k][c] + (stops[k + 1][c] - stops[k][c]) * (s - k));
    lut[i * 4 + 3] = 255;
  }
  return lut;
})();

/** FFT size: ~93 ms (4096 at 44.1 kHz), the nearest power of two at other rates. */
export const columnSize = (sampleRate: number): number => 2 ** Math.round(Math.log2((4096 * sampleRate) / 44100));

/**
 * Local spectrogram columns on a global 10 ms grid: Hann FFTs pooled onto the log axis, one byte per row (row 0 = MAX_HZ),
 * cached (least recently used evicted) and computed within a time budget, nearest to the position first.
 */
export class Spectrogram {
  readonly lastColumn: number;
  private readonly mono: Float32Array;
  private readonly sampleRate: number;
  private readonly capacity: number;
  private readonly fft: FFT;
  private readonly hann: Float32Array;
  private readonly re: Float32Array;
  private readonly im: Float32Array;
  private readonly db: Float32Array;
  private readonly cache = new Map<number, { rows: Uint8Array; used: number }>();
  private plan: PoolPlan | null = null;
  private pooled = new Float32Array(0);
  private clock = 0;

  constructor(mono: Float32Array, sampleRate: number, capacity = CAPACITY) {
    this.mono = mono;
    this.sampleRate = sampleRate;
    this.capacity = capacity;
    const n = columnSize(sampleRate);
    this.fft = new FFT(n);
    this.hann = new Float32Array(n);
    for (let i = 0; i < n; i++) this.hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
    this.re = new Float32Array(n);
    this.im = new Float32Array(n);
    this.db = new Float32Array(n / 2 + 1);
    this.lastColumn = Math.max(0, Math.floor((mono.length - 1) / sampleRate / HOP));
  }

  get rows(): number {
    return this.pooled.length;
  }

  get size(): number {
    return this.cache.size;
  }

  /** Sets the column height in rows; a change clears the cache. */
  setRows(rows: number): void {
    if (rows === this.rows) return;
    this.cache.clear();
    this.pooled = new Float32Array(rows);
    this.plan = poolPlan(rows, this.sampleRate / this.fft.size, this.db.length);
  }

  /** Column `i` if computed (marks it used), else undefined. */
  column(i: number): Uint8Array | undefined {
    const entry = this.cache.get(i);
    if (entry) entry.used = ++this.clock;
    return entry?.rows;
  }

  /** Computes missing columns within ±SPAN of `t`, nearest first, until `budgetMs` has passed (at least one). Returns how many are still missing. */
  fill(t: number, budgetMs: number, now: () => number = () => performance.now()): number {
    if (!this.rows) return 0;
    const center = Math.round(t / HOP);
    const start = now();
    let computed = 0;
    let missing = 0;
    for (let d = 0; d <= REACH; d++) {
      for (let i = center - d; i <= center + d; i += 2 * d || 1) {
        if (i < 0 || i > this.lastColumn || this.cache.has(i)) continue;
        if (computed && now() - start >= budgetMs) missing++;
        else {
          this.compute(i);
          computed++;
        }
      }
    }
    return missing;
  }

  private compute(i: number): void {
    const { re, im, db, hann, pooled, plan } = this;
    const n = re.length;
    extractWindow(this.mono, i * HOP * this.sampleRate, re);
    for (let k = 0; k < n; k++) re[k] *= hann[k];
    im.fill(0);
    this.fft.forward(re, im);
    const norm = (4 / n) ** 2; // a Hann-windowed full-scale sine peaks at n/4
    for (let k = 0; k <= plan!.maxBin; k++) db[k] = 10 * Math.log10((re[k] * re[k] + im[k] * im[k]) * norm + 1e-20);
    pool(plan!, db, pooled);
    const rows = this.evict() ?? new Uint8Array(pooled.length);
    const last = pooled.length - 1;
    for (let r = 0; r <= last; r++) rows[r] = Math.max(0, Math.min(255, Math.round((1 - pooled[last - r] / FLOOR_DB) * 255)));
    this.cache.set(i, { rows, used: ++this.clock });
  }

  /** At capacity, removes the least recently used column and returns its rows for reuse. */
  private evict(): Uint8Array | undefined {
    if (this.cache.size < this.capacity) return undefined;
    let oldest = -1;
    let used = Infinity;
    this.cache.forEach((entry, i) => {
      if (entry.used >= used) return;
      used = entry.used;
      oldest = i;
    });
    const rows = this.cache.get(oldest)!.rows;
    this.cache.delete(oldest);
    return rows;
  }
}
