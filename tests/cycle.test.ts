import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GrainCore } from '../src/bandsaw/audio/grain-core.ts';
import { ScrubCore } from '../src/bandsaw/audio/scrub-core.ts';
import { CycleFinder, cycleAnchor } from '../src/bandsaw/dsp/cycle.ts';
import { whiteNoise } from './tempo-fixtures.ts';

const SR = 44100;
const L = 2205; // 50 ms grains

const sine = (n: number, hz: number, amp = 0.5, decay = 0) =>
  Float32Array.from({ length: n }, (_, i) => amp * Math.exp(-decay * i / SR) * Math.sin((2 * Math.PI * hz * i) / SR));

/** Renders `n` samples in blocks of `block`, calling `onBlock(blockIndex)` before each. */
function render(core: { process(out: Float32Array): void }, n: number, block = 128, onBlock?: (b: number) => void): Float32Array {
  const out = new Float32Array(n);
  for (let o = 0, b = 0; o < n; o += block, b++) {
    onBlock?.(b);
    core.process(out.subarray(o, Math.min(o + block, n)));
  }
  return out;
}

function maxJump(x: Float32Array): number {
  let m = 0;
  for (let i = 1; i < x.length; i++) m = Math.max(m, Math.abs(x[i] - x[i - 1]));
  return m;
}

/** Frequency from the rising zero crossings (linearly interpolated) of x. */
function zeroCrossingHz(x: Float32Array): number {
  const at: number[] = [];
  for (let i = 1; i < x.length; i++) if (x[i - 1] < 0 && x[i] >= 0) at.push(i - 1 + x[i - 1] / (x[i - 1] - x[i]));
  return (SR * (at.length - 1)) / (at.at(-1)! - at[0]);
}

const cents = (hz: number, ref: number) => 1200 * Math.log2(hz / ref);

function make(src: Float32Array, center: number): ScrubCore {
  const core = new ScrubCore(SR);
  core.setSource(src);
  core.setGrainLength(L);
  core.setPosition(center);
  return core;
}

/** A cycle of `hz` anchored near `center` (samples). */
const cycle = (src: Float32Array, center: number, hz: number) => ({ start: cycleAnchor(src, center, SR / hz), period: SR / hz });

