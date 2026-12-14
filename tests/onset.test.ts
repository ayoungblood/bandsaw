import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { close } from './close.ts';
import { SR, clicks, grid } from './tempo-fixtures.ts';
import { decimate, onsetEnvelope } from '../src/bandsaw/tempo/onset.ts';

function sine(hz: number, n = SR): Float32Array {
  return Float32Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * hz * i) / SR));
}

function rms(a: Float32Array, from = 200, to = a.length - 200): number {
  let s = 0;
  for (let i = from; i < to; i++) s += a[i] * a[i];
  return Math.sqrt(s / (to - from));
}

describe('decimate', () => {
  it('keeps the passband and its timing', () => {
    const x = sine(1000);
    const y = decimate(x, 4);
    assert.equal(y.length, SR / 4);
    close(rms(y), Math.SQRT1_2, 2);
    for (let j = 1000; j < 1010; j++) close(y[j], x[j * 4], 2);
  });

  it('removes content above the new Nyquist frequency', () => {
    for (const hz of [6200, 8000, 15000]) assert.ok(rms(decimate(sine(hz), 4)) < 0.005, `${hz} Hz`);
  });

  it('copies when the factor is 1', () => {
    const x = sine(100, 100);
    assert.deepEqual(decimate(x, 1), x);
  });
});

describe('onsetEnvelope', () => {
  it('runs at ~5.8 ms per frame on ~11 kHz audio', () => {
    for (const sr of [44100, 48000, 22050]) {
      const { rate, full } = onsetEnvelope(new Float32Array(sr), sr);
      assert.ok(Math.abs(1 / rate - 0.0058) < 0.0002, `${sr}: ${rate}`);
      assert.ok(Math.abs(full.length / rate - 1) < 0.02);
    }
  });

  it('peaks at each click', () => {
    const times = grid(120, 0.31, 5);
    const { full, rate, offset } = onsetEnvelope(clicks(times, 5), SR);
    for (const t of times) {
      const i = Math.round((t - offset) * rate);
      let peak = i - 4;
      for (let j = i - 4; j <= i + 4; j++) if (full[j] > full[peak]) peak = j;
      assert.ok(Math.abs(offset + peak / rate - t) <= 1 / rate, `${t}`);
      assert.ok(full[peak] > 10 * full[i + 20]); // nothing between clicks
    }
  });

  it('keeps a low band that favours the accent thump', () => {
    const times = [0.5, 1, 1.5, 2, 2.5, 3];
    const { full, low, rate, offset } = onsetEnvelope(clicks(times, 3.5, (i) => i % 2 === 0), SR);
    const max = (a: Float32Array, t: number) => {
      const i = Math.round((t - offset) * rate);
      return Math.max(...a.subarray(i - 3, i + 4));
    };
    for (let i = 0; i < times.length; i += 2) {
      const lowRatio = max(low, times[i]) / max(low, times[i + 1]);
      assert.ok(lowRatio > 1.5 && lowRatio > max(full, times[i]) / max(full, times[i + 1]), `${lowRatio}`);
    }
  });

  it('is all zero for silence', () => {
    const { full, low } = onsetEnvelope(new Float32Array(SR), SR);
    assert.ok(full.every((v) => v === 0) && low.every((v) => v === 0));
  });
});
