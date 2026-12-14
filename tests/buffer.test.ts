import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extractWindow, mixToMono } from '../src/bandsaw/dsp/buffer.ts';

function source(...channels: number[][]) {
  const data = channels.map((c) => Float32Array.from(c));
  return { numberOfChannels: data.length, length: data[0].length, getChannelData: (c: number) => data[c] };
}

describe('mixToMono', () => {
  it('averages channels', () => {
    assert.deepEqual(Array.from(mixToMono(source([1, 0.5, -1], [0, 0.5, 1]))), [0.5, 0.5, 0]);
  });

  it('copies a mono source instead of aliasing it', () => {
    const src = source([1, 2, 3]);
    const mono = mixToMono(src);
    assert.deepEqual(Array.from(mono), [1, 2, 3]);
    assert.notEqual(mono, src.getChannelData(0));
  });
});

describe('extractWindow', () => {
  const src = Float32Array.from([1, 2, 3, 4, 5, 6, 7, 8]);
  const run = (center: number, len: number) => {
    const out = new Float32Array(len).fill(9);
    extractWindow(src, center, out);
    return Array.from(out);
  };

  it('centers on the sample', () => {
    assert.deepEqual(run(4, 4), [3, 4, 5, 6]);
  });

  it('zero-pads at the start and end', () => {
    assert.deepEqual(run(1, 4), [0, 1, 2, 3]);
    assert.deepEqual(run(7, 4), [6, 7, 8, 0]);
    assert.deepEqual(run(0, 4), [0, 0, 1, 2]);
  });

  it('pads fully when the window is out of range', () => {
    assert.deepEqual(run(-100, 4), [0, 0, 0, 0]);
    assert.deepEqual(run(100, 4), [0, 0, 0, 0]);
  });

  it('floors a fractional center', () => {
    assert.deepEqual(run(4.9, 4), run(4, 4));
  });

  it('handles windows longer than the source', () => {
    assert.deepEqual(run(4, 16), [0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 0, 0, 0, 0]);
  });
});
