import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { close } from './close.ts';
import { denormalize, normalize, normStats, OverlapAdd, planSegments, segmentWeight, SEGMENT, STRIDE } from '../src/bandsaw/separate/chunks.ts';

function noise(n: number, seed = 1): Float32Array {
  let s = seed;
  return Float32Array.from({ length: n }, () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32) * 2 - 1);
}

describe('segment plan', () => {
  it('uses stride 0.75 × segment and ceil(length / stride) segments', () => {
    assert.equal(STRIDE, 257985);
    assert.deepEqual(planSegments(1), [0]);
    assert.deepEqual(planSegments(STRIDE), [0]);
    assert.deepEqual(planSegments(STRIDE + 1), [0, STRIDE]);
    assert.equal(planSegments(600 * 44100).length, Math.ceil((600 * 44100) / STRIDE));
    assert.deepEqual(planSegments(0), [0]);
  });

  it('weights are demucs triangular, peak 1', () => {
    const w = segmentWeight();
    assert.equal(w.length, SEGMENT);
    close(w[0], 1 / (SEGMENT / 2), 9);
    close(w[SEGMENT / 2 - 1], 1, 9);
    close(w[SEGMENT / 2], 1, 9);
    close(w[SEGMENT - 1], 1 / (SEGMENT / 2), 9);
    assert.deepEqual(segmentWeight(6), Float32Array.of(1 / 3, 2 / 3, 1, 1, 2 / 3, 1 / 3));
  });
});

describe('OverlapAdd', () => {
  for (const length of [1000, SEGMENT, SEGMENT + STRIDE - 5, 3 * STRIDE + 17]) {
    it(`reconstructs a signal cut into segments (${length} samples)`, () => {
      const stems = [noise(length, 2), noise(length, 3), noise(length, 4), noise(length, 5)]; // 2 stems × stereo
      const ola = new OverlapAdd(2, length);
      for (const offset of planSegments(length)) {
        const segment = new Float32Array(4 * SEGMENT); // zero-padded past the end
        stems.forEach((s, c) => segment.set(s.subarray(offset, offset + SEGMENT), c * SEGMENT));
        ola.add(offset, segment);
      }
      const out = ola.finish();
      let worst = 0;
      for (let c = 0; c < 4; c++) for (let i = 0; i < length; i++) worst = Math.max(worst, Math.abs(out[c][i] - stems[c][i]));
      assert.ok(worst < 1e-6, `max error ${worst}`);
    });
  }

  it('crossfades differing segments by weight', () => {
    const length = STRIDE + 1000;
    const ola = new OverlapAdd(1, length);
    ola.add(0, new Float32Array(2 * SEGMENT).fill(1));
    ola.add(STRIDE, new Float32Array(2 * SEGMENT).fill(3));
    const [l] = ola.finish();
    const w = segmentWeight();
    close(l[100], 1, 6); // only the first segment
    for (const j of [0, 10, 999]) {
      const expected = (w[STRIDE + j] * 1 + w[j] * 3) / (w[STRIDE + j] + w[j]);
      close(l[STRIDE + j], expected, 5);
    }
  });
});

describe('normalization', () => {
  it('round-trips and standardizes the channel mean', () => {
    const left = noise(5000, 7).map((v) => v * 0.2 + 0.3);
    const right = noise(5000, 8).map((v) => v * 0.1 + 0.3);
    const [l0, r0] = [left.slice(), right.slice()];
    const stats = normStats(left, right);
    normalize(left, stats);
    normalize(right, stats);
    const ref = left.map((v, i) => (v + right[i]) / 2);
    close(ref.reduce((a, b) => a + b, 0) / ref.length, 0, 5);
    close(Math.sqrt(ref.reduce((a, b) => a + b * b, 0) / (ref.length - 1)), 1, 5);
    denormalize(left, stats);
    denormalize(right, stats);
    for (let i = 0; i < left.length; i++) {
      close(left[i], l0[i], 5);
      close(right[i], r0[i], 5);
    }
  });

  it('keeps silence finite', () => {
    const z = new Float32Array(100);
    assert.deepEqual(normStats(z, z), { mean: 0, std: 1 });
  });
});
