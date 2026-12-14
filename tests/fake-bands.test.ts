import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { bands } from '../src/bandsaw/separate/fake.ts';

const SR = 44100;
const N = 1 << 15;
/** A sine at the FFT bin nearest `hz`, so it has no window leakage. */
const sine = (hz: number) => {
  const f = (Math.round((hz * N) / SR) * SR) / N;
  return Float32Array.from({ length: N }, (_, i) => 0.5 * Math.sin((2 * Math.PI * f * i) / SR));
};
const energy = (x: Float32Array) => x.reduce((s, v) => s + v * v, 0) / x.length;

describe('fake separator bands', () => {
  it('sums back to the input', () => {
    const [a, b, c] = [sine(150), sine(1500), sine(95)];
    const x = Float32Array.from(a, (v, i) => v + b[i] + c[i]);
    const parts = bands(x, SR, 6);
    let worst = 0;
    for (let i = 0; i < x.length; i++) worst = Math.max(worst, Math.abs(parts.reduce((s, p) => s + p[i], 0) - x[i]));
    assert.ok(worst < 1e-4, `${worst}`);
  });

  it('puts a tone away from the crossovers in one band only', () => {
    for (const [hz, stem] of [[50, 0], [150, 1], [500, 2], [1500, 3], [4500, 4], [12000, 5]] as const) {
      const parts = bands(sine(hz), SR, 6);
      parts.forEach((p, k) => {
        if (k === stem) assert.ok(energy(p) > 0.99 * energy(sine(hz)), `${hz} Hz in stem ${k}`);
        else assert.ok(energy(p) < 1e-6 * energy(sine(hz)), `${hz} Hz leaks into stem ${k}: ${energy(p)}`);
      });
    }
  });
});
