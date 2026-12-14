import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PeakPyramid } from '../src/bandsaw/waveform/peaks.ts';

function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function randomData(n: number, seed = 1): Float32Array {
  const r = rng(seed);
  return Float32Array.from({ length: n }, () => r() * 2 - 1);
}

/** Brute force over samples with integer index in [s0, s1). Returns null when there are none. */
function brute(d: Float32Array, s0: number, s1: number): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (let k = Math.max(0, Math.ceil(s0)); k < Math.min(d.length, Math.ceil(s1)); k++) {
    lo = Math.min(lo, d[k]);
    hi = Math.max(hi, d[k]);
  }
  return lo === Infinity ? null : [lo, hi];
}

function run(p: PeakPyramid, start: number, spp: number, cols: number) {
  const mn = new Float32Array(cols);
  const mx = new Float32Array(cols);
  p.query(start, spp, cols, mn, mx);
  return { mn, mx };
}

describe('PeakPyramid', () => {
  const data = randomData(20000);
  const pyramid = new PeakPyramid(data);

  it('matches brute force exactly at every zoom, including fractional spp and offsets', () => {
    for (const spp of [1, 1.5, 7.3, 31.9, 32, 33, 64, 100.7, 513, 2000, 5000.5, 40000]) {
      for (const start of [0, 17, 1234.56, -100, 19000]) {
        const cols = 80;
        const { mn, mx } = run(pyramid, start, spp, cols);
        for (let i = 0; i < cols; i++) {
          const s0 = start + i * spp;
          const expected = brute(data, s0, start + (i + 1) * spp) ?? [0, 0];
          assert.deepEqual([mn[i], mx[i]], expected, `spp=${spp} start=${start} col=${i}`);
        }
      }
    }
  });

  it('never under-reports: every sample in a column lies within [min, max]', () => {
    for (const spp of [1, 3.3, 31, 32, 200, 1000.1]) {
      const { mn, mx } = run(pyramid, 5.5, spp, 60);
      for (let i = 0; i < 60; i++) {
        for (let k = Math.ceil(5.5 + i * spp); k < Math.ceil(5.5 + (i + 1) * spp) && k < data.length; k++) {
          assert.ok(data[k] >= mn[i]);
          assert.ok(data[k] <= mx[i]);
        }
      }
    }
  });

  it('returns the sample under the column below one sample per pixel', () => {
    const spp = 0.25;
    const { mn, mx } = run(pyramid, 100, spp, 40);
    for (let i = 0; i < 40; i++) {
      const s0 = 100 + i * spp;
      const k = Math.ceil(s0) < s0 + spp ? Math.ceil(s0) : Math.floor(s0);
      assert.equal(mn[i], data[k]);
      assert.equal(mx[i], data[k]);
    }
    // columns starting on a whole sample show that sample
    assert.equal(mn[0], data[100]);
    assert.equal(mn[4], data[101]);
  });

  it('gives 0 / 0 outside the audio and handles negative starts', () => {
    const a = run(pyramid, -500, 10, 20); // all before the start
    assert.equal([...a.mn, ...a.mx].every((v) => v === 0), true);
    const b = run(pyramid, data.length + 10, 10, 5);
    assert.equal([...b.mn, ...b.mx].every((v) => v === 0), true);
    const c = run(pyramid, -50, 10, 10); // straddles the start
    assert.equal(c.mn[4], 0);
    assert.equal(c.mx[4], 0);
    assert.equal(c.mn[5], Math.min(...data.subarray(0, 10)));
    const d = run(pyramid, -0.5, 0.25, 4); // fractional, below one sample per pixel
    assert.deepEqual([...d.mn], [0, 0, data[0], data[0]]);
  });

  it('handles empty and tiny inputs', () => {
    const empty = run(new PeakPyramid(new Float32Array(0)), 0, 4, 3);
    assert.deepEqual([...empty.mn, ...empty.mx], [0, 0, 0, 0, 0, 0]);
    const one = run(new PeakPyramid(Float32Array.of(0.5)), 0, 100, 2);
    assert.deepEqual([...one.mn], [0.5, 0]);
    assert.deepEqual([...one.mx], [0.5, 0]);
  });

  it('whole-track query matches global min/max for lengths around block boundaries', () => {
    for (const n of [31, 32, 33, 64, 65, 1000, 4097]) {
      const d = randomData(n, n);
      const { mn, mx } = run(new PeakPyramid(d), 0, n, 1);
      assert.equal(mn[0], Math.min(...d));
      assert.equal(mx[0], Math.max(...d));
    }
  });
});
