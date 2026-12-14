import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { close } from './close.ts';
import { SR, click, grid, rng } from './tempo-fixtures.ts';
import { autoGrid, chooseDownbeat } from '../src/bandsaw/tempo/downbeat.ts';
import { detectTempo } from '../src/bandsaw/tempo/track.ts';
import type { AutoResult } from '../src/bandsaw/tempo/types.ts';

function auto(pulses: number[], accent: number[]): AutoResult {
  const result = { pulses: Float64Array.from(pulses), accent: Float32Array.from(accent) };
  return { ...result, bpm: 120, confidence: 1, lowConfidence: false };
}

describe('chooseDownbeat', () => {
  it('picks the phase with the highest mean accent', () => {
    assert.equal(chooseDownbeat([1, 1, 3, 1, 1, 1, 3, 1, 1], 4), 2);
    assert.equal(chooseDownbeat([1, 2, 1, 1, 2, 1], 3), 1);
    assert.equal(chooseDownbeat([5, 1, 1, 1, 1, 1, 1], 3), 0);
  });

  it('handles one beat per bar and short or empty input', () => {
    assert.equal(chooseDownbeat([1, 2, 3], 1), 0);
    assert.equal(chooseDownbeat([1, 3], 4), 1);
    assert.equal(chooseDownbeat([], 4), 0);
  });
});

describe('autoGrid', () => {
  it('uses pulses as beats in simple meters', () => {
    const g = autoGrid(auto([0.5, 1, 1.5, 2, 2.5], [1, 3, 1, 3, 1]), { beatsPerBar: 2, unit: 4 });
    assert.deepEqual(Array.from(g.beats), [0.5, 1, 1.5, 2, 2.5]);
    assert.deepEqual([g.beatsPerBar, g.unit, g.downbeat], [2, 4, 1]);
  });

  it('splits compound pulses into three eighths', () => {
    const g = autoGrid(auto([1, 1.6, 2.4, 3], [3, 1, 3, 1]), { beatsPerBar: 6, unit: 8 });
    const want = [1, 1.2, 1.4, 1.6, 1.8667, 2.1333, 2.4, 2.6, 2.8, 3, 3.2, 3.4];
    assert.equal(g.beats.length, want.length);
    want.forEach((t, i) => close(g.beats[i], t, 3));
    assert.equal(g.downbeat, 0);
    assert.equal(autoGrid(auto([1, 1.6, 2.4, 3], [1, 3, 1, 3]), { beatsPerBar: 6, unit: 8 }).downbeat, 3);
  });

  it('treats only 6, 9 and 12 eighths as compound', () => {
    for (const [beatsPerBar, unit, per] of [[9, 8, 3], [12, 8, 3], [3, 8, 1], [6, 4, 1], [7, 8, 1]]) {
      assert.equal(autoGrid(auto([1, 2, 3], [1, 1, 1]), { beatsPerBar, unit }).beats.length, 3 * per);
    }
  });

  it('copes with zero or one pulse', () => {
    assert.equal(autoGrid(auto([], []), { beatsPerBar: 6, unit: 8 }).beats.length, 0);
    assert.deepEqual(Array.from(autoGrid(auto([2], [1]), { beatsPerBar: 6, unit: 8 }).beats), [2]);
  });
});

describe('downbeat from audio', () => {
  /** Pulse clicks with every `perBar`-th (from `phase`) accented, plus optional quiet clicks at ⅓ and ⅔ pulse. */
  function bars(bpm: number, perBar: number, phase: number, quiet = 0) {
    const times = grid(bpm, 0.25, 30);
    const mono = new Float32Array(30 * SR);
    const rand = rng(5);
    const downbeats = times.filter((_, i) => (i - phase) % perBar === 0);
    times.forEach((t, i) => {
      const accented = (i - phase) % perBar === 0;
      click(mono, t, accented ? 0.8 : 0.4, accented ? 80 : 0, rand);
      if (quiet) for (const f of [1 / 3, 2 / 3]) click(mono, t + (f * 60) / bpm, quiet, 0, rand);
    });
    return { mono, downbeats };
  }

  const near = (t: number, ts: number[]) => ts.some((d) => Math.abs(d - t) < 0.005);

  for (const [name, beatsPerBar, unit, phase] of [['3/4', 3, 4, 1], ['4/4', 4, 4, 2]] as const) {
    it(`finds the downbeat in ${name}`, () => {
      const { mono, downbeats } = bars(110, beatsPerBar, phase);
      const g = autoGrid(detectTempo(mono, SR), { beatsPerBar, unit });
      assert.ok(near(g.beats[g.downbeat], downbeats), `${g.beats[g.downbeat]}`);
    });
  }

  it('finds the downbeat in 6/8 with three beats per pulse', () => {
    const { mono, downbeats } = bars(80, 2, 1, 0.15); // dotted-quarter pulses with quiet eighths between
    const r = detectTempo(mono, SR);
    assert.ok(Math.abs(r.bpm - 80) < 1, `${r.bpm}`);
    const g = autoGrid(r, { beatsPerBar: 6, unit: 8 });
    assert.equal(g.beats.length, 3 * r.pulses.length);
    close(g.beats[1] - g.beats[0], 0.25, 2);
    assert.ok(near(g.beats[g.downbeat], downbeats), `${g.beats[g.downbeat]}`);
  });
});
