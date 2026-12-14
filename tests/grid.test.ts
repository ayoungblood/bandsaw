import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { close } from './close.ts';
import {
  barBeatAt, beatEvents, beatPosition, beatTime, formatBarBeat, fromManual, gridLines, snap,
} from '../src/bandsaw/tempo/grid.ts';
import type { GridLine } from '../src/bandsaw/tempo/grid.ts';
import type { Grid, SnapResolution } from '../src/bandsaw/tempo/types.ts';

const sig44 = { beatsPerBar: 4, unit: 4 };
/** 120 BPM (0.5 s beats), bar 1 at 0.25 s. */
const constant = (): Grid => fromManual({ bpm: 120, offset: 0.25 }, sig44, 10);

/** Ramp from 100 to 112 BPM over 60 s; downbeat is the first beat. */
function ramp(): Grid {
  const beats: number[] = [];
  for (let t = 0; t < 60; t += 60 / (100 + (12 * t) / 60)) beats.push(t);
  return { beats: Float64Array.from(beats), beatsPerBar: 4, unit: 4, downbeat: 0 };
}

describe('fromManual', () => {
  it('covers [0, duration] with period 60/bpm', () => {
    const g = constant();
    assert.ok(g.beats[0] <= 0 && g.beats[0] > -0.5);
    assert.ok(g.beats[g.beats.length - 1] >= 10 && g.beats[g.beats.length - 1] < 10.5);
    close(g.beats[1] - g.beats[0], 0.5, 9);
    close(g.beats[g.downbeat], 0.25, 9);
    assert.equal(g.beatsPerBar, 4);
    assert.equal(g.unit, 4);
  });

  it('includes beats exactly at 0 and at the duration', () => {
    const g = fromManual({ bpm: 120, offset: 0 }, sig44, 10);
    assert.equal(g.beats[0], 0);
    assert.equal(g.beats[g.beats.length - 1], 10);
    assert.equal(g.downbeat, 0);
  });

  it('places the downbeat outside the array for an offset outside the track', () => {
    const before = fromManual({ bpm: 120, offset: -3.25 }, sig44, 10);
    assert.ok(before.downbeat < 0 || before.downbeat >= before.beats.length);
    close(beatTime(before, before.downbeat), -3.25, 9);
    const after = fromManual({ bpm: 120, offset: 25.1 }, sig44, 10);
    assert.ok(after.downbeat >= after.beats.length);
    close(beatTime(after, after.downbeat), 25.1, 9);
    assert.deepEqual(barBeatAt(after, 25.1), { bar: 1, beat: 1, fraction: 0 });
  });

  it('keeps at least two beats for a zero duration', () => {
    assert.ok(fromManual({ bpm: 120, offset: 0 }, sig44, 0).beats.length >= 2);
  });
});

describe('beatTime / beatPosition', () => {
  it('round-trips on a constant grid, inside and outside the array', () => {
    const g = constant();
    for (const i of [-40, -3, -1, 0, 1, 7, g.beats.length - 1, g.beats.length, g.beats.length + 30]) {
      close(beatPosition(g, beatTime(g, i)), i, 9);
    }
    for (const t of [-12.3, 0, 0.01, 4.321, 9.99, 10, 17.77]) close(beatTime(g, beatPosition(g, t)), t, 9);
  });

  it('extrapolates at the period of the first and last interval', () => {
    const g = ramp();
    const n = g.beats.length;
    const p0 = g.beats[1] - g.beats[0];
    const pn = g.beats[n - 1] - g.beats[n - 2];
    close(beatTime(g, -2), g.beats[0] - 2 * p0, 9);
    close(beatTime(g, n + 1), g.beats[n - 1] + 2 * pn, 9);
    close(beatPosition(g, g.beats[0] - 3 * p0), -3, 9);
    close(beatPosition(g, g.beats[n - 1] + 1.5 * pn), n - 1 + 1.5, 9);
  });

  it('interpolates between neighbours on a drifting grid and inverts exactly', () => {
    const g = ramp();
    close(beatPosition(g, (g.beats[10] + g.beats[11]) / 2), 10.5, 9);
    close(beatTime(g, 10.5), (g.beats[10] + g.beats[11]) / 2, 9);
    for (const i of [0, 1, 17, 80]) assert.equal(beatPosition(g, g.beats[i]), i);
  });

  it('does not crash on grids with one beat or none', () => {
    const one: Grid = { beats: Float64Array.of(2), beatsPerBar: 4, unit: 4, downbeat: 0 };
    const none: Grid = { beats: new Float64Array(0), beatsPerBar: 4, unit: 4, downbeat: 0 };
    close(beatTime(one, 2), 3, 9);
    close(beatPosition(one, 3), 2, 9);
    close(beatTime(none, 2), 1, 9);
    close(beatPosition(none, 1), 2, 9);
    assert.equal(barBeatAt(one, 2).bar, 1);
  });
});

