import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { chord, gridOf, perBeat, ramp, render, rest, steady } from './chord-fixtures.ts';
import type { Spec } from './chord-fixtures.ts';
import { SR } from './tempo-fixtures.ts';
import { analyzeFrames } from '../src/bandsaw/chords/frames.ts';
import { chordLabel, chordLabelVariants, chordTones, detectKey, keyLabel, noteName, transposeSemitones } from '../src/bandsaw/chords/key.ts';
import { chordAt, chordsFromFrames } from '../src/bandsaw/chords/match.ts';
import type { Chord, Key } from '../src/bandsaw/chords/types.ts';

const C = 0, D = 2, E = 4, F = 5, G = 7, A = 9, Bb = 10, B = 11;

/** Label of every beat for a progression rendered on `beats`, plus the detected key. */
function analyze(specs: Spec[], beats: Float64Array, options = {}): { labels: string[]; chords: Chord[]; key: Key | null } {
  const frames = analyzeFrames(render(specs, beats, options), render(specs, beats, options), SR);
  const chords = chordsFromFrames(frames, gridOf(beats));
  const key = detectKey(frames);
  const labels: string[] = [];
  for (const c of chords) for (let i = c.startBeat; i < c.endBeat; i++) labels[i] = chordLabel(c, key);
  return { labels, chords, key };
}

/** Fraction of beats whose label equals the expectation (chordLabel of the spec, '' for rests). */
function agreement(labels: string[], specs: Spec[], key: Key | null): number {
  const want = perBeat(specs).map((s) => chordLabel({ root: s.root, quality: s.quality ?? null, bass: s.bass === undefined || s.bass === s.root ? null : s.bass }, key));
  return want.filter((w, i) => w === labels[i]).length / want.length;
}

const FMAJOR_KEY: Key = { tonic: F, minor: false };
const BEATS = 32;

