import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MAX_A4, MIN_A4, alignBounds, centsToReference, hzToReference, referenceCents, stepCents, stepHz } from '../src/bandsaw/a4.ts';

describe('A4 reference fields', () => {
  it('limits the reference to ±100¢ in whole hundredths of a Hz', () => {
    assert.equal(MIN_A4, 415.3);
    assert.equal(MAX_A4, 466.16);
    assert.equal(hzToReference(500), MAX_A4);
    assert.equal(hzToReference(100), MIN_A4);
    assert.equal(hzToReference(440.254), 440.25);
  });

  it('converts between the fields: cents to 0.1, Hz to 0.01', () => {
    assert.equal(referenceCents(440.25), 1);
    assert.equal(referenceCents(440), 0);
    assert.equal(referenceCents(432), -31.8);
    assert.equal(centsToReference(2.5), 440.64);
    assert.equal(centsToReference(-32), 431.94);
    assert.equal(centsToReference(500), MAX_A4);
    assert.equal(centsToReference(-500), MIN_A4);
    assert.equal(referenceCents(MAX_A4), 100);
    assert.equal(referenceCents(MIN_A4), -100);
  });

  it('never shows a negative zero', () => {
    assert.equal(referenceCents(439.99).toFixed(1), '0.0');
    assert.equal(referenceCents(440.01).toFixed(1), '0.0');
  });

  it('steps 0.1 Hz and 1¢ from the current value, clamped', () => {
    assert.equal(stepHz(440.25, 1), 440.35);
    assert.equal(stepHz(440.25, -1), 440.15);
    assert.equal(stepHz(440.1 + 0.2, 1), 440.4); // float noise rounds away
    assert.equal(stepHz(466.1, 1), MAX_A4);
    assert.equal(stepHz(415.35, -1), MIN_A4);
    assert.equal(stepCents(2.5, 1), centsToReference(3.5));
    assert.equal(referenceCents(stepCents(2.5, 1)), 3.5);
    assert.equal(referenceCents(stepCents(2.5, -1)), 1.5);
    assert.equal(referenceCents(stepCents(99.5, 1)), 100);
    assert.equal(referenceCents(stepCents(-99.5, -1)), -100);
  });

  it('aligns native min/max to the value so spinners step from it', () => {
    assert.deepEqual(alignBounds(440.25, 0.1, MIN_A4, MAX_A4, 2), { min: '415.25', max: '466.25' });
    assert.deepEqual(alignBounds(2.5, 1, -100, 100, 1), { min: '-100.5', max: '100.5' });
    assert.deepEqual(alignBounds(440, 0.1, MIN_A4, MAX_A4, 2), { min: '415.30', max: '466.20' });
    // every bound is a whole number of steps from the value
    for (const v of [415.3, 440.01, 440.25, 466.16]) {
      const { min, max } = alignBounds(v, 0.1, MIN_A4, MAX_A4, 2);
      assert.ok(Number(min) <= MIN_A4 && Number(max) >= MAX_A4);
      assert.ok(Math.abs(((v - Number(min)) * 10) % 1) < 1e-6 || Math.abs(((v - Number(min)) * 10) % 1 - 1) < 1e-6);
    }
  });
});