describe('ScrubCore', () => {
  it('is exactly the GrainCore without a cycle', () => {
    const src = sine(SR, 440);
    const grain = new GrainCore(SR);
    grain.setSource(src);
    grain.setGrainLength(L);
    const scrub = make(src, 0);
    scrub.setCycle(null);
    const script = (core: GrainCore | ScrubCore) => (b: number) => {
      if (b === 0) core.setPosition(10000), core.setActive(true);
      if (b > 10 && b < 30) core.setPosition(10000 + b * 97);
      if (b === 40) core.setActive(false);
    };
    assert.deepEqual(render(scrub, 80 * 128, 128, script(scrub)), render(grain, 80 * 128, 128, script(grain)));
    assert.equal(scrub.idle, true);
  });

  for (const hz of [440, 41.2]) {
    it(`loops exactly one fractional period: ${hz} Hz within 0.01¢ at the source's level`, () => {
      const src = sine(SR * 2, hz);
      const core = make(src, SR);
      core.setCycle(cycle(src, SR, hz));
      core.setActive(true);
      const out = render(core, SR).subarray(Math.round(0.01 * SR));
      assert.ok(Math.abs(cents(zeroCrossingHz(out), hz)) < 0.01, `${zeroCrossingHz(out)} Hz`);
      const rms = Math.sqrt(out.reduce((s, v) => s + v * v, 0) / out.length);
      assert.ok(Math.abs(rms / (0.5 / Math.SQRT2) - 1) < 0.01, `rms ${rms}`);
      assert.ok(maxJump(out) < 1.05 * (2 * Math.PI * hz * 0.5) / SR);
    });
  }

  it('repeats with the loop period, not the source period (detuned source, harmonics)', () => {
    // 441 Hz with harmonics, looped as if it were 437.3 Hz: the output must be periodic at 437.3 Hz.
    const src = Float32Array.from({ length: SR }, (_, i) => 0.4 * Math.sin((2 * Math.PI * 441 * i) / SR) + 0.1 * Math.sin((4 * Math.PI * 441 * i) / SR + 1));
    const core = make(src, 20000);
    core.setCycle({ start: 20000.37, period: SR / 437.3 });
    core.setActive(true);
    const out = render(core, SR);
    const P = SR / 437.3;
    // exactly periodic: out[i + P] (interpolated) equals out[i]
    for (let i = 2000; i < 2400; i++) {
      const j = i + 7 * P;
      const k = Math.floor(j);
      const y = out[k] + (j - k) * (out[k + 1] - out[k]);
      assert.ok(Math.abs(y - out[i]) < 2e-3, `${i}: ${out[i]} vs ${y}`);
    }
    assert.ok(Math.abs(cents(zeroCrossingHz(out.subarray(1000)), 437.3)) < 0.05);
  });

  it('hides the seam of a decaying note', () => {
    const hz = 220;
    const src = sine(SR, hz, 0.8, 20); // -20 dB in ~115 ms: a period's start and end differ by ~9%
    const core = make(src, 4000);
    core.setCycle(cycle(src, 4000, hz));
    core.setActive(true);
    const out = render(core, SR / 2).subarray(1000);
    const slope = (2 * Math.PI * hz * Math.max(...out)) / SR;
    assert.ok(maxJump(out) < 1.1 * slope, `${maxJump(out)} vs ${slope}`);
  });

  it('crossfades cycle changes, fallbacks and start/stop without clicks', () => {
    const hz = 440;
    const src = sine(SR * 3, hz);
    const slope = (2 * Math.PI * hz * 0.5) / SR;
    const core = make(src, 20000);
    core.setCycle(cycle(src, 20000, hz));
    core.setActive(true);
    const out = render(core, 400 * 128, 128, (b) => {
      if (b >= 10 && b < 60) core.setPosition(20000 + b * 151), core.setCycle(cycle(src, 20000 + b * 151, hz)); // continuous scrub
      if (b >= 60 && b < 90) core.setCycle({ start: 30000 + b * 37.3, period: SR / hz }); // unaligned anchors
      if (b === 100) core.setCycle(null); // fall back to the grain
      if (b === 140) core.setCycle(cycle(src, 50000, hz)); // and back
      if (b === 160) core.setCycle({ start: 60000.5, period: SR / 300 }); // another pitch
      if (b === 200) core.setActive(false);
      if (b === 300) core.setActive(true); // restart from silence, in Cycle mode
      if (b === 350) core.setActive(false);
    });
    assert.ok(maxJump(out) < 1.5 * slope, `${maxJump(out)} vs ${slope}`);
    assert.ok(Math.abs(out[0]) < 1e-3); // fades in from the anchor's zero crossing
    assert.equal(core.idle, true);
    assert.equal(out.at(-1), 0);
  });

  it('stops within the crossfade, then reaches exact silence once the grains finish', () => {
    const src = sine(SR, 440);
    const core = make(src, 20000);
    core.setCycle(cycle(src, 20000, 440));
    core.setActive(true);
    render(core, 4096);
    core.setActive(false);
    const out = render(core, 512);
    assert.equal(out[511], 0); // 8 ms = 353 samples
    render(core, L);
    assert.equal(core.idle, true);
  });

  it('makes a new cycle audible within one render quantum', () => {
    const src = new Float32Array(SR);
    src.set(sine(10000, 440, 0.2));
    src.set(sine(SR - 20000, 440, 0.8), 20000);
    const core = make(src, 5000);
    core.setCycle(cycle(src, 5000, 440));
    core.setActive(true);
    render(core, 4096);
    core.setCycle(cycle(src, 30000, 440));
    const out = render(core, 128 * 4);
    assert.ok(Math.max(...out.subarray(64, 128)) > 0.2 + 0.02);
    assert.ok(Math.max(...out.subarray(384)) > 0.75);
  });

  it('coalesces a flood of changes within one block and ignores repeats', () => {
    const src = sine(SR * 2, 440);
    const P = SR / 440;
    const run = (flood: boolean) => {
      const core = make(src, 20000);
      core.setCycle({ start: 20000.25, period: P });
      core.setActive(true);
      return render(core, 200 * 128, 128, (b) => {
        if (b < 10 || b >= 100) return;
        if (flood) for (let k = 0; k < 50; k++) core.setCycle({ start: 20000 + b * 300 + k, period: P });
        core.setCycle({ start: 20000.25 + b * 300, period: P });
        if (flood) core.setCycle({ start: 20000.25 + b * 300 + 0.2, period: P * (1 + 5e-5) }); // repeat: ignored
      });
    };
    const flooded = run(true);
    assert.deepEqual(flooded, run(false));
    assert.ok(maxJump(flooded) < 1.5 * (2 * Math.PI * 440 * 0.5) / SR);
  });

  it('is independent of block size', () => {
    const src = sine(SR, 330);
    const run = (block: number) => {
      const core = make(src, 12345);
      core.setCycle(cycle(src, 12345, 330));
      core.setActive(true);
      return render(core, 5000, block);
    };
    const ref = run(128);
    for (const block of [1, 7, 129, 5000]) assert.deepEqual(run(block), ref);
  });

  it('zero-pads cycles at the buffer edges', () => {
    const src = sine(1000, 440);
    for (const start of [-50.5, 0, 950.25, 2000]) {
      const core = make(src, 500);
      core.setCycle({ start, period: SR / 440 });
      core.setActive(true);
      const out = render(core, 4000);
      assert.equal(out.every(Number.isFinite), true);
      assert.ok(Math.max(...out.map(Math.abs)) <= 0.55);
    }
  });
});

