import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { close } from './close.ts';
import { melody, midiHz, onCells, trackOf, type Tone } from './note-fixtures.ts';
import { whiteNoise } from './tempo-fixtures.ts';
import { hzToNote } from '../src/bandsaw/dsp/notes.ts';
import { createPitchTrack, PitchTracker } from '../src/bandsaw/notes/pitch-track.ts';
import { segmentNotes } from '../src/bandsaw/notes/segment.ts';
import type { Note } from '../src/bandsaw/notes/types.ts';
import { beatTime, fromManual } from '../src/bandsaw/tempo/grid.ts';
import type { Grid } from '../src/bandsaw/tempo/types.ts';

const sig44 = { beatsPerBar: 4, unit: 4 };
const grid120 = (seconds: number): Grid => fromManual({ bpm: 120, offset: 0 }, sig44, seconds);
const at120 = (c: number) => c * 0.125;

/** A melody of [semitones above `base`, cells] with a dropped 1-cell note (cell 15) and a repeated G. */
const TUNE: [number, number][] = [[0, 2], [4, 2], [7, 4], [7, 2], [5, 3], [4, 1], [2, 2], [0, 8], [12, 2], [11, 2], [9, 4]];
const tune = (base: number, at = at120): Tone[] => onCells(TUNE.map(([d, c]) => [base + d, c]), at, 2);
/** Cells and nearest-note labels of `notes`, e.g. "2-4 C4". */
const show = (notes: Note[]) => notes.map((n) => `${n.startCell}-${n.endCell} ${hzToNote(n.hz).label}`);
const want = (tones: Tone[], cellOf: (t: number) => number) =>
  tones
    .filter((_, i) => TUNE[i]?.[1] !== 1)
    .map((t) => `${cellOf(t.t0)}-${cellOf(t.t1)} ${hzToNote(midiHz(Math.round(t.midi))).label}`);
const cells120 = (t: number) => Math.round(t / 0.125);

function check(tones: Tone[], harmonics: number, maxCents = 1): void {
  const seconds = tones.at(-1)!.t1 + 0.5;
  const notes = segmentNotes(trackOf(melody(tones, seconds, harmonics)), grid120(seconds));
  assert.deepEqual(show(notes), want(tones, cells120));
  for (const n of notes) {
    assert.equal(n.t0, n.startCell * 0.125);
    assert.equal(n.t1, n.endCell * 0.125);
    assert.ok(Math.abs(hzToNote(n.hz).cents) < maxCents, `${n.hz}`);
  }
}