describe('barBeatAt / formatBarBeat', () => {
  it('numbers bar 1 beat 1 at the downbeat and counts beats within the bar', () => {
    const g = constant();
    assert.deepEqual(barBeatAt(g, 0.25), { bar: 1, beat: 1, fraction: 0 });
    assert.deepEqual(barBeatAt(g, 0.75), { bar: 1, beat: 2, fraction: 0 });
    assert.deepEqual(barBeatAt(g, 2.25), { bar: 2, beat: 1, fraction: 0 });
    const bb = barBeatAt(g, 1.6);
    assert.equal(bb.bar, 1);
    assert.equal(bb.beat, 3);
    close(bb.fraction, 0.7, 9);
  });

  it('numbers earlier bars 0, −1, …', () => {
    const g = constant();
    assert.deepEqual(barBeatAt(g, 0), { bar: 0, beat: 4, fraction: 0.5 });
    assert.equal(barBeatAt(g, -0.25 - 1e-6).bar, 0);
    assert.equal(barBeatAt(g, -0.25 - 1e-6).beat, 3);
    assert.equal(barBeatAt(g, -1.75).bar, 0);
    assert.equal(barBeatAt(g, -1.75).beat, 1);
    const bb = barBeatAt(g, -3.15); // 7 beats before the downbeat
    assert.equal(bb.bar, -1);
    assert.equal(bb.beat, 2);
  });

  it('is exact on beat times despite rounding', () => {
    const g = fromManual({ bpm: 133.37, offset: 0.0123 }, { beatsPerBar: 7, unit: 8 }, 30);
    for (let i = -20; i < 80; i += 7) {
      const bb = barBeatAt(g, beatTime(g, g.downbeat + i));
      assert.equal(bb.beat, ((i % 7) + 7) % 7 + 1);
      assert.equal(bb.fraction, 0);
    }
  });

  it('formats with U+2212 for negative bars', () => {
    assert.equal(formatBarBeat({ bar: 12, beat: 3, fraction: 0 }), ' 12.3');
    assert.equal(formatBarBeat({ bar: 0, beat: 4, fraction: 0.5 }), '  0.4');
    assert.equal(formatBarBeat({ bar: -1, beat: 2, fraction: 0 }), ' −1.2');
    assert.equal(formatBarBeat({ bar: 999, beat: 1, fraction: 0 }), '999.1');
    assert.equal(formatBarBeat({ bar: 1000, beat: 1, fraction: 0 }), '1000.1');
    assert.equal(formatBarBeat(barBeatAt(constant(), 0.25)), '  1.1');
  });
});

