import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import { close } from './close.ts';
import type { Timeline } from '../src/bandsaw/audio/engine.ts';
import { clickTimes, Metronome } from '../src/bandsaw/audio/metronome.ts';
import type { BeatSource } from '../src/bandsaw/tempo/types.ts';

/** A beat every `period` seconds from 0, with beat 1 of each `bar` accented. */
const grid = (period: number, bar = 4): BeatSource => (t0, t1) => {
  const out = [];
  for (let i = Math.max(Math.ceil(t0 / period - 1e-9), 0); i * period < t1 - 1e-9; i++) out.push({ time: i * period, accent: i % bar === 0 });
  return out;
};

const timeline = (over: Partial<Timeline> = {}): Timeline => ({
  playing: true, anchorTime: 0, anchorPos: 0, rate: 1, loop: null, duration: 100, ...over,
});

const ats = (tl: Timeline, period: number, from: number, to: number) => clickTimes(tl, grid(period), from, to).map((c) => c.at);

function closeAll(actual: number[], expected: number[]) {
  assert.equal(actual.length, expected.length, `${actual} vs ${expected}`);
  actual.forEach((a, i) => close(a, expected[i], 9));
}

describe('clickTimes', () => {
  it('maps beats to context time at rates 1, 0.5 and 0.25', () => {
    closeAll(ats(timeline(), 0.5, 0, 2), [0, 0.5, 1, 1.5]);
    closeAll(ats(timeline({ rate: 0.5 }), 0.5, 0, 2), [0, 1]);
    closeAll(ats(timeline({ rate: 0.5 }), 0.5, 0, 3), [0, 1, 2]);
    closeAll(ats(timeline({ rate: 0.25 }), 0.5, 0, 5), [0, 2, 4]);
  });

  it('flags the accent on beat 1 of each bar', () => {
    const c = clickTimes(timeline(), grid(0.5, 2), 0, 2);
    assert.deepEqual(c.map((x) => x.accent), [true, false, true, false]);
  });

  it('honours anchorPos and anchorTime', () => {
    // Position 1.25 is heard at context time 10: beats at 1.5, 2, 2.5 → 10.25, 10.75, 11.25.
    const tl = timeline({ anchorTime: 10, anchorPos: 1.25 });
    closeAll(ats(tl, 0.5, 10, 11.5), [10.25, 10.75, 11.25]);
    closeAll(ats(tl, 0.5, 10.5, 11), [10.75]);
    closeAll(ats({ ...tl, rate: 0.5 }, 0.5, 10, 12), [10.5, 11.5]);
  });

  it('uses half-open bounds', () => {
    closeAll(ats(timeline(), 0.5, 0.5, 1.5), [0.5, 1]);
    closeAll(ats(timeline(), 0.5, 0.25, 1), [0.5]);
    const parts = [ats(timeline(), 0.5, 0, 1), ats(timeline(), 0.5, 1, 2)].flat();
    closeAll(parts, ats(timeline(), 0.5, 0, 2));
  });

  it('is empty when not playing, or the window is empty', () => {
    assert.deepEqual(ats(timeline({ playing: false }), 0.5, 0, 5), []);
    assert.deepEqual(ats(timeline(), 0.5, 2, 2), []);
  });

  it('stops at the end of the track without a loop', () => {
    closeAll(ats(timeline({ duration: 2 }), 0.5, 0, 10), [0, 0.5, 1, 1.5]);
    closeAll(ats(timeline({ duration: 2, rate: 0.5 }), 0.5, 0, 10), [0, 1, 2, 3]);
    assert.deepEqual(ats(timeline({ duration: 2, anchorPos: 2 }), 0.5, 0, 10), []);
  });

  it('wraps from b to a inside a loop', () => {
    // Loop [1, 2.2) at rate 1: heard 0..1.2 is track 1..2.2, then it wraps (at context time 1.2).
    const tl = timeline({ anchorPos: 1, loop: { a: 1, b: 2.2 } });
    closeAll(ats(tl, 0.5, 0, 2), [0, 0.5, 1, 1.2, 1.7]);
  });

  it('wraps repeatedly when the window spans several loops', () => {
    const tl = timeline({ anchorPos: 0, loop: { a: 0, b: 1 } });
    closeAll(ats(tl, 0.5, 0, 3), [0, 0.5, 1, 1.5, 2, 2.5]);
    // Rate 0.5 and loop [1, 2): each pass takes 2 s; beats at 1 and 1.5 heard 0 and 1 s into each pass.
    const slow = timeline({ anchorTime: 5, anchorPos: 1.5, rate: 0.5, loop: { a: 1, b: 2 } });
    closeAll(ats(slow, 0.5, 5, 11), [5, 6, 7, 8, 9, 10]);
  });

  it('starts mid-loop and wraps, ignoring beats past b', () => {
    const tl = timeline({ anchorPos: 1.8, loop: { a: 1, b: 2 } });
    closeAll(ats(tl, 0.5, 0, 1.2), [0.2, 0.7]); // the beat at b = 2 is never heard
  });

  it('applies the window inside a later loop pass', () => {
    const tl = timeline({ loop: { a: 0, b: 1 } });
    closeAll(ats(tl, 0.5, 2.25, 3.25), [2.5, 3]);
  });

  it('skips whole loop passes before the window, however tiny the loop', () => {
    const loop = { a: 0, b: 0.01 };
    const [from, to] = [3600.0035, 3600.0335];
    // Anchored an hour ago, or at the start of the pass the window begins in: the same clicks.
    const old = ats(timeline({ loop }), 0.004, from, to);
    assert.ok(old.length >= 7, `${old.length} clicks`);
    closeAll(old, ats(timeline({ loop, anchorTime: 3600 }), 0.004, from, to));
    const t = performance.now();
    clickTimes(timeline({ loop }), grid(0.004), 1e5, 1e5 + 0.03); // 10 million passes elapsed
    assert.ok(performance.now() - t < 100, `${performance.now() - t} ms`);
  });
});

