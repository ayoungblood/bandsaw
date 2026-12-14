import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SR, clicks, grid, maxError, whiteNoise } from './tempo-fixtures.ts';
import { detectTempo } from '../src/bandsaw/tempo/track.ts';

/** Beat times for a tempo ramping linearly from b0 to b1 BPM over `seconds`, starting at `offset`. */
function ramp(b0: number, b1: number, seconds: number, offset: number): number[] {
  const a = (b1 - b0) / seconds; // phase(t) = (b0·t + a·t²/2) / 60 beats
  const times: number[] = [];
  for (let k = 0; ; k++) {
    const t = offset + (-b0 + Math.sqrt(b0 * b0 + 120 * a * k)) / a;
    if (t > seconds - 0.05) return times;
    times.push(t);
  }
}

/** Decaying low sines (with a 2nd harmonic) on a quarter/eighth riff; returns audio and the eighth grid. */
function bassLine(bpm: number, seconds: number): { mono: Float32Array; eighths: number[] } {
  const mono = new Float32Array(seconds * SR);
  const notes = [41.2, 41.2, 55, 61.7, 73.4, 55, 49, 41.2];
  const riff = [0, 2, 3, 4, 6, 7]; // eighth positions in a 4/4 bar
  const eighths = grid(bpm * 2, 0.2, seconds);
  let n = 0;
  eighths.forEach((t, k) => {
    if (!riff.includes(k % 8)) return;
    const f = notes[n++ % notes.length];
    const i0 = Math.round(t * SR);
    for (let i = 0; i < 1.5 * SR && i0 + i < mono.length; i++) {
      const p = (2 * Math.PI * f * i) / SR;
      mono[i0 + i] = 0.5 * Math.exp(-i / (0.25 * SR)) * (Math.sin(p) + 0.3 * Math.sin(2 * p));
    }
  });
  return { mono, eighths };
}

describe('detectTempo', () => {
  for (const [bpm, offset] of [[60, 0.37], [120, 0.123], [180, 0.051]]) {
    it(`tracks a ${bpm} BPM click track`, () => {
      const truth = grid(bpm, offset, 30);
      const r = detectTempo(clicks(truth, 30), SR);
      assert.ok(Math.abs(r.bpm - bpm) < 1, `${r.bpm}`);
      assert.ok(r.pulses.length >= truth.length - 1, `${r.pulses.length}/${truth.length}`);
      assert.ok(maxError(r.pulses, truth) < 0.005, `${maxError(r.pulses, truth)}`);
      assert.equal(r.accent.length, r.pulses.length);
      assert.ok(!r.lowConfidence && r.confidence > 0.8, `${r.confidence}`);
    });
  }

  it('handles other sample rates', () => {
    const truth = grid(97, 0.2, 20);
    const r = detectTempo(clicks(truth, 20, undefined, 48000), 48000);
    assert.ok(Math.abs(r.bpm - 97) < 1, `${r.bpm}`);
    assert.ok(maxError(r.pulses, truth) < 0.005, `${maxError(r.pulses, truth)}`);
  });

  it('follows a 100→112 BPM ramp', () => {
    const truth = ramp(100, 112, 60, 0.3);
    const r = detectTempo(clicks(truth, 60), SR);
    assert.ok(r.pulses.length >= truth.length - 1, `${r.pulses.length}/${truth.length}`);
    assert.ok(maxError(r.pulses, truth) < 0.01, `${maxError(r.pulses, truth)}`);
    assert.ok(Math.abs(r.bpm - 106) < 1, `${r.bpm}`);
    assert.ok(!r.lowConfidence);
  });

  it('finds a bass line tempo up to an octave', () => {
    const { mono, eighths } = bassLine(96, 30);
    const r = detectTempo(mono, SR);
    const octave = Math.log2(r.bpm / 96);
    assert.ok(Math.abs(octave - Math.round(octave)) < 0.03 && Math.abs(Math.round(octave)) <= 1, `${r.bpm}`);
    assert.ok(maxError(r.pulses, eighths) < 0.01, `${maxError(r.pulses, eighths)}`); // pulses sit on the eighth grid
    assert.ok(!r.lowConfidence);
  });

  it('returns nothing for silence', () => {
    const r = detectTempo(new Float32Array(10 * SR), SR);
    assert.equal(r.pulses.length, 0);
    assert.equal(r.confidence, 0);
    assert.ok(r.lowConfidence);
  });

  it('has low confidence on white noise', () => {
    const r = detectTempo(whiteNoise(20, 0.3), SR);
    assert.ok(r.lowConfidence && r.confidence < 0.4, `${r.confidence}`);
    assert.equal(r.accent.length, r.pulses.length);
  });

  it('copes with very short input', () => {
    for (const n of [0, 1, 1000]) assert.ok(detectTempo(whiteNoise(n / SR, 0.3), SR).lowConfidence);
  });
});
