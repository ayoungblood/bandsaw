import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { close } from './close.ts';
import { melody, midiHz, onCells } from './note-fixtures.ts';
import { SR } from './tempo-fixtures.ts';
import { createPitchTrack, HOP, PitchTracker } from '../src/bandsaw/notes/pitch-track.ts';

const cell = (c: number) => c * 0.125;
const tones = onCells([[60, 4], [64, 4], [67, 4], [67, 4]], cell, 2);
const audio = melody(tones, 2.5);

describe('createPitchTrack', () => {
  it('covers [0, duration] at HOP with nothing computed', () => {
    const track = createPitchTrack(2.5);
    assert.equal(track.hop, HOP);
    assert.equal(track.hz.length, 251);
    for (const a of [track.clarity, track.onset, track.computed]) assert.equal(a.length, 251);
    assert.ok(track.computed.every((c) => c === 0));
  });
});

describe('PitchTracker', () => {
  const tracker = new PitchTracker(audio, SR);

  it('computes exactly the requested frames', () => {
    const track = createPitchTrack(2.5);
    tracker.computeFrames(track, 30, 60);
    tracker.computeFrames(track, 240, 999); // clamped to the track
    for (let i = 0; i < track.hz.length; i++) {
      const want = (i >= 30 && i < 60) || i >= 240 ? 1 : 0;
      assert.equal(track.computed[i], want, `frame ${i}`);
      if (!want) assert.equal(track.hz[i], 0);
    }
    for (let i = 30; i < 60; i++) {
      close(1200 * Math.log2(track.hz[i] / midiHz(60)), 0, 0); // C4, within 0.5¢
      assert.ok(track.clarity[i] > 0.99);
    }
    for (let i = 240; i < 251; i++) assert.equal(track.hz[i], 0); // silence
  });

  it('works at 48 kHz', () => {
    const x = Float32Array.from({ length: 48000 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 41.2 * i) / 48000));
    const track = createPitchTrack(1);
    new PitchTracker(x, 48000).computeFrames(track, 50, 51);
    assert.ok(Math.abs(track.hz[50] - 41.2) < 0.1);
  });

  it('marks each attack as an onset (≥ 1) and nothing else', () => {
    const track = createPitchTrack(2.5);
    tracker.computeFrames(track, 0, 251);
    const near = (i: number) => tones.some((t) => Math.abs(t.t0 - i * HOP) <= 0.015);
    for (const t of tones) {
      const i = Math.round(t.t0 / HOP);
      assert.ok(Math.max(track.onset[i - 1], track.onset[i], track.onset[i + 1]) >= 1, `onset at ${t.t0}`);
    }
    for (let i = 0; i < track.onset.length; i++) {
      // the release click at the end of the last tone is a real onset too
      if (!near(i) && Math.abs(i * HOP - tones[3].t1) > 0.015) assert.ok(track.onset[i] < 1, `${i * HOP}`);
    }
  });

  it('computes the same frames and onsets in any order, and no onsets on silence', () => {
    const x = melody(onCells([[57, 4], [57, 4], [60, 6], [64, 4]], cell, 2).concat(onCells([[67, 8], [67, 8]], cell, 60)), 9);
    const a = createPitchTrack(9);
    const b = createPitchTrack(9);
    new PitchTracker(x, SR).computeFrames(a, 0, 901);
    const t = new PitchTracker(x, SR);
    for (const [from, to] of [[650, 901], [210, 400], [0, 210], [400, 650]]) t.computeFrames(b, from, to);
    assert.deepEqual(a, b);
    assert.ok(a.onset.some((v) => v >= 1));
    const silent = createPitchTrack(1);
    new PitchTracker(new Float32Array(SR), SR).computeFrames(silent, 0, 101);
    assert.ok(silent.onset.every((v) => v === 0));
  });
});
