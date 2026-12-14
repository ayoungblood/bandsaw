import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { close } from './close.ts';
import { alignToTap, TapTempo } from '../src/bandsaw/tempo/tap.ts';
import { beatTime, fromManual } from '../src/bandsaw/tempo/grid.ts';

/** Taps at the given track times, with real time = track time × `slow` (playback speed 1/slow). */
function run(tt: TapTempo, times: number[], slow = 1): (number | null)[] {
  return times.map((t) => tt.tap(t, t * 1000 * slow));
}

describe('TapTempo', () => {
  it('needs 4 taps, then reports the BPM', () => {
    const tt = new TapTempo();
    const out = run(tt, [0, 0.5, 1, 1.5, 2]);
    assert.deepEqual(out.slice(0, 3), [null, null, null]);
    close(out[3]!, 120, 9);
    close(out[4]!, 120, 9);
    assert.equal(tt.count, 5);
  });

  it('measures in track time, so playback speed does not matter', () => {
    const out = run(new TapTempo(), [0, 0.6, 1.2, 1.8], 2); // half speed: 1.2 s real gaps
    close(out[3]!, 100, 9);
  });

  it('ignores a single outlier interval via the median', () => {
    const out = run(new TapTempo(), [0, 0.5, 1, 1.5, 2.5, 3, 3.5]);
    close(out[6]!, 120, 9);
    close(out[4]!, 120, 9); // intervals .5 .5 .5 1 → median .5
  });

  it('averages the middle two for an even number of intervals', () => {
    const r = run(new TapTempo(), [0, 0.5, 1.5, 2.5, 3]); // intervals .5 1 1 .5 → (0.5+1)/2
    close(r[4]!, 60 / 0.75, 9);
  });

  it('uses only the last 8 taps (7 intervals)', () => {
    const times = [0, 1, 2, 3, 4, 5, 6, 6.5, 7, 7.5, 8, 8.5];
    const out = run(new TapTempo(), times);
    close(out[times.length - 1]!, 120, 9); // last 7 intervals: 1 1 .5 .5 .5 .5 .5
    close(out[6]!, 60, 9);
  });

  it('starts a new run after a real-time gap over 2 s', () => {
    const tt = new TapTempo();
    run(tt, [0, 0.5, 1, 1.5]);
    assert.equal(tt.tap(2, 1500 + 2001), null);
    assert.equal(tt.count, 1);
    assert.equal(tt.tap(2.5, 3501 + 500), null);
    assert.equal(tt.count, 2);
  });

  it('keeps the run at exactly a 2 s gap', () => {
    const tt = new TapTempo();
    run(tt, [0, 0.5, 1]);
    assert.ok(tt.tap(1.5, 1000 + 2000) !== null);
    assert.equal(tt.count, 4);
  });

  it('starts a new run when track time does not increase', () => {
    const tt = new TapTempo();
    run(tt, [10, 10.5, 11, 11.5]);
    assert.equal(tt.tap(3, 2000), null); // seek back
    assert.equal(tt.count, 1);
    run(tt, [3.5, 4]);
    assert.equal(tt.tap(4, 3000), null); // same time (loop wrap)
    assert.equal(tt.count, 1);
  });

  it('keeps the first tap of a later run (regression: reset swapped the array mid-tap)', () => {
    const taps = [20, 20.4, 20.8, 21.6]; // intervals .4 .4 .8 → 150 BPM
    const fresh = run(new TapTempo(), taps).at(-1)!;
    close(fresh, 150, 9);
    const tt = new TapTempo();
    run(tt, [0, 0.5, 1, 1.5]);
    const later = taps.map((t) => tt.tap(t, 10000 + t * 1000)); // > 2 s gap starts a new run
    close(later.at(-1)!, 150, 9);
    assert.equal(tt.count, 4);
  });

  it('reset clears the run', () => {
    const tt = new TapTempo();
    run(tt, [0, 0.5, 1]);
    tt.reset();
    assert.equal(tt.count, 0);
    assert.equal(tt.tap(1.5, 1500), null);
    assert.equal(tt.count, 1);
  });
});

describe('alignToTap', () => {
  const m = { bpm: 120, offset: 0.1 };

  it('moves the nearest beat onto the tap', () => {
    const a = alignToTap(m, 1.17); // beats at 0.1, 0.6, 1.1, … → nearest 1.1
    close(a.offset, 0.17, 9);
    assert.equal(a.bpm, 120);
    const g = fromManual(a, { beatsPerBar: 4, unit: 4 }, 10);
    close(beatTime(g, g.downbeat + 2), 1.17, 9);
  });

  it('shifts by less than half a beat in either direction', () => {
    for (const tap of [0.1, 0.34, 0.36, 0.84, 5.55, -1.3, 100.07]) {
      const a = alignToTap(m, tap);
      assert.ok(Math.abs(a.offset - m.offset) <= 0.25 + 1e-9, `${tap}: ${a.offset}`);
      const k = (tap - a.offset) / 0.5;
      close(k, Math.round(k), 9);
    }
    close(alignToTap(m, 0.34).offset, 0.34, 9); // nearest beat is 0.1
    close(alignToTap(m, 0.36).offset, -0.14, 9); // nearest beat is 0.6 → offset 0.1 − 0.24
  });

  it('leaves an aligned tempo unchanged', () => {
    close(alignToTap(m, 3.1).offset, 0.1, 9);
  });
});
