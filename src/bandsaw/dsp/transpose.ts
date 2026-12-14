import { referenceToCents } from './notes.ts';

/** Transpose: whole semitones plus fine cents, set independently (so (0, +50) and (+1, −50) are distinct settings). */
export interface Transpose {
  semitones: number;
  cents: number;
}

export const MAX_SEMITONES = 12;
export const MAX_CENTS = 50;
export const NO_TRANSPOSE: Transpose = { semitones: 0, cents: 0 };

const clamp = (x: number, min: number, max: number) => Math.min(Math.max(x, min), max);
const whole = (x: number) => (Number.isFinite(x) ? Math.round(x) + 0 : 0);

/** Rounds both parts to integers within range; non-finite parts become 0. */
export const clampTranspose = (t: Transpose): Transpose => ({
  semitones: clamp(whole(t.semitones), -MAX_SEMITONES, MAX_SEMITONES),
  cents: clamp(whole(t.cents), -MAX_CENTS, MAX_CENTS),
});

/** The shift in cents (positive is up). */
export const transposeCents = (t: Transpose): number => t.semitones * 100 + t.cents;

/** The frequency ratio of a shift in cents. */
export const centsToFactor = (cents: number): number => 2 ** (cents / 1200);

export const transposeFactor = (t: Transpose): number => centsToFactor(transposeCents(t));

/** The frequency heard for `hz` in the audio. */
export const heardHz = (hz: number, t: Transpose): number => hz * transposeFactor(t);

/**
 * The A4 reference to name audio frequencies against so the labels follow what is heard: heard = hz × factor, so naming
 * hz against a4 / factor gives the same note and cents. Pass it wherever an A4 goes (`hzToNote`, `cMarks`, `Analyzer.analyze`,
 * the note bars): analysis stays untouched and only labels and the spectrum's frequency mapping shift. The chord lane shifts
 * its roots by `Math.round(transposeCents(t) / 100)` semitones (its bins are centred on the plain A4).
 */
export const heardReference = (a4: number, t: Transpose): number => a4 / transposeFactor(t);

/**
 * "Tune to 440": the transpose that makes a recording tuned to `a4` sound at A4 = 440 Hz. The fine cents become the A4
 * offset from 440 (negated, to 1¢) and the semitones are kept; an offset past ±50¢ carries into the semitones (clamped).
 */
export function tuneTo440(t: Transpose, a4: number): Transpose {
  const fine = -Math.round(referenceToCents(a4));
  const carry = Math.abs(fine) > MAX_CENTS ? Math.sign(fine) : 0;
  return clampTranspose({ semitones: t.semitones + carry, cents: fine - carry * 100 });
}
