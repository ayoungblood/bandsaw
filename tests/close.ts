import assert from 'node:assert/strict';

/** Like Vitest's `toBeCloseTo`: |actual - expected| < 10^-digits / 2. */
export const close = (actual: number, expected: number, digits = 2): void =>
  assert.ok(Math.abs(actual - expected) < 10 ** -digits / 2, `${actual} ≈ ${expected}`);
