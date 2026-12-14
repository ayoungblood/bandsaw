import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { close } from './close.ts';
import { Analyzer, CLARITY_THRESHOLD } from '../src/bandsaw/dsp/analysis.ts';
import { extractWindow } from '../src/bandsaw/dsp/buffer.ts';
import { FFT } from '../src/bandsaw/dsp/fft.ts';

const SR = 44100;

/** 1 s of 440 Hz, 1 s of silence, 1 s of 183.6 Hz. */
function makeBuffer(): Float32Array {
  const mono = new Float32Array(SR * 3);
  for (let i = 0; i < SR; i++) mono[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / SR);
  for (let i = 2 * SR; i < 3 * SR; i++) mono[i] = 0.5 * Math.sin((2 * Math.PI * 183.6 * i) / SR);
  return mono;
}

describe('Analyzer', () => {
  const analyzer = new Analyzer(makeBuffer(), SR);

  it('reports A4 on a 440 Hz tone', () => {
    const r = analyzer.analyze(0.5);
    close(r.hz, 440, 0);
    assert.ok(r.clarity >= CLARITY_THRESHOLD);
    assert.equal(r.note?.label, 'A4');
    close(r.peaks[0].hz, 440, 0);
    assert.equal(r.peaks[0].note.label, 'A4');
  });

  it('reports no pitch in a silent section', () => {
    const r = analyzer.analyze(1.5);
    assert.equal(r.hz, 0);
    assert.equal(r.note, null);
    assert.deepEqual(r.peaks, []);
  });

  it('reports F#3 -13 cents and honors the A4 reference', () => {
    const r = analyzer.analyze(2.5);
    assert.equal(r.note?.label, 'F#3');
    assert.equal(Math.round(r.note!.cents), -13);
    assert.equal(analyzer.analyze(2.5, 415).note?.label, 'G3');
    assert.equal(analyzer.analyze(2.5, 415).peaks[0].note.label, 'G3');
  });

  it('exposes the peak FFT spectrum, matching a direct FFT', () => {
    const mono = makeBuffer();
    const r = new Analyzer(mono, SR).analyze(2.3);
    const n = 8192;
    assert.equal(r.spectrum.length, n / 2 + 1);
    assert.equal(r.binHz, SR / n);
    assert.equal(r.time, 2.3);
    const re = new Float32Array(n);
    const im = new Float32Array(n);
    extractWindow(mono, 2.3 * SR, re);
    for (let i = 0; i < n; i++) re[i] *= 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
    new FFT(n).forward(re, im);
    for (let k = 0; k <= n / 2; k++) {
      const db = 10 * Math.log10((re[k] ** 2 + im[k] ** 2) * (4 / n) ** 2 + 1e-20);
      // float32 rounding noise (~-150 dB) differs between the two; compare above it
      if (db > -110) assert.ok(Math.abs(r.spectrum[k] - db) < 0.01, `bin ${k}: ${r.spectrum[k]} vs ${db}`);
    }
    const peak = r.spectrum.indexOf(Math.max(...r.spectrum));
    assert.ok(Math.abs(peak * r.binHz - 183.6) < r.binHz, `peak bin ${peak}`);
    close(r.spectrum[peak], -6, -0.5); // a 0.5 sine is -6 dB re full scale (within 1.5 dB of scalloping)
  });

  it('handles positions outside the buffer', () => {
    assert.equal(analyzer.analyze(-5).note, null);
    assert.equal(analyzer.analyze(100).note, null);
  });

  it('measures analyze() time', () => {
    analyzer.analyze(0.5);
    const runs = 200;
    const t0 = performance.now();
    for (let i = 0; i < runs; i++) analyzer.analyze(0.5 + i * 0.001);
    console.log(`analyze(): ${((performance.now() - t0) / runs).toFixed(3)} ms/call`);
  });
});