describe('segmentNotes', () => {
  it('finds the exact notes of a sine melody on a 120 BPM grid', () => check(tune(60), 1));

  it('finds the exact notes of a harmonic melody', () => check(tune(55), 6));

  it('finds bass notes at E1 and B0', () => {
    check(tune(28), 6);
    check(tune(23), 6);
  });

  it('reports a detuned melody’s offset (+8¢)', () => {
    const tones = tune(60).map((t) => ({ ...t, midi: t.midi + 0.08 }));
    const seconds = tones.at(-1)!.t1 + 0.5;
    const notes = segmentNotes(trackOf(melody(tones, seconds, 4)), grid120(seconds));
    assert.equal(notes.length, 10);
    for (const n of notes) close(hzToNote(n.hz).cents, 8, 0);
  });

  it('drops a note shorter than an eighth', () => {
    const tones = onCells([[60, 2], [64, 1], [67, 2]], at120, 2);
    const notes = segmentNotes(trackOf(melody(tones, 1.5)), grid120(1.5));
    assert.deepEqual(show(notes), ['2-4 C4', '5-7 G4']);
  });

  it('keeps ±60¢ vibrato as one note and drops ±100¢', () => {
    const vib = (cents: number): Tone[] => [{ midi: 64, t0: 0.25, t1: 1.25, vibrato: [cents, 5.5] }];
    assert.deepEqual(show(segmentNotes(trackOf(melody(vib(60), 1.75, 4)), grid120(1.75))), ['2-10 E4']);
    assert.deepEqual(segmentNotes(trackOf(melody(vib(100), 1.75, 4)), grid120(1.75)), []);
  });

  it('splits a repeated note at its onset', () => {
    const tones = onCells([[57, 4], [57, 4], [57, 2]], at120, 2);
    assert.deepEqual(show(segmentNotes(trackOf(melody(tones, 1.75, 3)), grid120(1.75))), ['2-6 A3', '6-10 A3', '10-12 A3']);
  });

  it('splits at a legato pitch change without an onset', () => {
    const tones: Tone[] = onCells([[60, 4], [62, 4], [60, 4]], at120, 2);
    tones[1].legato = tones[2].legato = true;
    const track = trackOf(melody(tones, 2, 3));
    for (let i = 60; i < track.onset.length; i++) track.onset[i] = 0; // only the first attack has an onset
    assert.deepEqual(show(segmentNotes(track, grid120(2))), ['2-6 C4', '6-10 D4', '10-14 C4']);
  });

  it('snaps a note starting off the grid to the nearest line', () => {
    const at = (t0: number) => show(segmentNotes(trackOf(melody([{ midi: 60, t0, t1: 1.25 }], 1.75, 3)), grid120(1.75)));
    assert.deepEqual(at(0.3), ['2-10 C4']);
    assert.deepEqual(at(0.34), ['3-10 C4']);
  });

  it('starts a note entering from silence without an onset', () => {
    const track = trackOf(melody(onCells([[60, 4], [64, 4]], at120, 2).map((t, i) => ({ ...t, t0: t.t0 + i * 0.25, t1: t.t1 + i * 0.25 })), 2, 3));
    track.onset.fill(0);
    assert.deepEqual(show(segmentNotes(track, grid120(2))), ['2-6 C4', '8-12 E4']);
  });

  it('drops a note 45 dB below the loudest', () => {
    const loud = melody(onCells([[60, 4]], at120, 2), 2, 3);
    const quiet = melody(onCells([[64, 4]], at120, 8), 2, 3, 0.5 * 10 ** (-45 / 20));
    const x = loud.map((v, i) => v + quiet[i]);
    assert.deepEqual(show(segmentNotes(trackOf(x), grid120(2))), ['2-6 C4']);
  });

  it('follows a drifting grid (100 → 112 BPM)', () => {
    const beats: number[] = [];
    for (let t = 0; t < 12; t += 60 / (100 + t)) beats.push(t);
    const grid: Grid = { beats: Float64Array.from(beats), beatsPerBar: 4, unit: 4, downbeat: 0 };
    const at = (c: number) => beatTime(grid, c / 4);
    const tones = [...tune(48, at), ...onCells(TUNE.map(([d, c]) => [52 + d, c]), at, 40)];
    const notes = segmentNotes(trackOf(melody(tones, 11.5, 4)), grid);
    const wanted = tones.filter((_, i) => TUNE[i % TUNE.length][1] !== 1);
    assert.deepEqual(
      notes.map((n) => [n.t0, n.t1, hzToNote(n.hz).label]),
      wanted.map((t) => [t.t0, t.t1, hzToNote(midiHz(t.midi)).label]),
    );
  });

  it('uses eighth-note beats in compound meters (16 / unit cells per beat)', () => {
    const tones = tune(60);
    const seconds = tones.at(-1)!.t1 + 0.5;
    const grid = fromManual({ bpm: 240, offset: 0 }, { beatsPerBar: 6, unit: 8 }, seconds);
    assert.deepEqual(show(segmentNotes(trackOf(melody(tones, seconds)), grid)), want(tones, cells120));
  });

  it('finds nothing in silence or noise', () => {
    assert.deepEqual(segmentNotes(trackOf(new Float32Array(44100 * 2)), grid120(2)), []);
    assert.deepEqual(segmentNotes(trackOf(whiteNoise(4, 0.3)), grid120(4)), []);
  });

  it('only finds notes where the track is computed', () => {
    const tones = tune(60);
    const seconds = tones.at(-1)!.t1 + 0.5;
    const x = melody(tones, seconds);
    const track = createPitchTrack(seconds);
    const tracker = new PitchTracker(x, 44100);
    const grid = grid120(seconds);
    assert.deepEqual(segmentNotes(track, grid), []);
    tracker.computeFrames(track, 0, 200); // up to 2 s = cell 16
    assert.deepEqual(show(segmentNotes(track, grid)), want(tones, cells120).slice(0, 5));
    tracker.computeFrames(track, 300, track.hz.length); // from cell 24: the C4 at 18–26 is cut
    assert.deepEqual(show(segmentNotes(track, grid)), [...want(tones, cells120).slice(0, 5), ...want(tones, cells120).slice(7)]);
    tracker.computeFrames(track, 200, 300);
    assert.deepEqual(show(segmentNotes(track, grid)), want(tones, cells120));
  });

  it('skips a note running into frames not computed yet', () => {
    const tones = onCells([[60, 2], [64, 8], [67, 4]], at120, 10); // the E4 at cells 12–20 crosses 2 s (cell 16)
    const track = createPitchTrack(3.5);
    const tracker = new PitchTracker(melody(tones, 3.5, 3), 44100);
    tracker.computeFrames(track, 0, 200);
    assert.deepEqual(show(segmentNotes(track, grid120(3.5))), ['10-12 C4']);
    tracker.computeFrames(track, 200, track.hz.length);
    assert.deepEqual(show(segmentNotes(track, grid120(3.5))), ['10-12 C4', '12-20 E4', '20-24 G4']);
  });

  it('does not merge repeated notes whose onsets are not computed yet', () => {
    const tones = onCells([[60, 2], [57, 4], [57, 4], [57, 2], [64, 2]], at120, 2);
    const track = trackOf(melody(tones, 2.5, 3));
    const all = ['2-4 C4', '4-8 A3', '8-12 A3', '12-14 A3', '14-16 E4'];
    assert.deepEqual(show(segmentNotes(track, grid120(2.5))), all);
    track.computed.fill(0, 99, 101); // the onset window of the repeat at cell 8 (1 s)
    const partial = show(segmentNotes(track, grid120(2.5)));
    assert.ok(partial.every((n) => all.includes(n)), `${partial}`);
    assert.ok(!partial.includes('4-8 A3') && !partial.includes('8-12 A3'));
  });

  it('keeps notes inside the track', () => {
    for (const [seconds, t1] of [[1.27, 1.25], [1.3, 1.25], [1.35, 1.35]]) {
      const notes = segmentNotes(trackOf(melody([{ midi: 60, t0: 0.25, t1: 9 }], seconds, 3)), grid120(seconds));
      assert.deepEqual(notes.map((n) => [n.t0, n.t1]), [[0.25, t1]], `${seconds} s`);
    }
  });
});
