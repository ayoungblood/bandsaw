/** Synthetic audio for the tempo tests (44.1 kHz, deterministic). */
export const SR = 44100;

/** Linear congruential generator in [0, 1). */
export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
}

/** Adds a 4 ms-decay noise click at `time`, plus a decaying `lowHz` sine when given (an accent thump). */
export function click(out: Float32Array, time: number, amp: number, lowHz = 0, rand = rng(7), sr = SR): void {
  const i0 = Math.round(time * sr);
  for (let i = 0; i < 0.03 * sr && i0 + i < out.length; i++) {
    let v = amp * Math.exp(-i / (0.004 * sr)) * (rand() * 2 - 1);
    if (lowHz) v += amp * Math.exp(-i / (0.02 * sr)) * Math.sin((2 * Math.PI * lowHz * i) / sr);
    out[i0 + i] += v;
  }
}

/** Clicks at `times`; those with `accent(i)` are louder with a low thump. */
export function clicks(times: number[], seconds: number, accent = (_i: number) => false, sr = SR): Float32Array {
  const out = new Float32Array(Math.round(seconds * sr));
  const rand = rng(3);
  times.forEach((t, i) => click(out, t, accent(i) ? 0.8 : 0.4, accent(i) ? 80 : 0, rand, sr));
  return out;
}

/** Evenly spaced times from `offset` until `seconds` − 0.05. */
export function grid(bpm: number, offset: number, seconds: number): number[] {
  const times: number[] = [];
  for (let t = offset; t < seconds - 0.05; t = offset + (times.length * 60) / bpm) times.push(t);
  return times;
}

export function whiteNoise(seconds: number, amp: number): Float32Array {
  const rand = rng(11);
  return Float32Array.from({ length: Math.round(seconds * SR) }, () => amp * (rand() * 2 - 1));
}

/** Largest distance from each pulse to the nearest truth time, in seconds. */
export function maxError(pulses: ArrayLike<number>, truth: number[]): number {
  let max = 0;
  for (let i = 0; i < pulses.length; i++) {
    let best = Infinity;
    for (const t of truth) best = Math.min(best, Math.abs(pulses[i] - t));
    max = Math.max(max, best);
  }
  return max;
}
