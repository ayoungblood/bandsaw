import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { close } from './close.ts';
import { FFT, nextPow2 } from '../src/bandsaw/dsp/fft.ts';

function random(n: number): Float32Array {
  const a = new Float32Array(n);
  for (let i = 0; i < n; i++) a[i] = Math.random() * 2 - 1;
  return a;
}

describe('FFT', () => {
  it('matches a naive DFT', () => {
    const n = 64;
    const xr = random(n);
    const xi = random(n);
    const re = xr.slice();
    const im = xi.slice();
    new FFT(n).forward(re, im);
    for (let k = 0; k < n; k++) {
      let sr = 0;
      let si = 0;
      for (let j = 0; j < n; j++) {
        const ang = (-2 * Math.PI * j * k) / n;
        sr += xr[j] * Math.cos(ang) - xi[j] * Math.sin(ang);
        si += xr[j] * Math.sin(ang) + xi[j] * Math.cos(ang);
      }
      close(re[k], sr, 4);
      close(im[k], si, 4);
    }
  });

  it('round-trips forward then inverse', () => {
    const n = 4096;
    const xr = random(n);
    const xi = random(n);
    const re = xr.slice();
    const im = xi.slice();
    const fft = new FFT(n);
    fft.forward(re, im);
    fft.inverse(re, im);
    for (let i = 0; i < n; i++) {
      close(re[i], xr[i], 4);
      close(im[i], xi[i], 4);
    }
  });

  it('rejects non-power-of-two sizes', () => {
    assert.throws(() => new FFT(100));
  });
});

describe('nextPow2', () => {
  it('rounds up to a power of two', () => {
    assert.equal(nextPow2(1), 1);
    assert.equal(nextPow2(3528), 4096);
    assert.equal(nextPow2(4096), 4096);
    assert.equal(nextPow2(4097), 8192);
  });
});
