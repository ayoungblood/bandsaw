import { MAX_REFERENCE_CENTS, referenceFromCents, referenceToCents } from './dsp/notes.ts';

/** The A4 reference as typed: Hz to 0.01, cents to 0.1. Both fields edit the one Hz number. */
export const HZ_STEP = 0.1;
export const CENTS_STEP = 1;

const round = (x: number, decimals: number) => Math.round(x * 10 ** decimals) / 10 ** decimals;
const clamp = (x: number, min: number, max: number) => Math.min(Math.max(x, min), max);

export const MIN_A4 = round(referenceFromCents(-MAX_REFERENCE_CENTS), 2);
export const MAX_A4 = round(referenceFromCents(MAX_REFERENCE_CENTS), 2);

/** Hz field value to a valid reference (2 decimals, within ±100¢). */
export const hzToReference = (hz: number): number => clamp(round(hz, 2), MIN_A4, MAX_A4);

/** Cents field value to a valid reference. */
export const centsToReference = (cents: number): number =>
  hzToReference(referenceFromCents(clamp(round(cents, 1), -MAX_REFERENCE_CENTS, MAX_REFERENCE_CENTS)));

/** What the cents field shows for a reference. */
export const referenceCents = (hz: number): number => round(referenceToCents(hz), 1);

/** One arrow step from the field's current value (`dir` is ±1), not from a multiple of the step. */
export const stepHz = (hz: number, dir: number): number => hzToReference(round(hz, 2) + dir * HZ_STEP);
export const stepCents = (cents: number, dir: number): number => centsToReference(round(cents, 1) + dir * CENTS_STEP);

/**
 * Number inputs step from `min` (rounding an off-step value to it first), so for the native spinner to step
 * from the current value, `min`/`max` are moved to the nearest step-aligned bounds just outside the range.
 */
export function alignBounds(value: number, step: number, min: number, max: number, decimals: number): { min: string; max: string } {
  const down = Math.ceil((value - min) / step - 1e-9);
  const up = Math.ceil((max - value) / step - 1e-9);
  return { min: (value - down * step).toFixed(decimals), max: (value + up * step).toFixed(decimals) };
}
