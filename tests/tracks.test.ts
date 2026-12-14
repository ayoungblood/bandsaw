import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { dbToGain, formatDb, hasNotes, MAX_DB, MIN_DB, TrackSet } from '../src/bandsaw/separate/tracks.ts';

const monos = [new Float32Array([1, 2, 3]), new Float32Array([10, 20, 30]), new Float32Array([100, 200, 300])];

describe('TrackSet', () => {
  it('starts separated with the Mix muted and nothing soloed', () => {
    const t = TrackSet.separated(['drums', 'bass']);
    assert.deepEqual(t.names, ['Mix', 'drums', 'bass']);
    assert.deepEqual(t.muted, [true, false, false]);
    assert.deepEqual(t.soloed, [false, false, false]);
    assert.deepEqual(t.audible(), [false, true, true]);
    assert.deepEqual(t.gains(), [0, 1, 1]);
  });

  it('mute and solo truth table', () => {
    const t = new TrackSet(['a', 'b', 'c']);
    assert.deepEqual(t.audible(), [true, true, true]);
    t.toggleMute(1);
    assert.deepEqual(t.audible(), [true, false, true]);
    t.toggleSolo(1); // a soloed track plays even when muted, and silences the rest
    assert.deepEqual(t.audible(), [false, true, false]);
    t.toggleSolo(2);
    assert.deepEqual(t.audible(), [false, true, true]);
    t.toggleSolo(1);
    t.toggleSolo(2); // no solo left: mute states apply again
    assert.deepEqual(t.audible(), [true, false, true]);
    t.toggleMute(1);
    assert.deepEqual(t.audible(), [true, true, true]);
  });

  it('audibleMono sums the audible tracks', () => {
    const t = new TrackSet(['a', 'b', 'c'], [false, true, false]);
    assert.deepEqual(t.audibleMono(monos), new Float32Array([101, 202, 303]));
    t.toggleSolo(1);
    assert.deepEqual(t.audibleMono(monos), monos[1]);
  });

  it('is silent when everything is muted, and does not alias a sum', () => {
    const t = new TrackSet(['a', 'b'], [true, true]);
    assert.deepEqual(t.audibleMono(monos.slice(0, 2)), new Float32Array(3));
    const all = new TrackSet(['a', 'b']);
    const sum = all.audibleMono(monos.slice(0, 2));
    assert.notEqual(sum, monos[0]);
    assert.deepEqual(monos[0], new Float32Array([1, 2, 3]));
  });
});

describe('volume', () => {
  it('converts dB to gain: 1 at 0 dB, 2x at +6, silence at the floor', () => {
    assert.equal(dbToGain(0), 1);
    assert.ok(Math.abs(dbToGain(6) - 1.9953) < 1e-4);
    assert.ok(Math.abs(dbToGain(-20) - 0.1) < 1e-12);
    assert.equal(dbToGain(MIN_DB), 0);
    assert.ok(dbToGain(MIN_DB + 0.5) > 0);
  });

  it('formats dB with a true minus and the floor as −∞', () => {
    assert.deepEqual([0, 6, 3.5, -6, -12.26, -0.04, MIN_DB].map(formatDb), ['0.0 dB', '+6.0 dB', '+3.5 dB', '−6.0 dB', '−12.3 dB', '0.0 dB', '−∞ dB']);
  });

  it('defaults to 0 dB, clamps, and multiplies the mute/solo gain', () => {
    const t = new TrackSet(['a', 'b', 'c']);
    assert.deepEqual(t.volumes, [0, 0, 0]);
    t.setVolume(0, 100);
    t.setVolume(1, -100);
    t.setVolume(2, -6);
    assert.deepEqual(t.volumes, [MAX_DB, MIN_DB, -6]);
    assert.deepEqual(t.gains(), [dbToGain(MAX_DB), 0, dbToGain(-6)]);
    t.toggleMute(2);
    assert.deepEqual(t.gains(), [dbToGain(MAX_DB), 0, 0]); // mute wins over volume
    t.toggleMute(2);
    t.toggleSolo(2);
    assert.deepEqual(t.gains(), [0, 0, dbToGain(-6)]);
  });

  it('a track at −∞ is silent even soloed, and is not audible', () => {
    const t = new TrackSet(['a', 'b']);
    t.setVolume(1, MIN_DB);
    assert.deepEqual(t.audible(), [true, false]);
    t.toggleSolo(1);
    assert.deepEqual(t.audible(), [false, false]);
    assert.deepEqual(t.gains(), [0, 0]);
  });

  it('audibleMono weights each track by its gain, and copies a lone track that is not at unity', () => {
    const t = new TrackSet(['a', 'b', 'c']);
    t.setVolume(1, -20);
    const mix = t.audibleMono(monos);
    assert.ok(Math.abs(mix[0] - (1 + 10 * 0.1 + 100)) < 1e-4);
    assert.ok(Math.abs(mix[2] - (3 + 30 * 0.1 + 300)) < 1e-4);
    t.toggleSolo(1);
    const lone = t.audibleMono(monos);
    assert.notEqual(lone, monos[1]);
    assert.ok(Math.abs(lone[1] - 2) < 1e-4); // 20 × 0.1
    t.setVolume(1, 0);
    assert.equal(t.audibleMono(monos), monos[1]);
    assert.deepEqual(monos[1], new Float32Array([10, 20, 30]));
  });

  it('is fresh for a new TrackSet (volumes reset with a new separation)', () => {
    const t = TrackSet.separated(['bass']);
    t.setVolume(1, -3);
    assert.deepEqual(TrackSet.separated(['bass']).volumes, [0, 0]);
  });
});

describe('hasNotes', () => {
  it('is false for the drums role only', () => {
    assert.deepEqual(['drums', 'bass', 'other', 'vocals', 'guitar', 'piano', null].map(hasNotes), [false, true, true, true, true, true, true]);
  });
});
