/** Test-only FLAC decoder for exactly what flac.ts emits: STREAMINFO, then CONSTANT / VERBATIM / FIXED subframes. */

export interface FlacInfo {
  minBlock: number;
  maxBlock: number;
  minFrame: number;
  maxFrame: number;
  sampleRate: number;
  channels: number;
  bps: number;
  totalSamples: number;
  md5: Uint8Array;
}

export interface FlacStats {
  frames: number;
  frameSizes: number[];
  blockSizes: number[];
  channelCodes: number[]; // one per frame
  subframes: { constant: number; verbatim: number; fixed: number[] }; // fixed: count per order 0-4
  escapes: number; // Rice partitions coded with the escape parameter
  partitionOrders: number[]; // one per FIXED subframe
}

export interface DecodedFlac {
  info: FlacInfo;
  pcm: Int16Array; // interleaved
  stats: FlacStats;
}

class Bits {
  pos = 0; // in bits
  constructor(readonly data: Uint8Array) {}

  read(n: number): number {
    let v = 0;
    for (let i = 0; i < n; i++) {
      const byte = this.data[this.pos >> 3];
      if (byte === undefined) throw new Error('read past end');
      v = v * 2 + ((byte >> (7 - (this.pos & 7))) & 1);
      this.pos++;
    }
    return v;
  }

  signed(n: number): number {
    const v = this.read(n);
    return n > 0 && v >= 2 ** (n - 1) ? v - 2 ** n : v;
  }

  unary(): number {
    let q = 0;
    while (this.read(1) === 0) q++;
    return q;
  }

  align(): void {
    this.pos = (this.pos + 7) & ~7;
  }
}

/** Bitwise reference CRCs (independent of the encoder's tables). */
function crc(data: Uint8Array, start: number, end: number, bits: 8 | 16): number {
  const top = bits === 8 ? 0x80 : 0x8000;
  const poly = bits === 8 ? 0x07 : 0x8005;
  const mask = bits === 8 ? 0xff : 0xffff;
  let c = 0;
  for (let i = start; i < end; i++) {
    c ^= bits === 8 ? data[i]! : data[i]! << 8;
    for (let k = 0; k < 8; k++) c = (c & top ? (c << 1) ^ poly : c << 1) & mask;
  }
  return c;
}

const RATES: Record<number, number> = {
  1: 88200, 2: 176400, 3: 192000, 4: 8000, 5: 16000, 6: 22050, 7: 24000, 8: 32000, 9: 44100, 10: 48000, 11: 96000,
}; // prettier-ignore

