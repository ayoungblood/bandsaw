import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { close } from './close.ts';
import { formatCents, formatHz, hzToNote, referenceFromCents, referenceToCents } from '../src/bandsaw/dsp/notes.ts';

describe('hzToNote', () => {
  it('maps 440 Hz to A4 at 0 cents', () => {
    const n = hzToNote(440);
    assert.equal(n.label, 'A4');
    assert.equal(n.midi, 69);
    close(n.cents, 0, 9);
  });

  it('maps 185 Hz to F#3', () => {
    const n = hzToNote(185);
    assert.equal(n.label, 'F#3');
    assert.ok(Math.abs(n.cents) < 0.1);
  });

  it('reports 183.6 Hz as F#3 -13 cents', () => {
    const n = hzToNote(183.6);
    assert.equal(n.label, 'F#3');
    assert.equal(Math.round(n.cents), -13);
  });

  it('names octave boundaries and extremes', () => {
    assert.equal(hzToNote(261.6256).label, 'C4');
    assert.equal(hzToNote(246.9417).label, 'B3');
    assert.equal(hzToNote(41.2034).label, 'E1');
  });

  it('shifts with the A4 reference', () => {
    const n = hzToNote(415, 415);
    assert.equal(n.label, 'A4');
    close(n.cents, 0, 9);
    assert.equal(hzToNote(415).label, 'G#4');
  });

  it('keeps cents in [-50, 50)', () => {
    for (let hz = 30; hz < 5000; hz *= 1.003) {
      const { cents } = hzToNote(hz);
      assert.ok(cents >= -50);
      assert.ok(cents < 50);
    }
  });
});

describe('reference pitch', () => {
  it('converts between cents offset and A4 Hz', () => {
    assert.equal(referenceFromCents(0), 440);
    close(referenceFromCents(-100), 415.305, 3);
    close(referenceToCents(432), -31.77, 2);
    close(referenceToCents(referenceFromCents(17)), 17, 9);
  });
});

describe('formatting', () => {
  it('formats cents with U+2212 for negatives', () => {
    assert.equal(formatCents(-13.2), '−13¢');
    assert.equal(formatCents(5.4), '+5¢');
    assert.equal(formatCents(0), '0¢');
    assert.equal(formatCents(-0.3), '0¢');
    assert.equal(formatCents(-49.6), '−50¢');
  });

  it('formats Hz with one decimal', () => {
    assert.equal(formatHz(183.64), '183.6 Hz');
    assert.equal(formatHz(440), '440.0 Hz');
  });
});
