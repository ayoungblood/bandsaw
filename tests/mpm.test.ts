import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { close } from './close.ts';
import { PitchDetector } from '../src/bandsaw/dsp/mpm.ts';

const SR = 44100;
const N = 4096;

function synth(fn: (t: number) => number): Float32Array {
  const a = new Float32Array(N);
  for (let i = 0; i < N; i++) a[i] = fn(i / SR);
  return a;
}

describe('PitchDetector', () => {
  const detector = new PitchDetector(N, SR);

  for (const f of [41.2, 110, 440, 1000]) {
    it(`detects a ${f} Hz sine`, () => {
      const r = detector.detect(synth((t) => 0.5 * Math.sin(2 * Math.PI * f * t + 0.3)));
      assert.ok(Math.abs(r.hz - f) / f < 0.005);
      assert.ok(r.clarity > 0.95);
    });
  }

  it('detects the fundamental of a harmonic stack, not an octave', () => {
    const f = 110;
    const r = detector.detect(
      synth((t) => {
        let s = 0;
        for (let h = 1; h <= 10; h++) s += Math.sin(2 * Math.PI * f * h * t) / h;
        return 0.3 * s;
      }),
    );
    assert.ok(Math.abs(r.hz - f) / f < 0.005);
  });

  it('detects a fundamental that is weaker than its harmonics', () => {
    const f = 196;
    const r = detector.detect(
      synth((t) => 0.1 * Math.sin(2 * Math.PI * f * t) + 0.4 * Math.sin(2 * Math.PI * 2 * f * t) + 0.4 * Math.sin(2 * Math.PI * 3 * f * t)),
    );
    assert.ok(Math.abs(r.hz - f) / f < 0.005);
  });

  it('gives low clarity for white noise', () => {
    const r = detector.detect(synth(() => 0.5 * (Math.random() * 2 - 1)));
    assert.ok(r.clarity < 0.8);
  });

  it('returns hz 0 for silence and near-silence', () => {
    assert.deepEqual(detector.detect(new Float32Array(N)), { hz: 0, clarity: 0 });
    assert.equal(detector.detect(synth((t) => 1e-4 * Math.sin(2 * Math.PI * 440 * t))).hz, 0);
  });

  it('respects the frequency range', () => {
    const narrow = new PitchDetector(N, SR, 200, 600);
    close(narrow.detect(synth((t) => Math.sin(2 * Math.PI * 440 * t))).hz, 440, -1);
    assert.ok(narrow.detect(synth((t) => Math.sin(2 * Math.PI * 41.2 * t))).clarity < 0.8);
  });
});