export function decodeFlac(data: Uint8Array): DecodedFlac {
  const b = new Bits(data);
  if (b.read(32) !== 0x664c6143) throw new Error('missing fLaC marker');
  const last = b.read(1);
  if (b.read(7) !== 0 || last !== 1) throw new Error('expected a single STREAMINFO block');
  if (b.read(24) !== 34) throw new Error('bad STREAMINFO length');
  const info: FlacInfo = {
    minBlock: b.read(16),
    maxBlock: b.read(16),
    minFrame: b.read(24),
    maxFrame: b.read(24),
    sampleRate: b.read(20),
    channels: b.read(3) + 1,
    bps: b.read(5) + 1,
    totalSamples: b.read(36),
    md5: data.slice(26, 42),
  };
  b.pos += 128;
  const stats: FlacStats = {
    frames: 0, frameSizes: [], blockSizes: [], channelCodes: [], escapes: 0, partitionOrders: [],
    subframes: { constant: 0, verbatim: 0, fixed: [0, 0, 0, 0, 0] },
  }; // prettier-ignore
  const pcm = new Int16Array(info.totalSamples * info.channels);
  let decoded = 0;
  while (b.pos >> 3 < data.length) {
    const frameStart = b.pos >> 3;
    if (b.read(14) !== 0x3ffe || b.read(1) !== 0 || b.read(1) !== 0) throw new Error('bad frame sync');
    const blockCode = b.read(4);
    const rateCode = b.read(4);
    const chanCode = b.read(4);
    if (b.read(3) !== 4 || b.read(1) !== 0) throw new Error('expected 16-bit samples');
    // UTF-8 coded frame number
    const lead = b.read(8);
    let ones = 0;
    while (lead & (0x80 >> ones)) ones++;
    let number = ones === 0 ? lead : lead & (0x7f >> ones);
    for (let i = 1; i < ones; i++) {
      const next = b.read(8);
      if (next >> 6 !== 2) throw new Error('bad UTF-8 continuation');
      number = number * 64 + (next & 0x3f);
    }
    if (number !== stats.frames) throw new Error(`frame number ${number}, expected ${stats.frames}`);
    const blockSize = blockCode === 12 ? 4096 : blockCode === 6 ? b.read(8) + 1 : blockCode === 7 ? b.read(16) + 1 : NaN;
    if (!(blockSize > 0)) throw new Error(`unexpected block size code ${blockCode}`);
    const rate = rateCode === 0 ? info.sampleRate : rateCode === 12 ? b.read(8) * 1000 : rateCode === 13 ? b.read(16) : rateCode === 14 ? b.read(16) * 10 : RATES[rateCode]!;
    if (rate !== info.sampleRate) throw new Error(`frame rate ${rate} differs from STREAMINFO`);
    const headerEnd = b.pos >> 3;
    if (b.read(8) !== crc(data, frameStart, headerEnd, 8)) throw new Error('header CRC-8 mismatch');

    const channels = chanCode === 0 ? 1 : chanCode === 1 ? 2 : 2;
    if (chanCode !== 0 && ![1, 8, 9, 10].includes(chanCode)) throw new Error(`unexpected channel code ${chanCode}`);
    const sub = Array.from({ length: channels }, (_, c) =>
      subframe(b, blockSize, chanCode === 8 && c === 1 ? 17 : chanCode === 9 && c === 0 ? 17 : chanCode === 10 && c === 1 ? 17 : 16, stats),
    );
    b.align();
    const end = b.pos >> 3;
    if (b.read(16) !== crc(data, frameStart, end, 16)) throw new Error('frame CRC-16 mismatch');

    for (let i = 0; i < blockSize; i++) {
      let l: number, r: number;
      const [x, y] = [sub[0]![i]!, sub[1]?.[i] ?? 0];
      if (chanCode === 8) [l, r] = [x, x - y];
      else if (chanCode === 9) [l, r] = [x + y, y];
      else if (chanCode === 10) {
        const m = x * 2 + (y & 1);
        [l, r] = [(m + y) >> 1, (m - y) >> 1];
      } else [l, r] = [x, y];
      const o = (decoded + i) * info.channels;
      pcm[o] = l;
      if (info.channels === 2) pcm[o + 1] = r;
    }
    decoded += blockSize;
    stats.frames++;
    stats.frameSizes.push(end + 2 - frameStart);
    stats.blockSizes.push(blockSize);
    stats.channelCodes.push(chanCode);
  }
  if (decoded !== info.totalSamples) throw new Error(`decoded ${decoded} samples, STREAMINFO says ${info.totalSamples}`);
  return { info, pcm, stats };
}

function subframe(b: Bits, n: number, bps: number, stats: FlacStats): Int32Array {
  const out = new Int32Array(n);
  if (b.read(1) !== 0) throw new Error('subframe padding bit set');
  const type = b.read(6);
  if (b.read(1) !== 0) throw new Error('wasted bits are not used');
  if (type === 0) {
    out.fill(b.signed(bps));
    stats.subframes.constant++;
  } else if (type === 1) {
    for (let i = 0; i < n; i++) out[i] = b.signed(bps);
    stats.subframes.verbatim++;
  } else if (type >> 3 === 1 && (type & 7) <= 4) {
    const order = type & 7;
    stats.subframes.fixed[order]!++;
    for (let i = 0; i < order; i++) out[i] = b.signed(bps);
    if (b.read(2) !== 0) throw new Error('expected 4-bit Rice parameters');
    const partOrder = b.read(4);
    stats.partitionOrders.push(partOrder);
    const size = n >> partOrder;
    for (let j = 0; j < 1 << partOrder; j++) {
      const count = size - (j === 0 ? order : 0);
      const param = b.read(4);
      const from = j === 0 ? order : j * size;
      const width = param === 15 ? b.read(5) : 0;
      if (param === 15) stats.escapes++;
      for (let i = from; i < from + count; i++) {
        let r: number;
        if (param === 15) {
          r = b.signed(width);
        } else {
          const u = (b.unary() << param) + b.read(param);
          r = u & 1 ? -(u + 1) / 2 : u / 2;
        }
        const p = (k: number) => out[i - k]!;
        out[i] = r + [0, p(1), 2 * p(1) - p(2), 3 * p(1) - 3 * p(2) + p(3), 4 * p(1) - 6 * p(2) + 4 * p(3) - p(4)][order]!;
      }
    }
  } else throw new Error(`unexpected subframe type ${type}`);
  return out;
}