/** A just-enough AudioContext. */
function fakeContext() {
  const sources: { at: number; stopped: boolean; node: Record<string, unknown> }[] = [];
  const gain = { gain: { value: 1 }, connect: mock.fn() };
  const ctx = {
    currentTime: 0,
    sampleRate: 48000,
    createBuffer: (_c: number, length: number) => ({ length, getChannelData: () => new Float32Array(length) }),
    createGain: () => gain,
    createBufferSource: () => {
      const rec = { at: -1, stopped: false, node: {} as Record<string, unknown> };
      Object.assign(rec.node, {
        connect: () => {},
        disconnect: () => {},
        start: (at: number) => (rec.at = at),
        stop: () => (rec.stopped = true),
      });
      sources.push(rec);
      return rec.node;
    },
  };
  return { ctx, sources, gain };
}

describe('Metronome', () => {
  afterEach(() => mock.timers.reset());

  function setup(tl: Timeline) {
    mock.timers.enable({ apis: ['setInterval'] });
    const f = fakeContext();
    let current = tl;
    const metro = new Metronome(f.ctx as never, {} as never, () => current);
    return { ...f, metro, set: (t: Timeline) => (current = t) };
  }

  const advance = (s: ReturnType<typeof setup>, ms: number) => {
    for (let t = 0; t < ms; t += 25) {
      mock.timers.tick(25);
      s.ctx.currentTime += 0.025;
    }
  };

  it('schedules each click once, ahead of time, and defaults to level 0.5', () => {
    const s = setup(timeline());
    assert.equal(s.gain.gain.value, 0.5);
    s.metro.setSource(grid(0.1));
    assert.equal(s.sources.length, 2); // beats at 0 and 0.1 are inside 150 ms
    advance(s, 1000);
    const times = s.sources.map((x) => x.at);
    assert.equal(new Set(times).size, times.length);
    assert.ok(times.length >= 10);
    closeAll(times.slice(0, 5), [0, 0.1, 0.2, 0.3, 0.4]);
    assert.ok(times.every((t, i) => i === 0 || t > times[i - 1]));
  });

  it('skips clicks already in the past', () => {
    const s = setup(timeline());
    s.ctx.currentTime = 1.01;
    s.metro.setSource(grid(0.1));
    closeAll(s.sources.map((x) => x.at), [1.1]);
  });

  it('resync stops unplayed clicks and re-plans from the new timeline', () => {
    const s = setup(timeline());
    s.metro.setSource(grid(0.05));
    const before = s.sources.length;
    assert.equal(before, 3);
    s.set(timeline({ anchorTime: 0, anchorPos: 10, rate: 0.5 })); // seek: beats at 10, 10.05, … heard at 0, 0.1, …
    s.metro.resync();
    assert.deepEqual(s.sources.slice(0, before).map((x) => x.stopped), [false, true, true]); // the click at 0 is kept
    const fresh = s.sources.slice(before);
    assert.ok(fresh.length >= 1);
    closeAll([fresh[0].at], [0.1]); // the new beat at 0 coincides with the kept click: not doubled
  });

  it('lets an imminent click play through a resync without doubling it', () => {
    const s = setup(timeline());
    s.metro.setSource(grid(0.1)); // clicks at 0 and 0.1
    s.ctx.currentTime = 0.095;
    s.metro.resync(); // same timeline, e.g. a drag re-pushing the loop
    const at01 = s.sources.filter((x) => Math.abs(x.at - 0.1) < 1e-9);
    assert.equal(at01.length, 1);
    assert.equal(at01[0].stopped, false);
    s.set(timeline({ anchorTime: 0.095, anchorPos: 0.097 })); // re-anchored 2 ms off: beat 0.1 now heard at 0.098
    s.metro.resync();
    assert.equal(s.sources.filter((x) => Math.abs(x.at - 0.1) < 0.005 && !x.stopped).length, 1);
  });

  it('stops the timer when paused or the source is cleared', () => {
    const s = setup(timeline());
    s.metro.setSource(grid(0.05));
    s.metro.setSource(null);
    const n = s.sources.length;
    assert.ok(s.sources.every((x) => x.stopped || x.at <= 0));
    advance(s, 500);
    assert.equal(s.sources.length, n);
    s.metro.setSource(grid(0.05));
    s.set(timeline({ playing: false }));
    s.metro.resync();
    const m = s.sources.length;
    advance(s, 500);
    assert.equal(s.sources.length, m);
  });

  it('clamps the level to 0–1', () => {
    const s = setup(timeline());
    s.metro.setLevel(2);
    assert.equal(s.gain.gain.value, 1);
    s.metro.setLevel(-1);
    assert.equal(s.gain.gain.value, 0);
    s.metro.setLevel(0.25);
    assert.equal(s.gain.gain.value, 0.25);
  });
});
