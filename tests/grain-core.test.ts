import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { close } from './close.ts';
import { GrainCore } from '../src/bandsaw/audio/grain-core.ts';

const SR = 44100;
const L = 2205; // 50 ms

const constant = (n: number, v = 0.5) => new Float32Array(n).fill(v);
const sine = (n: number, hz = 440) => Float32Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * hz * i) / SR));

/** Renders `n` samples in blocks of `block`, calling `onBlock(blockIndex)` before each. */
function render(core: GrainCore, n: number, block = 128, onBlock?: (b: number) => void): Float32Array {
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

function make(src: Float32Array, center = src.length / 2): GrainCore {
  const core = new GrainCore(SR);
  core.setSource(src);
  core.setGrainLength(L);
  core.setPosition(center);
  return core;
}

describe('GrainCore', () => {
  it('is idle and silent before starting', () => {
    const core = make(constant(SR));
    assert.equal(core.idle, true);
    assert.equal(render(core, 512).every((v) => v === 0), true);
  });

  it('has unity steady-state gain on a constant source', () => {
    const core = make(constant(SR));
    core.setActive(true);
    const out = render(core, 4 * L);
    for (let i = L; i < out.length; i++) close(out[i], 0.5, 9);
  });

  it('fades in from zero without a jump on a constant source', () => {
    const core = make(constant(SR));
    core.setActive(true);
    const out = render(core, 2 * L);
    assert.equal(out[0], 0);
    assert.ok(maxJump(out) < 0.5 * (Math.PI / (L / 2)) * 1.5);
  });

  it('has unity steady-state gain on a sine', () => {
    // period 441 divides the hop (882), so every grain is the same sinusoid and the sum must equal the source
    const src = sine(SR, SR / 441);
    const core = make(src, 20000);
    core.setGrainLength(1764);
    core.setActive(true);
    const out = render(core, 8 * 1764);
    for (let i = 1764; i < out.length; i++) close(out[i], src[20000 - 882 + i], 6);
  });

  it('has no discontinuities on a sine across start, moves and stop', () => {
    const src = sine(SR * 2);
    const slope = 2 * Math.PI * 440 / SR;
    const core = make(src, 20000);
    core.setActive(true);
    const out = render(core, 60 * 128, 128, (b) => {
      if (b === 5) core.setPosition(30000);
      if (b === 6) core.setPosition(30500); // consecutive blocks
      if (b >= 10 && b < 30) core.setPosition(30500 + b * 137); // continuous scrub
      if (b === 40) core.setActive(false);
    });
    assert.ok(maxJump(out) < 2 * slope);
    assert.equal(core.idle, true);
  });

  it('coalesces several moves within one block', () => {
    const core = make(constant(SR));
    core.setActive(true);
    render(core, 4 * L);
    const out = render(core, 512, 512, () => {
      for (let i = 0; i < 100; i++) core.setPosition(1000 + i * 10);
    });
    for (const v of out) close(v, 0.5, 9);
  });

  it('makes a position change audible within one render quantum', () => {
    const src = new Float32Array(SR);
    src.fill(0.2, 0, 20000);
    src.fill(0.8, 20000);
    const core = make(src, 10000);
    core.setActive(true);
    render(core, 3 * L);
    core.setPosition(30000);
    const out = render(core, 128);
    // the new grain starts fading in at sample 0; by 128 samples it's already contributing
    assert.ok(out[127] > 0.2 + 1e-3);
    close(out[0], 0.2, 3);
  });

  it('stops: becomes idle within one grain length and decays to exactly 0', () => {
    const core = make(sine(SR));
    core.setActive(true);
    render(core, 3 * L);
    core.setActive(false);
    assert.equal(core.idle, false);
    const out = render(core, L);
    assert.equal(core.idle, true);
    assert.equal(out[out.length - 1], 0);
    assert.equal(render(core, 256).every((v) => v === 0), true);
  });

  it('does not click on stop with a constant source', () => {
    const core = make(constant(SR));
    core.setActive(true);
    render(core, 3 * L);
    core.setActive(false);
    const out = render(core, L + 128);
    assert.ok(maxJump(out) < 0.5 * (Math.PI / (L / 2)) * 1.5);
  });

  it('zero-pads at the buffer edges', () => {
    const src = constant(1000);
    for (const pos of [0, 500, 999, 5000, -300]) {
      const core = make(src, pos);
      core.setActive(true);
      const out = render(core, 3 * L);
      assert.equal(out.every(Number.isFinite), true);
      assert.ok(Math.max(...out) <= 0.5 + 1e-9);
    }
    // at position 0 the first half of each grain is outside the buffer
    const core = make(src, 0);
    core.setActive(true);
    const out = render(core, 3 * L);
    assert.equal(out[550], 0); // only the first grain, whose start is outside the buffer
    const mid = 1102 + 550; // second grain's start is outside the buffer, first grain's isn't
    assert.ok(out[mid] > 0);
    assert.ok(out[mid] < 0.5);
  });

  it('runs with an empty source', () => {
    const core = make(new Float32Array(0));
    core.setActive(true);
    assert.equal(render(core, 1000).every((v) => v === 0), true);
  });

  it('applies a grain length change to new grains only', () => {
    const core = make(constant(SR));
    core.setActive(true);
    render(core, 3 * L);
    core.setGrainLength(882); // 20 ms
    core.setActive(false);
    // grains already sounding keep their 50 ms length: still sounding after 20 ms
    render(core, 882);
    assert.equal(core.idle, false);
    render(core, L);
    assert.equal(core.idle, true);

    const c2 = make(constant(SR));
    c2.setGrainLength(882);
    c2.setActive(true);
    render(c2, 4 * L);
    c2.setActive(false);
    render(c2, 882);
    assert.equal(c2.idle, true); // only 20 ms grains
  });

  it('is independent of block size', () => {
    const src = sine(SR);
    const run = (block: number) => {
      const core = make(src, 12345);
      core.setActive(true);
      return render(core, 5000, block);
    };
    const ref = run(128);
    for (const block of [1, 7, 127, 129, 1000, 5000]) assert.deepEqual(run(block), ref);
  });

  it('survives a flood of moves without clicking or overflowing the voice pool', () => {
    const src = sine(SR * 2);
    const slope = 2 * Math.PI * 440 / SR;
    const core = make(src, 20000);
    core.setGrainLength(4410); // 100 ms
    core.setActive(true);
    const out = render(core, 200 * 128, 128, (b) => core.setPosition(20000 + b * 311));
    assert.ok(maxJump(out.subarray(4410)) < 3 * slope);
  });
});