describe('snap', () => {
  const near = (g: Grid, i: number, frac: number) => beatTime(g, i + frac);

  it('returns t unchanged when off', () => {
    assert.equal(snap(constant(), 1.2345, 'off'), 1.2345);
  });

  it('snaps to bars, beats, halves and quarters on a constant grid', () => {
    const g = constant(); // beats at 0.25 + 0.5k
    close(snap(g, 1.2, 'bar'), 0.25, 9); // bar lines at 0.25, 2.25, …
    close(snap(g, 1.4, 'bar'), 2.25, 9);
    close(snap(g, -1.2, 'bar'), -1.75, 9);
    close(snap(g, 0.6, 'beat'), 0.75, 9);
    close(snap(g, 0.45, 'beat'), 0.25, 9);
    close(snap(g, 0.6, 'half'), 0.5, 9);
    close(snap(g, 0.71, 'half'), 0.75, 9);
    close(snap(g, 0.6, 'quarter'), 0.625, 9);
    close(snap(g, 0.69, 'quarter'), 0.75, 9);
  });

  it('snaps outside the array by extrapolation', () => {
    const g = constant();
    close(snap(g, 12.2, 'beat'), 12.25, 9);
    close(snap(g, -3.1, 'quarter'), -3.125, 9);
  });

  it('interpolates subdivisions between drifting beats', () => {
    const g = ramp();
    const b = g.beats;
    for (const i of [3, 20, 50]) {
      const d = b[i + 1] - b[i];
      close(snap(g, near(g, i, 0.1), 'beat'), b[i], 9);
      close(snap(g, near(g, i, 0.6), 'beat'), b[i + 1], 9);
      close(snap(g, near(g, i, 0.3), 'half'), b[i] + d / 2, 9);
      close(snap(g, near(g, i, 0.9), 'half'), b[i + 1], 9);
      close(snap(g, near(g, i, 0.3), 'quarter'), b[i] + d / 4, 9);
      close(snap(g, near(g, i, 0.6), 'quarter'), b[i] + d / 2, 9);
      close(snap(g, near(g, i, 0.9), 'quarter'), b[i + 1], 9);
    }
    close(snap(g, near(g, 5, 0.9), 'bar'), b[4], 9);
    close(snap(g, near(g, 6, 0.5), 'bar'), b[8], 9);
    close(snap(g, near(g, 9, 0.2), 'bar'), b[8], 9);
  });

  it('with a limit, stays strictly after `after` or before `before`', () => {
    const g = constant(); // beats at 0.25 + 0.5k
    close(snap(g, 1.3, 'beat', { after: 1.25 }), 1.75, 9); // nearest is A itself → next beat
    close(snap(g, 1.2, 'beat', { after: 1.25 }), 1.75, 9); // nearest is before A
    close(snap(g, 2.3, 'beat', { after: 1.25 }), 2.25, 9); // nearest already after A: unchanged
    close(snap(g, 1.3, 'beat', { after: 1.3 }), 1.75, 9); // unsnapped A
    close(snap(g, 1.2, 'beat', { before: 1.25 }), 0.75, 9);
    close(snap(g, 1.4, 'beat', { before: 1.25 }), 0.75, 9);
    close(snap(g, 0.6, 'beat', { before: 1.25 }), 0.75, 9);
    close(snap(g, 2.3, 'bar', { after: 2.25 }), 4.25, 9);
    close(snap(g, 2.2, 'bar', { before: 2.25 }), 0.25, 9);
    close(snap(g, 0.8, 'quarter', { after: 0.75 }), 0.875, 9);
    close(snap(g, 0.7, 'half', { before: 0.75 }), 0.5, 9);
    assert.equal(snap(g, 1.3, 'off', { after: 1.25 }), 1.3);
    // A bound that is itself a computed grid point (with rounding error) still excludes that point.
    const r = ramp();
    for (const res of ['bar', 'beat', 'half', 'quarter'] as SnapResolution[]) {
      const a = snap(r, 20, res);
      assert.ok(snap(r, a, res, { after: a }) > a + 1e-6, res);
      assert.ok(snap(r, a, res, { before: a }) < a - 1e-6, res);
    }
  });

  it('is idempotent at every resolution', () => {
    for (const g of [constant(), ramp()]) {
      for (const res of ['bar', 'beat', 'half', 'quarter'] as SnapResolution[]) {
        const s = snap(g, 7.77, res);
        close(snap(g, s, res), s, 9);
      }
    }
  });
});

describe('beatEvents', () => {
  it('lists beats in a half-open range with accents on beat 1', () => {
    const g = constant(); // beats at 0.25 + 0.5k
    const ev = beatEvents(g, 0.25, 2.25); // includes the beat at t0, excludes the one at t1
    assert.deepEqual(ev.map((e) => e.time), [0.25, 0.75, 1.25, 1.75]);
    assert.deepEqual(ev.map((e) => e.accent), [true, false, false, false]);
    assert.deepEqual(beatEvents(g, 2.25, 2.25), []);
    assert.deepEqual(beatEvents(g, 0.3, 0.7), []);
  });

  it('includes extrapolated beats with correct accents', () => {
    const g = constant();
    const ev = beatEvents(g, -2.1, -0.2); // beats at −1.75, −1.25, −0.75, −0.25
    assert.equal(ev.length, 4);
    close(ev[0].time, -1.75, 9);
    assert.deepEqual(ev.map((e) => e.accent), [true, false, false, false]);
    const late = beatEvents(g, 12.1, 13.3);
    assert.deepEqual(late.map((e) => e.time.toFixed(2)), ['12.25', '12.75', '13.25']);
    assert.deepEqual(late.map((e) => e.accent), [true, false, false]); // beat index 24 → bar 7 beat 1
  });

  it('concatenates seamlessly over adjacent ranges', () => {
    const g = ramp();
    const all = beatEvents(g, 5, 40);
    const parts = [...beatEvents(g, 5, 17.3), ...beatEvents(g, 17.3, 40)];
    assert.deepEqual(parts, all);
  });
});

