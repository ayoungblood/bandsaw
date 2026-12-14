export interface NoteInfo {
  /** Nearest equal-tempered note, scientific pitch notation with sharps, e.g. "F#3". */
  label: string;
  /** MIDI number of the nearest note (A4 = 69). */
  midi: number;
  /** Signed offset from the nearest note in cents, in [-50, 50). */
  cents: number;
}

/** Reference pitch range, as a cents offset from A4 = 440 Hz. */
export const MAX_REFERENCE_CENTS = 100;

/** A4 reference in Hz for a cents offset from 440 Hz. */
export function referenceFromCents(cents: number): number {
  return 440 * 2 ** (cents / 1200);
}

/** Cents offset of an A4 reference from 440 Hz. */
export function referenceToCents(a4: number): number {
  return 1200 * Math.log2(a4 / 440);
}

const NAMES =['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** Converts a frequency to its nearest note relative to the given A4 reference. */
export function hzToNote(hz: number, a4 = 440): NoteInfo {
  const exact = 69 + 12 * Math.log2(hz / a4);
  const midi = Math.round(exact); // rounds .5 up, so the offset lands in [-0.5, 0.5)
  const name = NAMES[((midi % 12) + 12) % 12];
  return { label: `${name}${Math.floor(midi / 12) - 1}`, midi, cents: (exact - midi) * 100 };
}

/** Rounded signed cents with a true minus sign (U+2212), e.g. "−13¢", "+5¢", "0¢". */
export function formatCents(cents: number): string {
  const r = Math.round(cents);
  if (r === 0) return '0¢';
  return `${r < 0 ? '−' : '+'}${Math.abs(r)}¢`;
}

/** One decimal place, e.g. "183.6 Hz". */
export function formatHz(hz: number): string {
  return `${hz.toFixed(1)} Hz`;
}
