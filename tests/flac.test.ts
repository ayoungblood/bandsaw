import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { encodeFlac, quantize16 } from '../src/bandsaw/stems/flac.ts';
import { decodeFlac } from './flac-decode.ts';

/** Deterministic noise in [-1, 1) (mulberry32). */
function noise(n: number, amp = 1, seed = 1): Float32Array {
  let s = seed >>> 0;
  return Float32Array.from({ length: n }, () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (((t ^ (t >>> 14)) >>> 0) / 2 ** 31 - 1) * amp;
  });
}

const tone = (n: number, hz: number, rate: number, amp = 0.8, phase = 0): Float32Array =>
  Float32Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / rate + phase));

/** Encodes, decodes and checks the round trip is bit-exact; returns what the decoder saw. */
function roundTrip(pcm: Int16Array, channels: 1 | 2, rate: number) {
  const flac = encodeFlac(pcm, channels, rate);
  const out = decodeFlac(flac);
  assert.equal(out.info.channels, channels);
  assert.equal(out.info.sampleRate, rate);
  assert.equal(out.info.bps, 16);
  assert.equal(out.info.totalSamples, pcm.length / channels);
  assert.equal(out.pcm.length, pcm.length);
  assert.ok(out.pcm.every((v, i) => v === pcm[i]), 'samples differ');
  return { flac, ...out };
}

describe('quantize16', () => {
  it('interleaves, scales by 32768, rounds and clamps', () => {
    const q = quantize16([Float32Array.of(0, 0.5, -0.5, 1, -1, 2, -2, 0.25), Float32Array.of(1 / 32768, 0.4 / 32768, 0.6 / 32768, 0, 0, 0, 0, NaN)]);
    assert.deepEqual([...q], [0, 1, 16384, 0, -16384, 1, 32767, 0, -32768, 0, 32767, 0, -32768, 0, 8192, 0]);
    assert.deepEqual(quantize16([new Float32Array(0)]).length, 0);
  });

  it('inverts the decoder scaling for every 16-bit value', () => {
    const ints = Int16Array.from({ length: 65536 }, (_, i) => i - 32768);
    const floats = Float32Array.from(ints, (v) => v / 32768);
    assert.deepEqual(quantize16([floats]), ints);
  });
});