describe('CycleFinder', () => {
  /** 1 s of `hz` with harmonics at 1/k amplitude (k <= 6). */
  const rich = (hz: number) =>
    Float32Array.from({ length: SR }, (_, i) => {
      let sum = 0;
      for (let k = 1; k <= 6; k++) sum += Math.sin((2 * Math.PI * hz * k * i) / SR + k) / k;
      return 0.3 * sum;
    });

  for (const [name, hz, src] of [['440 Hz sine', 440, sine(SR, 440)], ['41.2 Hz harmonic', 41.2, rich(41.2)], ['196 Hz harmonic', 196, rich(196)]] as const) {
    it(`finds one period around the position, anchored at a rising zero crossing of the fundamental: ${name}`, () => {
      const finder = new CycleFinder(src, SR);
      const P = SR / hz;
      let first = NaN;
      for (const t of [0.4, 0.4031, 0.4077, 0.42, 0.5, 0.6111]) {
        const c = finder.find(t)!;
        assert.ok(c, `cycle at ${t}`);
        const start = c.start * SR;
        assert.ok(Math.abs(cents(c.period * SR, P)) < 0.5, `period ${c.period * SR} vs ${P}`);
        assert.ok(start <= t * SR + 1e-6 && t * SR < start + c.period * SR, 'contains the position');
        // nearby positions give anchors whole periods apart, so successive loops are in phase
        if (Number.isNaN(first)) first = start;
        const turns = (start - first) / P;
        assert.ok(Math.abs(turns - Math.round(turns)) < 0.01, `${turns} periods from the first anchor`);
        if (name === '440 Hz sine') {
          const i = Math.floor(start);
          assert.ok(src[i] <= 1e-3 && src[i + 1] >= -1e-3 && src[i + 1] > src[i], `rising zero crossing at ${start}`);
        }
      }
    });
  }

  it('finds nothing in noise or silence', () => {
    assert.equal(new CycleFinder(whiteNoise(1, 0.3), SR).find(0.5), null);
    assert.equal(new CycleFinder(new Float32Array(SR), SR).find(0.5), null);
  });

  it('keeps the loop, its seam read and its interpolation inside the buffer at either end', () => {
    const src = sine(SR / 2, 100); // non-zero at sample 0, so a loop reaching before it would step
    const finder = new CycleFinder(src, SR);
    const P = SR / 100;
    const seam = 0.005 * SR;
    for (const t of [0, 0.002, 0.004, 0.25, 0.4996, 0.4999]) {
      const c = finder.find(t)!;
      assert.ok(c, `cycle at ${t}`);
      assert.ok(c.start * SR - seam - 2 >= 0 && c.start * SR + c.period * SR + 2 <= src.length, `loop ${c.start * SR} at ${t}`);
      assert.ok(Math.abs(cents(c.period * SR, P)) < 2, 'period from the edge-truncated window'); // looser than mid-file
    }
    const a = finder.find(0.003)!.start * SR;
    const b = finder.find(0.003 + 3 * P / SR)!.start * SR;
    assert.ok(Math.abs((b - a) / P - Math.round((b - a) / P)) < 0.01, 'still whole periods apart');
    const c = finder.find(0.002)!;
    const core = make(src, 0.002 * SR);
    core.setCycle({ start: c.start * SR, period: c.period * SR });
    core.setActive(true);
    assert.ok(maxJump(render(core, SR / 2).subarray(2000)) < 0.05, 'no step at the seam or the edge');
  });

  it('falls back to null when no whole-period shift fits', () => {
    assert.equal(new CycleFinder(sine(700, 100), SR).find(0.008), null); // period 441 + seam + margins > 700 samples
  });

  for (const hz of [440, 41.2]) {
    it(`loops at the detected pitch end to end: ${hz} Hz`, () => {
      const src = hz === 440 ? sine(SR * 2, hz) : rich(hz);
      const c = new CycleFinder(src, SR).find(0.5)!;
      const core = make(src, SR / 2);
      core.setCycle({ start: c.start * SR, period: c.period * SR });
      core.setActive(true);
      const out = render(core, SR).subarray(1000);
      const got = hz === 440 ? zeroCrossingHz(out) : SR / (c.period * SR); // the harmonic one has several crossings per period
      assert.ok(Math.abs(cents(got, hz)) < 0.5, `${got} Hz vs ${hz}: ${cents(got, hz).toFixed(4)}¢`);
      assert.ok(Math.abs(cents(1 / c.period, hz)) < 0.5);
    });
  }
});
