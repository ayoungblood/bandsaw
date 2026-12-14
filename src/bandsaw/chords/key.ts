import { INTERVALS } from './types.ts';
import type { Chord, ChordFrames, ChordQuality, Key } from './types.ts';

// Krumhansl-Kessler key profiles (tonic first), correlated with the chroma distribution.
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
const BASS_WEIGHT = 0.5; // the bass line counts this much beside the harmony: it favors the tonic

function correlation(a: ArrayLike<number>, b: ArrayLike<number>, shift: number): number {
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < 12; i++) {
    ma += a[(i + shift) % 12];
    mb += b[i];
  }
  ma /= 12;
  mb /= 12;
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < 12; i++) {
    const x = a[(i + shift) % 12] - ma;
    const y = b[i] - mb;
    ab += x * y;
    aa += x * x;
    bb += y * y;
  }
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0;
}

/** The best of the 24 major/minor keys for a chroma distribution, or null when it is empty. */
export function keyOfChroma(chroma: ArrayLike<number>): Key | null {
  let best: Key | null = null;
  let top = -Infinity;
  for (let tonic = 0; tonic < 12; tonic++) {
    for (const minor of [false, true]) {
      const r = correlation(chroma, minor ? MINOR : MAJOR, tonic);
      if (r > top) {
        top = r;
        best = { tonic, minor };
      }
    }
  }
  return top > 0 ? best : null;
}

/** Key of the whole file: Krumhansl-Kessler correlation of the summed treble (and, lightly, bass) chroma. Null for silence. */
export function detectKey(frames: ChordFrames): Key | null {
  const sum = new Float64Array(12);
  for (let i = 0; i < frames.treble.length; i++) sum[i % 12] += frames.treble[i] + BASS_WEIGHT * frames.bass[i];
  return keyOfChroma(sum);
}

// Pitch-class spellings: sharps in sharp keys, flats in flat keys; C major/A minor use the common borrowed chords
// (B♭, E♭, A♭, F♯, C♯). Sharp major keys: G D A E B F♯ (tonic 7 2 9 4 11 6); flat: F B♭ E♭ A♭ D♭ (5 10 3 8 1).
const SHARPS = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const FLATS = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
const NEUTRAL = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const FLAT_MAJORS = [5, 10, 3, 8, 1];
const SHARP_MAJORS = [7, 2, 9, 4, 11, 6];

const mod12 = (n: number): number => ((n % 12) + 12) % 12;

/** Name of a pitch class spelled for `key` (B♭ in F major, A♯ in F♯ major). Null key spells like C major. */
export function noteName(pc: number, key: Key | null): string {
  const major = key ? mod12(key.minor ? key.tonic + 3 : key.tonic) : 0; // a minor key shares its relative major's signature
  const names = FLAT_MAJORS.includes(major) ? FLATS : SHARP_MAJORS.includes(major) ? SHARPS : NEUTRAL;
  return names[mod12(pc)];
}

/** `Key: ` text for a key, e.g. "A minor", "B♭ major". */
export function keyLabel(key: Key, transposeCents = 0): string {
  const shifted = shiftKey(key, transposeCents);
  return `${noteName(shifted.tonic, shifted)} ${shifted.minor ? 'minor' : 'major'}`;
}

/** Whole semitones a transpose of `cents` shifts names by: rounded to the nearest, halves up (+50¢ → 1, −50¢ → 0). */
export function transposeSemitones(cents: number): number {
  return Math.round(cents / 100) || 0; // `|| 0` turns −0 into 0
}

function shiftKey(key: Key, cents: number): Key {
  return { tonic: mod12(key.tonic + transposeSemitones(cents)), minor: key.minor };
}

const SUFFIX: Record<ChordQuality, string> = { maj: '', min: 'm', dim: 'dim', aug: 'aug', sus2: 'sus2', sus4: 'sus4', '7': '7', maj7: 'maj7', m7: 'm7' };

/**
 * Chord name as heard after transposing by `transposeCents` (names shift by `transposeSemitones`), spelled for the
 * shifted key: "B♭m7", "C/E". Empty for no chord. `key` is the untransposed song key (null spells like C major).
 */
export function chordLabel(chord: Pick<Chord, 'root' | 'quality' | 'bass'>, key: Key | null, transposeCents = 0): string {
  if (chord.root === null || chord.quality === null) return '';
  const shift = transposeSemitones(transposeCents);
  const spell = key ? shiftKey(key, transposeCents) : null;
  const slash = chord.bass === null ? '' : `/${noteName(chord.bass + shift, spell)}`;
  return `${noteName(chord.root + shift, spell)}${SUFFIX[chord.quality]}${slash}`;
}

/**
 * Label candidates for a block of limited width, longest first: with the slash bass, without it, the root alone. Empty for
 * no chord.
 */
export function chordLabelVariants(chord: Pick<Chord, 'root' | 'quality' | 'bass'>, key: Key | null, transposeCents = 0): string[] {
  const full = chordLabel(chord, key, transposeCents);
  if (!full) return [];
  const bare = chordLabel({ ...chord, bass: null }, key, transposeCents);
  return [...new Set([full, bare, chordLabel({ root: chord.root, quality: 'maj', bass: null }, key, transposeCents)])];
}

/** Spelled chord tones in order from the root, shifted and spelled as `chordLabel` (the hover text); empty for no chord. */
export function chordTones(chord: Pick<Chord, 'root' | 'quality'>, key: Key | null, transposeCents = 0): string[] {
  if (chord.root === null || chord.quality === null) return [];
  const shift = transposeSemitones(transposeCents);
  const spell = key ? shiftKey(key, transposeCents) : null;
  return INTERVALS[chord.quality].map((i) => noteName((chord.root as number) + i + shift, spell));
}