describe('encodeFlac', () => {
  it('round-trips full-scale white noise (stereo)', () => {
    const { stats } = roundTrip(quantize16([noise(20000, 1, 1), noise(20000, 1, 2)]), 2, 44100);
    assert.equal(stats.frames, 5);
  });

  it('round-trips sine tones, compressing them well', () => {
    const pcm = quantize16([tone(44100, 440, 44100), tone(44100, 660, 44100, 0.5, 1)]);
    const { flac } = roundTrip(pcm, 2, 44100);
    assert.ok(flac.length < pcm.length * 2 * 0.35, `size ${flac.length}`);
  });

  it('codes digital silence as CONSTANT subframes in a tiny file', () => {
    const { flac, stats } = roundTrip(new Int16Array(2 * 10000), 2, 48000);
    assert.equal(stats.subframes.constant, stats.frames * 2);
    assert.equal(stats.subframes.fixed.concat(stats.subframes.verbatim).reduce((a, b) => a + b), 0);
    assert.ok(flac.length < 42 + 3 * 16);
  });

  it('codes a constant non-zero level and constant channels', () => {
    const { stats } = roundTrip(Int16Array.from({ length: 2 * 5000 }, (_, i) => (i % 2 ? -1234 : 1234)), 2, 44100);
    assert.equal(stats.subframes.constant, 4);
  });

  it('clamps input beyond full scale', () => {
    const hot = noise(9000, 3, 7);
    const pcm = quantize16([hot, hot]);
    assert.ok(pcm.includes(32767) && pcm.includes(-32768));
    roundTrip(pcm, 2, 44100);
  });

  it('round-trips extreme values and alternating full-scale (side channel needs 17 bits)', () => {
    const pcm = Int16Array.from({ length: 2 * 8192 }, (_, i) => (i % 2 ? (i % 4 === 1 ? 32767 : -32768) : (i % 4 === 0 ? -32768 : 32767)));
    const { stats } = roundTrip(pcm, 2, 44100);
    assert.ok(stats.channelCodes.every((c) => c !== 1), 'side coding expected');
  });

  it('round-trips mono', () => {
    const { stats } = roundTrip(quantize16([tone(10000, 220, 32000)]), 1, 32000);
    assert.deepEqual(stats.channelCodes, [0, 0, 0]);
  });

  it('handles lengths that are not a multiple of 4096', () => {
    for (const n of [4095, 4096, 4097, 8192 + 300, 3 * 4096 - 1]) {
      const { stats, info } = roundTrip(quantize16([noise(n, 0.3, n), tone(n, 300, 44100)]), 2, 44100);
      assert.equal(stats.blockSizes.at(-1), n % 4096 || 4096);
      assert.equal(info.minBlock, info.maxBlock);
      assert.equal(stats.frames, Math.ceil(n / 4096));
    }
  });

  it('handles very short and empty input', () => {
    for (const n of [1, 2, 3, 4, 5, 7, 17, 100, 257]) {
      roundTrip(quantize16([noise(n, 1, n), noise(n, 0.5, n + 1)]), 2, 44100);
      roundTrip(quantize16([noise(n, 1, n)]), 1, 44100);
    }
    const empty = roundTrip(new Int16Array(0), 2, 44100);
    assert.equal(empty.stats.frames, 0);
  });

  it('writes standard and odd sample rates', () => {
    for (const rate of [8000, 16000, 22050, 24000, 32000, 44100, 48000, 88200, 96000, 176400, 192000, 12345, 11025, 45000, 50000, 100000, 400000, 400001, 700000]) {
      const { info } = roundTrip(quantize16([tone(5000, 300, rate), tone(5000, 301, rate)]), 2, rate);
      assert.equal(info.sampleRate, rate);
    }
  });

  it('writes STREAMINFO: block sizes, frame sizes, rate, channels, bps, total samples, zero MD5', () => {
    const { info, flac, stats } = roundTrip(quantize16([noise(10000, 0.5), noise(10000, 0.5, 3)]), 2, 48000);
    assert.deepEqual(
      { ...info, md5: [...info.md5] },
      {
        minBlock: 4096, maxBlock: 4096, minFrame: Math.min(...stats.frameSizes), maxFrame: Math.max(...stats.frameSizes),
        sampleRate: 48000, channels: 2, bps: 16, totalSamples: 10000, md5: new Array(16).fill(0),
      }, // prettier-ignore
    );
    assert.deepEqual([...flac.subarray(0, 8)], [0x66, 0x4c, 0x61, 0x43, 0x80, 0, 0, 34]);
    assert.deepEqual(stats.blockSizes, [4096, 4096, 1808]);
    const short = roundTrip(Int16Array.of(1, 2, 3, 4, 5, 6), 1, 44100).info;
    assert.deepEqual([short.minBlock, short.maxBlock, short.totalSamples], [4096, 4096, 6]);
  });

  it('picks each stereo mode when it is cheapest', () => {
    const n = 4096;
    const tonal = tone(n, 500, 44100, 0.7);
    const quiet = noise(n, 0.001, 11);
    const loudNoise = noise(n, 0.9, 12);
    const signals: [Float32Array, Float32Array][] = [
      [tone(n, 300, 44100, 0.7), tone(n, 5000, 44100, 0.7)], // independent: unrelated tones
      [tonal, Float32Array.from(tonal, (v, i) => v + quiet[i]!)], // left/side (L loud tonal, side tiny noise)
      [Float32Array.from(tonal, (v, i) => v + quiet[i]!), tonal], // right/side
      [loudNoise, Float32Array.from(loudNoise, (v, i) => -0.8 * v + quiet[i]!)], // mid/side: mid is tiny
    ];
    const seen = new Set<number>();
    for (const [l, r] of signals) {
      const { stats } = roundTrip(quantize16([l, r]), 2, 44100);
      stats.channelCodes.forEach((c) => seen.add(c));
    }
    assert.deepEqual([...seen].sort((x, y) => x - y), [1, 8, 9, 10]);
  });

  it('uses Rice escape partitions for a quiet block followed by full-scale noise', () => {
    const quiet = noise(2048, 0.0005, 21);
    const loud = noise(2048, 1, 22);
    const x = Float32Array.from({ length: 4096 }, (_, i) => (i < 2048 ? quiet[i]! : loud[i - 2048]!));
    const { stats } = roundTrip(quantize16([x, x.slice().reverse()]), 2, 44100);
    assert.ok(stats.escapes > 0, 'escape expected');
  });

  it('picks FIXED orders and VERBATIM where they pay off', () => {
    const smooth = quantize16([tone(4096 * 4, 100, 44100, 0.9), tone(4096 * 4, 101, 44100, 0.9)]);
    const { stats } = roundTrip(smooth, 2, 44100);
    assert.ok(stats.subframes.fixed.slice(2).some((c) => c > 0), 'a high order');
    assert.ok(stats.partitionOrders.every((o) => o >= 0 && o <= 8));
    const fullNoise = roundTrip(quantize16([noise(4096, 1, 31), noise(4096, 1, 32)]), 2, 44100).stats;
    assert.ok(fullNoise.subframes.verbatim > 0, 'verbatim for incompressible noise');
  });

  it('compresses tones plus hiss (about 10 bits of noise per sample) below 70% of 16-bit WAV', () => {
    const n = 44100 * 2;
    const hiss = noise(n, 0.02, 41);
    const l = Float32Array.from(hiss, (h, i) => 0.3 * Math.sin(i * 0.05) + 0.2 * Math.sin(i * 0.31) + h);
    const pcm = quantize16([l, l.map((v) => v * 0.9)]);
    const { flac } = roundTrip(pcm, 2, 44100);
    assert.ok(flac.length < pcm.length * 2 * 0.7, `size ${flac.length}`);
  });
});