describe('chords from synthetic audio', () => {
  it('names a root-position pop progression', () => {
    const specs = [chord(F, 'maj', 8), chord(D, 'min', 8), chord(Bb, 'maj', 8), chord(C, 'maj', 8)];
    const { labels, key } = analyze(specs, steady(120, BEATS));
    assert.deepEqual(key, FMAJOR_KEY);
    assert.ok(agreement(labels, specs, key) >= 0.95, labels.join(' '));
    assert.equal(labels[16], 'B♭');
  });

  it('detects inversions as slash chords', () => {
    const specs = [chord(C, 'maj', 8), chord(C, 'maj', 8, E), chord(F, 'maj', 8), chord(G, 'maj', 8, B)];
    const { labels, key } = analyze(specs, steady(120, BEATS));
    assert.ok(agreement(labels, specs, key) >= 0.9, labels.join(' '));
    assert.equal(labels[12], 'C/E');
    assert.equal(labels[28], 'G/B');
  });

  it('does not slash a bass that is not a chord tone', () => {
    const specs = [chord(C, 'maj', 8), chord(C, 'maj', 8, D), chord(G, 'maj', 16)];
    const { labels } = analyze(specs, steady(120, BEATS));
    assert.ok(labels.slice(8, 16).every((l) => !l.includes('/')), labels.join(' '));
  });

  it('names 7th chords', () => {
    const specs = [chord(C, 'maj7', 8), chord(D, 'm7', 8), chord(G, '7', 8), chord(C, 'maj7', 8)];
    const { labels, key } = analyze(specs, steady(120, BEATS), { harmonics: 1 }); // 7ths cost a prior; rich partials blur them into triads
    assert.ok(agreement(labels, specs, key) >= 0.9, labels.join(' '));
    assert.equal(labels[20], 'G7');
  });

  it('names triad variants', () => {
    const specs = [chord(C, 'sus4', 8), chord(D, 'sus2', 8), chord(E, 'aug', 8), chord(B, 'dim', 8)];
    const { labels, key } = analyze(specs, steady(120, BEATS));
    assert.ok(agreement(labels, specs, key) >= 0.85, labels.join(' '));
  });

  it('shows no chord for a rest and for silence', () => {
    const specs = [chord(C, 'maj', 8), rest(8), chord(G, 'maj', 8), rest(8)];
    const { labels, chords } = analyze(specs, steady(120, BEATS));
    assert.ok(labels.slice(9, 15).every((l) => l === ''), labels.join(' '));
    assert.ok(labels.slice(24, 31).every((l) => l === ''));
    assert.equal(labels[2], 'C');
    assert.equal(chords.filter((c) => c.root === null).length, 2);
    assert.ok(chords.every((c) => c.root !== null || c.confidence === 0));
  });

  it('is robust to drum-like noise', () => {
    const specs = [chord(G, 'maj', 8), chord(E, 'min', 8), chord(C, 'maj', 8), chord(D, 'maj', 8)];
    const { labels, key } = analyze(specs, steady(120, BEATS), { drums: true });
    assert.ok(agreement(labels, specs, key) >= 0.9, labels.join(' '));
  });

  it('handles a recording tuned to A4 = 432', () => {
    const specs = [chord(F, 'maj', 8), chord(A, 'min', 8), chord(Bb, 'maj', 8), chord(C, 'maj', 8)];
    const beats = steady(120, BEATS);
    const frames = analyzeFrames(render(specs, beats, { a4: 432 }), render(specs, beats, { a4: 432 }), SR);
    assert.ok(Math.abs(frames.tuning - -31.8) < 5, `tuning ${frames.tuning}`);
    const chords = chordsFromFrames(frames, gridOf(beats));
    assert.deepEqual(chords.map((c) => [c.root, c.quality]), [[F, 'maj'], [A, 'min'], [Bb, 'maj'], [C, 'maj']]);
  });

  it('follows a drifting grid', () => {
    const specs = [chord(C, 'maj', 8), chord(A, 'min', 8), chord(F, 'maj', 8), chord(G, 'maj', 8)];
    const { labels, key } = analyze(specs, ramp(90, 130, BEATS));
    assert.ok(agreement(labels, specs, key) >= 0.9, labels.join(' '));
  });

  it('keeps chord times on the grid', () => {
    const beats = steady(100, BEATS);
    const { chords } = analyze([chord(C, 'maj', 16), chord(G, 'maj', 16)], beats);
    assert.deepEqual(chords.map((c) => [c.startBeat, c.endBeat]), [[0, 16], [16, 32]]);
    assert.ok(Math.abs(chords[1].t0 - beats[16]) < 1e-9 && chords[1].t1 === beats[32]);
  });

  it('rereads a new grid without new frames', () => {
    const specs = [chord(C, 'maj', 8), chord(G, 'maj', 8)];
    const frames = analyzeFrames(render(specs, steady(120, 16)), render(specs, steady(120, 16)), SR);
    const half = chordsFromFrames(frames, gridOf(steady(60, 8)));
    assert.deepEqual(half.map((c) => [c.root, c.endBeat]), [[C, 4], [G, 8]]);
  });
});

describe('key detection', () => {
  it('finds major keys', () => {
    const specs = [chord(F, 'maj', 4), chord(D, 'min', 4), chord(Bb, 'maj', 4), chord(C, 'maj', 4), chord(F, 'maj', 4), chord(Bb, 'maj', 4), chord(C, 'maj', 4), chord(F, 'maj', 4)];
    assert.deepEqual(analyze(specs, steady(120, 32)).key, FMAJOR_KEY);
  });

  it('finds minor keys', () => {
    const specs = [chord(D, 'min', 4), chord(G, 'min', 4), chord(A, 'maj', 4), chord(D, 'min', 4), chord(Bb, 'maj', 4), chord(A, 'maj', 4), chord(D, 'min', 4), chord(D, 'min', 4)];
    assert.deepEqual(analyze(specs, steady(120, 32)).key, { tonic: D, minor: true });
  });

  it('is null for silence', () => {
    assert.equal(detectKey(analyzeFrames(new Float32Array(SR * 2), new Float32Array(SR * 2), SR)), null);
  });
});

