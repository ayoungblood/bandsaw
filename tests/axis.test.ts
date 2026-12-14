import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { close } from './close.ts';
import { cMarks, hzToX, MAX_HZ, MIN_HZ, pool, poolPlan, xToHz } from '../src/bandsaw/spectrum/axis.ts';

describe('spectrum axis', () => {
  it('maps 30 Hz–5 kHz logarithmically onto the width and back', () => {
    close(hzToX(MIN_HZ, 800), 0, 9);
    close(hzToX(MAX_HZ, 800), 800, 9);
    close(hzToX(Math.sqrt(MIN_HZ * MAX_HZ), 800), 400, 9); // the geometric mean sits in the middle
    close(hzToX(880, 800) - hzToX(440, 800), 800 / Math.log2(MAX_HZ / MIN_HZ), 9); // equal width per octave
    close(xToHz(hzToX(440, 523), 523), 440, 9);
  });

  it('marks every C from C1 to C8, following the A4 reference', () => {
    const marks = cMarks();
    assert.deepEqual(marks.map((m) => m.label), ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8']);
    close(marks[3].hz, 261.6256, 3);
    close(cMarks(415)[3].hz, 261.6256 * (415 / 440), 3);
  });

  it('max-pools the bins inside each pixel', () => {
    const binHz = 5000 / 1000; // 1001 bins up to 5 kHz
    const input = new Float32Array(1001).fill(-100);
    input[880] = -3; // 4.4 kHz: dense bins per pixel at this width
    const plan = poolPlan(40, binHz, input.length);
    const out = new Float32Array(40);
    pool(plan, input, out);
    const p = Math.floor(hzToX(4400, 40));
    assert.equal(out[p], -3);
    assert.equal(out.filter((v) => v === -3).length, 1);
    assert.ok(plan.end[p] - plan.start[p] > 1, 'several bins in the pixel');
  });

  it('interpolates where pixels are narrower than bins', () => {
    const binHz = 10;
    const input = Float32Array.from({ length: 501 }, (_, k) => k); // value = bin index
    const plan = poolPlan(2000, binHz, input.length);
    const out = new Float32Array(2000);
    pool(plan, input, out);
    const p = 10; // ~31 Hz: far fewer bins than pixels
    assert.equal(plan.end[p], plan.start[p]);
    close(out[p], xToHz(p + 0.5, 2000) / binHz, 4); // linear in bins, so it reads back the center frequency
    for (let i = 1; i < out.length; i++) assert.ok(out[i] >= out[i - 1] - 1e-4, `monotonic at ${i}`);
    assert.ok(plan.maxBin <= 500);
  });
});
