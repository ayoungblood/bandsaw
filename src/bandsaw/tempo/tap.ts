import type { ManualTempo } from './types.ts';

const MAX_GAP_MS = 2000;
const MIN_TAPS = 4;
const MAX_TAPS = 8; // 7 intervals

/** Tap-tempo accumulator. Taps are timed in track time, so the BPM is right at any playback speed. */
export class TapTempo {
  readonly #times: number[] = [];
  #lastMs = 0;
  #count = 0;

  /** Taps in the current run. */
  get count(): number {
    return this.#count;
  }

  /** Records a tap; returns BPM from the median recent interval once the run has ≥ 4 taps, else null. */
  tap(trackTime: number, nowMs: number): number | null {
    const t = this.#times;
    // A long real-time gap, or track time not advancing (seek, loop wrap), starts a new run.
    if (this.#count > 0 && (nowMs - this.#lastMs > MAX_GAP_MS || trackTime <= t[t.length - 1])) this.reset();
    t.push(trackTime);
    if (t.length > MAX_TAPS) t.shift();
    this.#lastMs = nowMs;
    this.#count++;
    if (this.#count < MIN_TAPS) return null;
    const d = t.slice(1).map((x, i) => x - t[i]).sort((a, b) => a - b);
    const mid = d.length >> 1;
    return 60 / (d.length % 2 ? d[mid] : (d[mid - 1] + d[mid]) / 2);
  }

  reset(): void {
    this.#times.length = 0; // in place: `tap` holds a reference across its reset
    this.#count = 0;
  }
}

/** Shifts the offset (by at most half a beat) so the beat nearest `tapTime` lands exactly on it. */
export function alignToTap(m: ManualTempo, tapTime: number): ManualTempo {
  const period = 60 / m.bpm;
  return { ...m, offset: tapTime - Math.round((tapTime - m.offset) / period) * period };
}
