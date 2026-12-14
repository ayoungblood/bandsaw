import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { close } from './close.ts';
import { SR } from './tempo-fixtures.ts';
import { fitManual } from '../src/bandsaw/tempo/fit.ts';
import { detectTempo } from '../src/bandsaw/tempo/track.ts';
import type { AutoResult } from '../src/bandsaw/tempo/types.ts';
import { averageBpm, TempoStore } from '../src/bandsaw/tempo-state.ts';

const DURATION = 30;

/** An Auto result with pulses every 60/bpm s from `offset`, accented every 4th from the first. */
function result(bpm: number, count: number, offset = 0.2): AutoResult {
  const pulses = Float64Array.from({ length: count }, (_, i) => offset + (i * 60) / bpm);
  const accent = Float32Array.from({ length: count }, (_, i) => (i % 4 ? 0.2 : 1));
  return { pulses, accent, bpm, confidence: 0.9, lowConfidence: false };
}

/** A loaded store in Auto whose analysis resolved to `r`. */
async function auto(r: AutoResult | (() => AutoResult)): Promise<TempoStore> {
  const store = new TempoStore(async () => (typeof r === 'function' ? r() : r));
  store.load(new Float32Array(SR), SR, DURATION);
  store.setMode('auto');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(store.state.auto.status, 'done');
  return store;
}

describe('TempoStore: beatless Auto results', () => {
  it('gives no grid for a silent track (no fallback 120 BPM grid)', async () => {
    const silent = detectTempo(new Float32Array(5 * SR), SR);
    assert.ok(silent.pulses.length < 2);
    const store = await auto(silent);
    assert.equal(store.state.auto.grid, null);
    assert.equal(store.grid, null);
    store.correct('double');
    store.correct(1);
    store.editInManual();
    assert.equal(store.state.mode, 'auto');
    assert.equal(store.snap(1.234), 1.234);
  });

  it('treats a single pulse as no grid, in compound meters too', async () => {
    const store = await auto(result(120, 1));
    assert.equal(store.grid, null);
    store.setSig({ beatsPerBar: 6, unit: 8 });
    assert.equal(store.grid, null);
  });

  it('refuses ÷2 when it would leave fewer than two beats', async () => {
    const store = await auto(result(100, 2));
    store.correct('half');
    assert.equal(store.grid!.beats.length, 2);
    close(averageBpm(store.grid!), 100, 9);
  });

  it('refuses ×2/÷2 outside 20–300 BPM', async () => {
    const fast = await auto(result(160, 40));
    fast.correct('double');
    close(averageBpm(fast.grid!), 160, 9);
    const slow = await auto(result(30, 10));
    slow.correct('half');
    close(averageBpm(slow.grid!), 30, 9);
    slow.correct('double');
    close(averageBpm(slow.grid!), 60, 9);
  });
});

describe('TempoStore: corrections', () => {
  it('keeps ×2 across a compound signature change (the BPM range scales with the ×3 split)', async () => {
    const store = await auto(result(110, 40));
    store.correct('double');
    close(averageBpm(store.grid!), 220, 9);
    store.setSig({ beatsPerBar: 6, unit: 8 });
    close(averageBpm(store.grid!), 660, 6);
    store.setSig({ beatsPerBar: 4, unit: 4 });
    close(averageBpm(store.grid!), 220, 9);
  });

  it('pre-fills Manual from a compound Auto grid above 300 BPM without clamping', async () => {
    const store = await auto(result(120, 40));
    store.setSig({ beatsPerBar: 6, unit: 8 });
    store.setMode('manual');
    close(store.state.manual.bpm, 360, 6);
  });

  it('keeps shifts across a signature change', async () => {
    const store = await auto(result(110, 40));
    const d = store.grid!.downbeat;
    store.correct(1);
    store.setSig({ beatsPerBar: 3 });
    store.setSig({ beatsPerBar: 4 });
    assert.equal(store.grid!.downbeat, (d + 1) % 4);
  });

  it('×2 then ÷2 restores the detected grid, including the bar phase', async () => {
    const store = await auto(result(100, 40));
    store.correct(1);
    store.correct(1);
    store.correct(1);
    const before = store.grid!;
    store.correct('double');
    store.correct('half');
    assert.deepEqual(store.grid!.beats, before.beats);
    assert.equal(store.grid!.downbeat, before.downbeat);
  });
});

describe('TempoStore: Auto → Manual pre-fill', () => {
  it('pre-fills from the Auto grid while Manual is untouched', async () => {
    const store = await auto(result(100, 40));
    const fit = fitManual(store.state.auto.grid!);
    store.setMode('manual');
    close(store.state.manual.bpm, 100, 9);
    close(store.state.manual.offset, fit.offset, 9);
    store.setMode('auto');
    store.correct('double');
    store.setMode('manual'); // still untouched by the user: follows the corrected grid
    close(store.state.manual.bpm, 200, 9);
  });

  it('clamps the pre-filled BPM', async () => {
    const store = await auto(result(15, 10));
    store.setMode('manual');
    assert.equal(store.state.manual.bpm, 20);
  });

  it('keeps edited Manual values, but Edit in Manual always pre-fills', async () => {
    const store = await auto(result(100, 40));
    store.setMode('manual');
    store.setManual({ bpm: 87 });
    store.setMode('auto');
    store.setMode('manual');
    assert.equal(store.state.manual.bpm, 87);
    store.setMode('auto');
    store.editInManual();
    close(store.state.manual.bpm, 100, 9);
  });

  it('does not pre-fill from Off, or without an Auto grid', async () => {
    const store = await auto(result(100, 40));
    store.setMode('off');
    store.setMode('manual');
    assert.equal(store.state.manual.bpm, 120);
    const none = await auto(result(100, 1));
    none.setMode('manual');
    assert.equal(none.state.manual.bpm, 120);
  });

  it('a new file resets the edited flag', async () => {
    const store = await auto(result(100, 40));
    store.setMode('manual');
    store.setManual({ bpm: 87 });
    store.setMode('auto');
    store.load(new Float32Array(SR), SR, DURATION); // the fake analysis returns the same result
    await new Promise((resolve) => setImmediate(resolve));
    store.setMode('manual');
    close(store.state.manual.bpm, 100, 9);
  });
});

describe('TempoStore: chords setting', () => {
  it('defaults on, toggles without regridding, and is kept across loads', () => {
    const store = new TempoStore(async () => result(120, 10));
    store.load(new Float32Array(SR), SR, DURATION);
    store.setMode('manual');
    const grid = store.grid;
    assert.equal(store.state.chords, true);
    store.setChords(false);
    assert.equal(store.state.chords, false);
    assert.equal(store.grid, grid);
    store.load(new Float32Array(SR), SR, DURATION);
    assert.equal(store.state.chords, false);
  });
});
