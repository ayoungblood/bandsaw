import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hzToX } from '../src/bandsaw/spectrum/axis.ts';
import { columnSize, HEAT, HOP, Spectrogram } from '../src/bandsaw/spectrum/spectrogram.ts';

const SR = 44100;
const sine = (hz: number, seconds: number, amp = 0.5) => Float32Array.from({ length: SR * seconds }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / SR));
const argmax = (a: ArrayLike<number>) => {
  let best = 0;
  for (let i = 1; i < a.length; i++) if (a[i] > a[best]) best = i;
  return best;
};
/** A clock that advances 1 ms per read. */
const ticks = () => {
  let t = 0;
  return () => t++;
};

describe('Spectrogram', () => {
  it('scales the FFT size with the sample rate', () => {
    assert.equal(columnSize(44100), 4096);
    assert.equal(columnSize(48000), 4096);
    assert.equal(columnSize(96000), 8192);
    assert.equal(columnSize(22050), 2048);
  });

  it('puts a sine in its row, near full scale', () => {
    const gram = new Spectrogram(sine(440, 3), SR);
    gram.setRows(200);
    gram.fill(1.5, Infinity);
    const col = gram.column(Math.round(1.5 / HOP))!;
    assert.equal(col.length, 200);
    const row = argmax(col);
    assert.ok(Math.abs(row - (200 - hzToX(440, 200))) <= 1.5, `row ${row}`);
    assert.ok(col[row] > 230, `level ${col[row]}`); // -6 dB of 80
    assert.ok(col[0] < 60, `5 kHz row ${col[0]}`);
  });

  it('computes nearest columns first within the budget and reports what is missing', () => {
    const gram = new Spectrogram(sine(220, 10), SR);
    gram.setRows(64);
    const missing = gram.fill(5, 4, ticks()); // each clock read costs 1 ms
    const done = [...Array(1001).keys()].filter((i) => gram.column(i));
    assert.ok(done.length >= 1 && done.length <= 5, `${done.length} computed`);
    assert.ok(done.every((i) => Math.abs(i - 500) <= 2), `${done}`);
    assert.equal(missing, 203 - done.length); // ±101 columns
    assert.equal(gram.fill(5, Infinity), 0);
    assert.equal(gram.size, 203);
  });

  it('skips columns outside the track', () => {
    const gram = new Spectrogram(sine(220, 1), SR);
    gram.setRows(32);
    assert.equal(gram.lastColumn, 99);
    assert.equal(gram.fill(0, Infinity), 0);
    assert.equal(gram.size, 100); // columns 0…101 reach the view, but only 0…99 exist
    assert.equal(gram.column(-1), undefined);
  });

  it('evicts the least recently used column at capacity and clears on a height change', () => {
    const gram = new Spectrogram(sine(220, 10), SR, 250);
    gram.setRows(16);
    gram.fill(2, Infinity); // columns 99…301, computed from 200 outwards
    gram.column(200); // the first computed, now the most recently used
    gram.fill(4, Infinity); // columns 299…501 need 200 new slots
    assert.equal(gram.size, 250);
    assert.ok(gram.column(200), 'recently used column kept');
    assert.equal(gram.column(199), undefined); // least recently used
    assert.ok(gram.column(99), 'computed last before the move');
    assert.ok(gram.column(400));
    gram.setRows(17);
    assert.equal(gram.size, 0);
  });

  it('has a dark-to-bright colormap', () => {
    const luma = (i: number) => 0.2126 * HEAT[i * 4] + 0.7152 * HEAT[i * 4 + 1] + 0.0722 * HEAT[i * 4 + 2];
    for (let i = 8; i < 256; i += 8) assert.ok(luma(i) > luma(i - 8), `luma rises at ${i}`);
    assert.ok(luma(0) < 20 && luma(255) > 230);
  });

  it('measures column cost', () => {
    const gram = new Spectrogram(sine(220, 10), SR);
    gram.setRows(300);
    const t0 = performance.now();
    gram.fill(5, Infinity);
    console.log(`spectrogram column: ${((performance.now() - t0) / gram.size).toFixed(3)} ms (300 rows)`);
  });
});
