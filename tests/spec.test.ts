import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SEGMENT } from '../src/bandsaw/separate/chunks.ts';
import { addInverse, BINS, FRAMES, HOP, N_FFT, PLANE, spectrogram } from '../src/bandsaw/separate/spec.ts';

/** Band-limited test signal (partials below 8 kHz, so the dropped Nyquist bin carries nothing). */
function tones(seed: number): Float32Array {
  const out = new Float32Array(2 * SEGMENT);
  for (let c = 0; c < 2; c++) {
    for (let p = 0; p < 6; p++) {
      const hz = 60 + ((seed * 7919 + p * 1237 + c * 311) % 7900);
      const amp = 0.2 / (p + 1);
      const phase = seed + p + c;
      for (let i = 0; i < SEGMENT; i++) out[c * SEGMENT + i] += amp * Math.sin((2 * Math.PI * hz * i) / 44100 + phase);
    }
  }
  return out;
}

/** torch 'reflect' padding by explicit mirroring. */
function reflectPad(x: Float32Array, left: number, right: number): Float32Array {
  const out = new Float32Array(left + x.length + right);
  out.set(x, left);
  for (let i = 1; i <= left; i++) out[left - i] = x[i];
  for (let i = 1; i <= right; i++) out[left + x.length - 1 + i] = x[x.length - 1 - i];
  return out;
}

describe('spectrogram', () => {
  const wave = tones(1);
  const spec = spectrogram(wave);

  it('has the model layout', () => {
    assert.equal(spec.length, 4 * BINS * FRAMES);
    assert.equal(FRAMES, 336);
    assert.equal(PLANE, 2048 * 336);
  });

  it('matches a direct DFT of torch.stft frames (reflect pad, periodic Hann, 1/sqrt(n))', () => {
    for (let c = 0; c < 2; c++) {
      const x = wave.subarray(c * SEGMENT, (c + 1) * SEGMENT);
      const padded = reflectPad(reflectPad(x, 1536, 1536 + FRAMES * HOP - SEGMENT), N_FFT / 2, N_FFT / 2); // _spec pad, then stft center pad
      for (const frame of [0, 1, 150, 335]) {
        const t = frame + 2; // torch frame index; the first two are dropped
        for (const k of [0, 1, 37, 1000, 2047]) {
          let re = 0;
          let im = 0;
          for (let i = 0; i < N_FFT; i++) {
            const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N_FFT);
            const a = (-2 * Math.PI * k * i) / N_FFT;
            re += w * padded[t * HOP + i] * Math.cos(a);
            im += w * padded[t * HOP + i] * Math.sin(a);
          }
          const at = k * FRAMES + frame;
          assert.ok(Math.abs(spec[2 * c * PLANE + at] - re / 64) < 1e-4, `re c${c} f${frame} k${k}`);
          assert.ok(Math.abs(spec[(2 * c + 1) * PLANE + at] - im / 64) < 1e-4, `im c${c} f${frame} k${k}`);
        }
      }
    }
  });

  it('round-trips through the iSTFT away from the segment edges', () => {
    const out = new Float32Array(2 * SEGMENT);
    addInverse(spec, 0, out);
    let worst = 0;
    for (let c = 0; c < 2; c++) for (let i = 3 * HOP; i < SEGMENT - 3 * HOP; i++) worst = Math.max(worst, Math.abs(out[c * SEGMENT + i] - wave[c * SEGMENT + i]));
    assert.ok(worst < 1e-5, `max error ${worst}`);
  });

  it('adds onto the output (time branch) and reads a stem at its offset', () => {
    const stems = new Float32Array(2 * 4 * PLANE);
    stems.set(spec, 4 * PLANE); // stem 1 carries the spectrogram, stem 0 is silent
    const out = new Float32Array(2 * SEGMENT).fill(0.25);
    addInverse(stems, 4 * PLANE, out);
    const zero = new Float32Array(2 * SEGMENT);
    addInverse(stems, 0, zero);
    assert.ok(zero.every((v) => v === 0));
    const i = SEGMENT / 2;
    assert.ok(Math.abs(out[i] - 0.25 - wave[i]) < 1e-5);
    assert.ok(Math.abs(out[SEGMENT + i] - 0.25 - wave[SEGMENT + i]) < 1e-5);
  });
});