describe('gridLines', () => {
  const g = fromManual({ bpm: 120, offset: 0 }, sig44, 60); // beats every 0.5 s, bars every 2 s
  const kinds = (l: { kind: string }[]) => l.map((x) => x.kind[0]).join('');
  const bars = (l: GridLine[]) => l.filter((x) => x.kind === 'bar').map((x) => x.bar);

  it('draws subdivisions, beats and bars when zoomed in', () => {
    // 0.5 s/beat at 100 px/beat: 5 ms/px → quarters (25 px)
    const l = gridLines(g, 0, 2, 0.005);
    assert.equal(l.filter((x) => x.kind === 'bar').length, 2); // 0 and 2
    assert.equal(l.filter((x) => x.kind === 'beat').length, 3);
    assert.equal(l.filter((x) => x.kind === 'sub').length, 3 * 4);
    assert.deepEqual(l.filter((x) => x.kind === 'bar').map((x) => x.bar), [1, 2]);
    assert.equal(l[0].time, 0);
    for (let i = 1; i < l.length; i++) assert.ok(l[i].time >= l[i - 1].time);
  });

  it('uses halves when ½ beat is ≥ 12 px but ¼ is not', () => {
    const l = gridLines(g, 0, 1, 0.5 / 30); // 30 px/beat: ½ = 15 px, ¼ = 7.5 px
    assert.equal(kinds(l), 'bsbsb');
    assert.equal(l.filter((x) => x.kind === 'sub').length, 2);
    close(l[1].time, 0.25, 9);
  });

  it('drops subdivisions when ½ beat is under 12 px', () => {
    const l = gridLines(g, 0, 4, 0.5 / 20); // 20 px/beat
    assert.equal(l.filter((x) => x.kind === 'sub').length, 0);
    assert.equal(l.filter((x) => x.kind === 'beat').length, 6);
  });

  it('drops beat lines when spaced under 4 px but keeps bars', () => {
    const l = gridLines(g, 0, 20, 0.5 / 3.1); // 3.1 px/beat, 12.4 px/bar → every 2nd bar
    assert.equal(l.filter((x) => x.kind === 'beat').length, 0);
    assert.deepEqual(bars(l), [1, 3, 5, 7, 9, 11]);
  });

  it('draws a thinned-out bar as a beat line while beats are ≥ 4 px', () => {
    const l = gridLines(g, 0, 8, 2 / 23); // 5.75 px/beat, 23 px/bar → every other bar
    assert.deepEqual(bars(l), [1, 3, 5]);
    assert.ok(l.some((x) => x.kind === 'beat' && Math.abs(x.time - 2) < 1e-9)); // bar 2's beat 1
    assert.equal(l.filter((x) => x.kind === 'beat').length, 17 - 3); // every beat in [0, 8] but the 3 bars
  });

  it('thins bars to every 2ⁿ-th, counted from bar 1', () => {
    // 4 beats × 0.5 s; 1 px = 0.5 s → 4 px/bar → n = 3 (32 px)
    const l = gridLines(g, 0, 60, 0.5);
    assert.ok(l.every((x) => x.kind === 'bar'));
    assert.deepEqual(bars(l).slice(0, 4), [1, 9, 17, 25]);
    // 25 px/bar keeps every bar; 23 px/bar thins to every other one
    assert.deepEqual(bars(gridLines(g, 0, 8, 2 / 25)), [1, 2, 3, 4, 5]);
    assert.deepEqual(bars(gridLines(g, 0, 8, 2 / 23)), [1, 3, 5]);
  });

  it('keeps bar numbers aligned when the view starts mid-track and for bars before bar 1', () => {
    const l = gridLines(g, 10.1, 30, 0.25); // 8 px/bar → every 4th bar
    assert.deepEqual(bars(l), [9, 13]);
    const early = gridLines(fromManual({ bpm: 120, offset: 6 }, sig44, 60), 0, 6, 0.5 / 4); // 16 px/bar → every 2nd
    assert.deepEqual(bars(early), [-1, 1]);
  });

  it('thins by local spacing on a drifting grid and stays within the range', () => {
    const r = ramp();
    const l = gridLines(r, 10, 20, 0.03);
    assert.ok(l.every((x) => x.time >= 10 && x.time <= 20));
    assert.ok(bars(l).includes(8));
    assert.ok(l.every((x) => x.kind !== 'sub')); // ~19 px/beat
    assert.deepEqual(gridLines(r, 10, 10, 0).length, 0);
  });
});
