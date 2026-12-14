import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { floatWav, resample } from '../src/bandsaw/separate/resample.ts';

describe('resample', () => {
  it('builds a mono 32-bit float WAV', () => {
    const samples = Float32Array.of(0, 0.5, -1, 0.25);
    const wav = floatWav(samples, 48000);
    const v = new DataView(wav);
    const tag = (at: number) => String.fromCharCode(...new Uint8Array(wav, at, 4));
    assert.deepEqual([tag(0), tag(8), tag(12), tag(36)], ['RIFF', 'WAVE', 'fmt ', 'data']);
    assert.equal(wav.byteLength, 44 + 16);
    assert.equal(v.getUint32(4, true), wav.byteLength - 8);
    assert.deepEqual([v.getUint32(16, true), v.getUint16(20, true), v.getUint16(22, true), v.getUint32(24, true)], [16, 3, 1, 48000]);
    assert.deepEqual([v.getUint32(28, true), v.getUint16(32, true), v.getUint16(34, true)], [192000, 4, 32]); // byte rate, block align, bits
    assert.equal(v.getUint32(40, true), 16);
    assert.deepEqual(new Float32Array(wav.slice(44)), samples);
  });

  it('copies, trims and zero-pads at an unchanged rate', async () => {
    const x = Float32Array.of(1, 2, 3);
    const [same, trimmed, padded] = [await resample([x], 44100, 44100, 3), await resample([x], 44100, 44100, 2), await resample([x], 44100, 44100, 5)];
    assert.deepEqual(same[0], x);
    assert.notEqual(same[0], x); // a copy, since callers transfer the result
    assert.deepEqual(trimmed[0], Float32Array.of(1, 2));
    assert.deepEqual(padded[0], Float32Array.of(1, 2, 3, 0, 0));
  });
});
