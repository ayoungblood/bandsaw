import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { close } from './close.ts';
import { doubleTime, fitManual, halfTime, shiftDownbeat } from '../src/bandsaw/tempo/fit.ts';
import { barBeatAt, beatTime, fromManual } from '../src/bandsaw/tempo/grid.ts';
import type { Grid } from '../src/bandsaw/tempo/types.ts';

const sig = { beatsPerBar: 4, unit: 4 };

/** Deterministic jitter in [−amp, amp). */
function jitter(seed: number, amp: number): () => number {
  let s = seed;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32 - 0.5) * 2 * amp;
}

describe('fitManual', () => {
  it('recovers a constant grid exactly', () => {
    const m = fitManual(fromManual({ bpm: 97.3, offset: 0.42 }, sig, 120));
    close(m.bpm, 97.3, 9);
    close(m.offset, 0.42, 9);
  });

  it('recovers bpm and offset from a jittered grid', () => {
    const g = fromManual({ bpm: 128, offset: 0.31 }, sig, 120);
    const j = jitter(1, 0.004);
    for (let i = 0; i < g.beats.length; i++) g.beats[i] += j();
    const m = fitManual(g);
    assert.ok(Math.abs(m.bpm - 128) < 0.05, `bpm ${m.bpm}`);
    assert.ok(Math.abs(m.offset - 0.31) < 0.002, `offset ${m.offset}`);
  });

  it('puts the offset at the downbeat, even when it is outside the array', () => {
    const g = fromManual({ bpm: 120, offset: -7.3 }, sig, 10);
    assert.ok(g.downbeat < 0);
    close(fitManual(g).offset, -7.3, 9);
    const late = { ...fromManual({ bpm: 120, offset: 0 }, sig, 10), downbeat: 8 };
    close(fitManual(late).offset, 4, 9);
  });

  it('averages the tempo of a drifting grid', () => {
    const beats: number[] = [];
    for (let t = 0; t < 60; t += 60 / (100 + (12 * t) / 60)) beats.push(t);
    const m = fitManual({ beats: Float64Array.from(beats), beatsPerBar: 4, unit: 4, downbeat: 0 });
    assert.ok(m.bpm > 104 && m.bpm < 108, `bpm ${m.bpm}`);
  });
});

describe('doubleTime / halfTime', () => {
  const g = fromManual({ bpm: 90, offset: 0.4 }, sig, 20);

  it('doubleTime inserts midpoints and doubles the downbeat index', () => {
    const d = doubleTime(g);
    assert.equal(d.beats.length, 2 * g.beats.length - 1);
    assert.equal(d.downbeat, 2 * g.downbeat);
    assert.equal(d.beatsPerBar, 4);
    close(beatTime(d, d.downbeat), 0.4, 9);
    close(fitManual(d).bpm, 180, 9);
    for (let i = 0; i < g.beats.length; i++) assert.equal(d.beats[2 * i], g.beats[i]);
    close(d.beats[1], (g.beats[0] + g.beats[1]) / 2, 9);
  });

  it('halfTime keeps the downbeat parity and halves its index', () => {
    const odd: Grid = { ...g, downbeat: 3 };
    const h = halfTime(odd);
    assert.equal(h.downbeat, 1);
    close(h.beats[0], g.beats[1], 9);
    close(beatTime(h, h.downbeat), g.beats[3], 9);
    close(fitManual(h).bpm, 45, 9);
    const even = halfTime({ ...g, downbeat: 4 });
    assert.equal(even.downbeat, 2);
    close(even.beats[0], g.beats[0], 9);
  });

  it('halfTime handles a downbeat before the array, normalising it to the first bar', () => {
    const h = halfTime({ ...g, downbeat: -3 }); // −3 → −2 → first bar line at 2
    assert.equal(h.downbeat, 2);
    close(beatTime(h, 2), beatTime(g, 5), 9);
    close(h.beats[0], g.beats[1], 9);
    assert.equal(halfTime({ ...g, downbeat: 9 }).downbeat, 0); // 9 → 4 → 0
  });

  it('doubleTime normalises the downbeat, so the first full bar is bar 1', () => {
    const d = doubleTime({ ...g, downbeat: 3 }); // 6 → 2 in 4/4
    assert.equal(d.downbeat, 2);
    assert.deepEqual(barBeatAt(d, d.beats[2]), { bar: 1, beat: 1, fraction: 0 });
    assert.equal(barBeatAt(d, d.beats[6]).bar, 2);
    assert.equal(doubleTime({ ...g, downbeat: 2, beatsPerBar: 3 }).downbeat, 1);
  });

  it('halfTime(doubleTime(g)) restores the grid', () => {
    const r = halfTime(doubleTime(g));
    assert.deepEqual(r.beats, g.beats);
    assert.equal(r.downbeat, g.downbeat);
  });

  it('does not mutate its input', () => {
    const copy = Float64Array.from(g.beats);
    doubleTime(g);
    halfTime(g);
    shiftDownbeat(g, 1);
    assert.deepEqual(g.beats, copy);
  });
});

describe('shiftDownbeat', () => {
  const g: Grid = { ...fromManual({ bpm: 120, offset: 0 }, sig, 10), downbeat: 0 };

  it('moves the downbeat by delta beats, normalised to the first bar', () => {
    assert.equal(shiftDownbeat(g, 1).downbeat, 1);
    assert.equal(shiftDownbeat(g, -1).downbeat, 3);
    assert.equal(shiftDownbeat(g, 5).downbeat, 1);
    assert.equal(shiftDownbeat({ ...g, downbeat: 2 }, -3).downbeat, 3);
    assert.equal(shiftDownbeat({ ...g, downbeat: 9 }, 0).downbeat, 1);
  });

  it('moves bar 1 to the shifted beat', () => {
    const s = shiftDownbeat(g, 1);
    assert.deepEqual(barBeatAt(s, g.beats[1]), { bar: 1, beat: 1, fraction: 0 });
    assert.equal(barBeatAt(s, g.beats[0]).beat, 4);
  });

  it('round-trips with the opposite shift', () => {
    assert.equal(shiftDownbeat(shiftDownbeat(g, 3), -3).downbeat, 0);
    assert.equal(shiftDownbeat(g, 4).downbeat, 0);
  });
});
