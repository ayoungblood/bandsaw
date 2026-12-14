import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { close } from './close.ts';
import { PeakFinder } from '../src/bandsaw/dsp/spectrum.ts';

const SR = 44100;
const N = 8192;

function tones(...parts: [hz: number, amp: number][]): Float32Array {
  const a = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    for (const [f, amp] of parts) a[i] += amp * Math.sin((2 * Math.PI * f * i) / SR + 0.7);
  }
  return a;
}

describe('PeakFinder', () => {
  const finder = new PeakFinder(N, SR);

  it('finds two sines within 1 Hz, strongest first', () => {
    const peaks = finder.find(tones([220.3, 0.5], [330.7, 0.2]));
    assert.equal(peaks.length, 2);
    close(peaks[0].hz, 220.3, 0);
    assert.ok(Math.abs(peaks[0].hz - 220.3) < 1);
    assert.ok(Math.abs(peaks[1].hz - 330.7) < 1);
    assert.equal(peaks[0].db, 0);
    close(peaks[1].db, 20 * Math.log10(0.2 / 0.5), 0);
  });

  it('drops peaks below the threshold', () => {
    const signal = tones([220, 0.5], [330, 0.005]); // -40 dB
    assert.equal(finder.find(signal).length, 1);
    assert.equal(finder.find(signal, { thresholdDb: -50 }).length, 2);
  });

  it('limits the peak count and respects the frequency range', () => {
    const signal = tones([100, 0.5], [200, 0.4], [300, 0.3], [400, 0.2]);
    assert.equal(finder.find(signal, { maxPeaks: 2 }).length, 2);
    const ranged = finder.find(signal, { minHz: 150, maxHz: 350 });
    assert.deepEqual(ranged.map((p) => Math.round(p.hz)), [200, 300]);
  });

  it('returns [] for silence and near-silence', () => {
    assert.deepEqual(finder.find(new Float32Array(N)), []);
    assert.deepEqual(finder.find(tones([440, 1e-5])), []);
  });
});