describe('chord names', () => {
  const Fmaj: Key = FMAJOR_KEY;
  const FSharpMajor: Key = { tonic: 6, minor: false };

  it('spells for the key', () => {
    assert.equal(noteName(Bb, Fmaj), 'B♭');
    assert.equal(noteName(10, FSharpMajor), 'A♯');
    assert.equal(noteName(6, { tonic: 3, minor: false }), 'G♭'); // E♭ major
    assert.equal(noteName(1, { tonic: 10, minor: true }), 'D♭'); // B♭ minor (relative D♭ major)
    assert.equal(noteName(8, { tonic: 4, minor: true }), 'G♯'); // E minor (relative G major)
    assert.equal(noteName(10, null), 'B♭');
  });

  it('labels chords with quality and slash bass', () => {
    assert.equal(chordLabel({ root: Bb, quality: 'maj', bass: null }, Fmaj), 'B♭');
    assert.equal(chordLabel({ root: D, quality: 'm7', bass: C }, Fmaj), 'Dm7/C');
    assert.equal(chordLabel({ root: C, quality: 'maj7', bass: E }, null), 'Cmaj7/E');
    assert.equal(chordLabel({ root: null, quality: null, bass: null }, Fmaj), '');
  });

  it('shifts names by the rounded transpose, halves up', () => {
    assert.deepEqual([0, 49, 50, 100, 149, 150, -49, -50, -51, -150, 1200].map(transposeSemitones), [0, 0, 1, 1, 1, 2, 0, 0, -1, -1, 12]);
    const c = { root: F, quality: 'maj' as const, bass: A };
    assert.equal(chordLabel(c, Fmaj, 200), 'G/B'); // F major up a tone is G major
    assert.equal(chordLabel(c, Fmaj, 149), 'F♯/A♯'); // 149¢ rounds to 1 semitone: F♯ major
    assert.equal(chordLabel(c, Fmaj, -200), 'E♭/G');
    assert.equal(chordLabel(c, Fmaj, 30), 'F/A');
    assert.equal(keyLabel(Fmaj, 100), 'F♯ major');
    assert.equal(keyLabel({ tonic: A, minor: true }, 0), 'A minor');
  });

  it('lists spelled chord tones', () => {
    assert.deepEqual(chordTones({ root: Bb, quality: 'maj' }, Fmaj), ['B♭', 'D', 'F']);
    assert.deepEqual(chordTones({ root: G, quality: '7' }, { tonic: C, minor: false }, -100), ['F♯', 'A♯', 'C♯', 'E']);
    assert.deepEqual(chordTones({ root: null, quality: null }, Fmaj), []);
  });
});

describe('lane helpers', () => {
  it('lists shorter labels for narrow blocks: without the slash bass, then the root alone', () => {
    assert.deepEqual(chordLabelVariants({ root: D, quality: 'm7', bass: C }, FMAJOR_KEY), ['Dm7/C', 'Dm7', 'D']);
    assert.deepEqual(chordLabelVariants({ root: Bb, quality: 'maj', bass: null }, FMAJOR_KEY), ['B♭']);
    assert.deepEqual(chordLabelVariants({ root: C, quality: 'min', bass: null }, null), ['Cm', 'C']);
    assert.deepEqual(chordLabelVariants({ root: null, quality: null, bass: null }, FMAJOR_KEY), []);
    assert.deepEqual(chordLabelVariants({ root: F, quality: 'maj', bass: A }, FMAJOR_KEY, 200), ['G/B', 'G']); // transposed up a tone
  });

  it('finds the block at a time', () => {
    const beats = steady(120, 8);
    const { chords } = analyze([chord(C, 'maj', 4), chord(G, 'maj', 4)], beats);
    assert.equal(chordAt(chords, 0.1)?.root, C);
    assert.equal(chordAt(chords, 2)?.root, G); // a boundary belongs to the block it starts
    assert.equal(chordAt(chords, 3.99)?.root, G);
    assert.equal(chordAt(chords, 4.5), null);
    assert.equal(chordAt([], 1), null);
  });
});

describe('performance', () => {
  it('analyzes 10 minutes of audio in a few seconds', () => {
    const cycle = [chord(C, 'maj', 8), chord(A, 'min', 8), chord(F, 'maj', 8), chord(G, '7', 8)];
    const unit = render(cycle, steady(120, 32), { drums: true });
    const x = new Float32Array(SR * 600);
    for (let i = 0; i < x.length; i += unit.length) x.set(unit.subarray(0, Math.min(unit.length, x.length - i)), i);
    const t0 = performance.now();
    const frames = analyzeFrames(x, x, SR);
    const frameMs = performance.now() - t0;
    const t1 = performance.now();
    chordsFromFrames(frames, gridOf(steady(120, 1200)));
    const beatMs = performance.now() - t1;
    console.log(`chord frames for 10 min: ${Math.round(frameMs)} ms; beat chords (1200 beats): ${Math.round(beatMs)} ms`);
    assert.ok(frameMs < 6000, `frames took ${frameMs} ms`);
    assert.ok(beatMs < 500, `beat chords took ${beatMs} ms`);
  });
});
