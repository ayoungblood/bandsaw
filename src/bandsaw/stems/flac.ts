/**
 * 16-bit FLAC encoder (pure): fixed 4096-sample blocks, per-frame best stereo mode, CONSTANT / FIXED (order 0-4) /
 * VERBATIM subframes and partitioned Rice residuals (4-bit parameters, orders 0-8, escape code). No LPC, MD5 left as
 * zero (allowed by the spec to mean "not computed"). Block and partition choices are made on size estimates
 * (sum-based, never smaller than the real size), so the output is always valid but not exhaustively minimal.
 */
const BLOCK = 4096;
const BPS = 16;
const MAX_ORDER = 4;
const MAX_PART = 8; // partition order
const MAX_RICE = 14; // 15 is the escape code (4-bit RICE method)
const ESCAPE = 15;
const RICE_BIAS = 1.5; // bits per residual beyond log2 of the mean magnitude, in estimates
const HEADER = 42; // "fLaC" + STREAMINFO block header + STREAMINFO (34)

const CRC8 = new Uint8Array(256);
const CRC16 = [new Uint16Array(256), new Uint16Array(256), new Uint16Array(256), new Uint16Array(256)]; // CRC16[k]: a byte followed by k zero bytes
for (let i = 0; i < 256; i++) {
  let c8 = i;
  let c16 = i << 8;
  for (let k = 0; k < 8; k++) {
    c8 = c8 & 0x80 ? (c8 << 1) ^ 0x07 : c8 << 1;
    c16 = c16 & 0x8000 ? (c16 << 1) ^ 0x8005 : c16 << 1;
  }
  CRC8[i] = c8 & 255;
  CRC16[0]![i] = c16 & 0xffff;
}
for (let k = 1; k < 4; k++) {
  for (let i = 0; i < 256; i++) {
    const c = CRC16[k - 1]![i]!;
    CRC16[k]![i] = ((c << 8) & 0xffff) ^ CRC16[0]![c >> 8]!;
  }
}

const SAMPLE_RATE_CODES = new Map([
  [88200, 1], [176400, 2], [192000, 3], [8000, 4], [16000, 5], [22050, 6],
  [24000, 7], [32000, 8], [44100, 9], [48000, 10], [96000, 11],
]); // prettier-ignore

/** Interleaved 16-bit samples from float channels: scaled by 32768, clamped to the 16-bit range, rounded. */
export function quantize16(channels: readonly Float32Array[]): Int16Array {
  const n = channels[0]?.length ?? 0;
  const count = channels.length;
  const out = new Int16Array(n * count);
  for (let c = 0; c < count; c++) {
    const ch = channels[c]!;
    for (let i = 0, o = c; i < n; i++, o += count) {
      const v = ch[i]! * 32768;
      out[o] = v >= 32767 ? 32767 : v <= -32768 ? -32768 : Math.round(v);
    }
  }
  return out;
}

/** Growable MSB-first bit writer; `write` takes at most 24 bits. */
class BitWriter {
  buf: Uint8Array;
  pos = 0;
  private acc = 0;
  private bits = 0;

  constructor(capacity: number) {
    this.buf = new Uint8Array(capacity);
  }

  ensure(extra: number): void {
    if (this.pos + extra <= this.buf.length) return;
    const grown = new Uint8Array(Math.max(this.buf.length * 2, this.pos + extra));
    grown.set(this.buf);
    this.buf = grown;
  }

  write(value: number, n: number): void {
    this.acc = (this.acc << n) | (value & ((1 << n) - 1));
    this.bits += n;
    while (this.bits >= 8) {
      this.bits -= 8;
      this.buf[this.pos++] = (this.acc >>> this.bits) & 255;
    }
  }

  /** Two's-complement `value` in `n` bits, n up to 40. */
  writeSigned(value: number, n: number): void {
    if (n <= 24) this.write(value, n);
    else {
      this.write(value >> 16, n - 16);
      this.write(value & 0xffff, 16);
    }
  }

  align(): void {
    if (this.bits > 0) this.write(0, 8 - this.bits);
  }
}

const crc8 = (buf: Uint8Array, start: number, end: number): number => {
  let c = 0;
  for (let i = start; i < end; i++) c = CRC8[c ^ buf[i]!]!;
  return c;
};

/** CRC-16 (polynomial 0x8005, MSB first) of buf[start, end), four bytes per step. */
function crc16(buf: Uint8Array, start: number, end: number): number {
  const [t0, t1, t2, t3] = CRC16 as [Uint16Array, Uint16Array, Uint16Array, Uint16Array];
  let c = 0;
  let i = start;
  for (; i + 4 <= end; i += 4) {
    const x = c ^ ((buf[i]! << 8) | buf[i + 1]!);
    c = t3[x >> 8]! ^ t2[x & 255]! ^ t1[buf[i + 2]!]! ^ t0[buf[i + 3]!]!;
  }
  for (; i < end; i++) c = ((c << 8) & 0xffff) ^ t0[(c >> 8) ^ buf[i]!]!;
  return c;
}

/** Frame number as UTF-8 style bytes (up to 6, for numbers below 2^31). */
function writeFrameNumber(w: BitWriter, n: number): void {
  if (n < 0x80) return w.write(n, 8);
  const len = n < 0x800 ? 2 : n < 0x10000 ? 3 : n < 0x200000 ? 4 : n < 0x4000000 ? 5 : 6;
  w.write(((0xff00 >> len) & 0xff) | Math.floor(n / 2 ** (6 * (len - 1))), 8);
  for (let k = len - 2; k >= 0; k--) w.write(0x80 | (Math.floor(n / 2 ** (6 * k)) & 0x3f), 8);
}

function writeFrameHeader(w: BitWriter, n: number, sampleRate: number, chanCode: number, frame: number): void {
  const start = w.pos;
  const blockCode = n === BLOCK ? 12 : n <= 256 ? 6 : 7; // 6/7: block size - 1 follows the header
  let rateCode = SAMPLE_RATE_CODES.get(sampleRate) ?? 0; // 0: see STREAMINFO
  if (!rateCode) {
    if (sampleRate % 1000 === 0 && sampleRate <= 255000) rateCode = 12;
    else if (sampleRate <= 65535) rateCode = 13;
    else if (sampleRate % 10 === 0 && sampleRate <= 655350) rateCode = 14;
  }
  w.write(0xfff8, 16); // sync, fixed-blocksize strategy
  w.write((blockCode << 4) | rateCode, 8);
  w.write((chanCode << 4) | (4 << 1), 8); // 16-bit samples
  writeFrameNumber(w, frame);
  if (blockCode === 6) w.write(n - 1, 8);
  else if (blockCode === 7) w.write(n - 1, 16);
  if (rateCode === 12) w.write(sampleRate / 1000, 8);
  else if (rateCode === 13) w.write(sampleRate, 16);
  else if (rateCode === 14) w.write(sampleRate / 10, 16);
  w.write(crc8(w.buf, start, w.pos), 8);
}

// Scratch buffers (the encoder is synchronous, so one set is enough).
const left = new Int32Array(BLOCK);
const right = new Int32Array(BLOCK);
const mid = new Int32Array(BLOCK);
const side = new Int32Array(BLOCK);
const res = new Int32Array(BLOCK);
const CHANNELS = [left, right, mid, side];
/** Stereo modes as [first subframe's channel, second's, channel-assignment code]: independent, left/side, right/side, mid/side. */
const MODES = [[0, 1, 1], [0, 3, 8], [3, 1, 9], [2, 3, 10]]; // prettier-ignore
const partSum = new Float64Array(2 << MAX_PART); // levels 0..MAX_PART, level p at offset 2^p - 1
const partMax = new Int32Array(2 << MAX_PART);

/** Estimated Rice-coded size of `count` residuals whose absolute values sum to `sum`, capped at storing them raw. */
const estimate = (sum: number, count: number, bps: number): number =>
  Math.min(count * (RICE_BIAS + Math.log2(1 + sum / count)), count * bps);

/** |x| for 32-bit integers, without a branch. */
const abs = (x: number): number => (x ^ (x >> 31)) - (x >> 31);

const isConstant = (x: Int32Array, n: number): boolean => {
  for (let i = 1; i < n; i++) if (x[i] !== x[0]) return false;
  return true;
};

/** Rough size in bits of coding `x` on its own (for choosing the stereo mode): a second-order predictor's estimate. */
function quickBits(x: Int32Array, n: number, bps: number): number {
  if (isConstant(x, n)) return bps;
  if (n <= MAX_ORDER) return n * bps;
  let sum = 0;
  let a = x[1]!, b = x[0]!; // prettier-ignore
  for (let i = 2; i < n; i++) {
    const e = x[i]! - 2 * a + b;
    sum += abs(e);
    b = a;
    a = x[i]!;
  }
  return estimate(sum, n - 2, bps) + 2 * bps;
}

/** The FIXED order (0-4) with the smallest estimated size, by sums of absolute residuals; -1 for a constant block. */
function bestOrder(x: Int32Array, n: number, bps: number): number {
  if (isConstant(x, n)) return -1;
  if (n <= MAX_ORDER) return 0;
  let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0; // sums of |residual| per order, over samples 4..n-1
  let a = x[3]!, b = x[2]!, c = x[1]!, d = x[0]!;
  for (let i = MAX_ORDER; i < n; i++) {
    const v = x[i]!;
    const e1 = v - a;
    const e2 = e1 - a + b;
    const e3 = e2 - a + 2 * b - c;
    const e4 = e3 - a + 3 * b - 3 * c + d;
    s0 += abs(v);
    s1 += abs(e1);
    s2 += abs(e2);
    s3 += abs(e3);
    s4 += abs(e4);
    d = c; c = b; b = a; a = v;
  } // prettier-ignore
  const sums = [s0, s1, s2, s3, s4];
  let best = 0;
  let bestBits = Infinity;
  for (let k = 0; k <= MAX_ORDER; k++) {
    const bits = estimate(sums[k]!, n - MAX_ORDER, bps) + k * bps;
    if (bits < bestBits) [best, bestBits] = [k, bits];
  }
  return best;
}

function computeResidual(x: Int32Array, n: number, order: number): void {
  switch (order) {
    case 0:
      for (let i = 0; i < n; i++) res[i] = x[i]!;
      break;
    case 1:
      for (let i = 1; i < n; i++) res[i] = x[i]! - x[i - 1]!;
      break;
    case 2:
      for (let i = 2; i < n; i++) res[i] = x[i]! - 2 * x[i - 1]! + x[i - 2]!;
      break;
    case 3:
      for (let i = 3; i < n; i++) res[i] = x[i]! - 3 * x[i - 1]! + 3 * x[i - 2]! - x[i - 3]!;
      break;
    default:
      for (let i = 4; i < n; i++) res[i] = x[i]! - 4 * x[i - 1]! + 6 * x[i - 2]! - 4 * x[i - 3]! + x[i - 4]!;
  }
}

/** Cheapest Rice parameter (or escape) for one partition, as `bits * 16 + parameter` (bits include the parameter field). */
function partitionCode(sum: number, max: number, count: number): number {
  const mean = sum / count;
  const p0 = mean < 1 ? 0 : 31 - Math.clz32(mean);
  let best = 0;
  let bestBits = Infinity;
  for (let p = Math.max(0, p0 - 1); p <= Math.min(MAX_RICE, p0 + 1); p++) {
    const bits = count * (p + 1) + Math.floor(sum / (1 << p));
    if (bits < bestBits) [best, bestBits] = [p, bits];
  }
  const width = Math.max(1, 32 - Math.clz32(max));
  const escapeBits = 5 + count * width;
  return escapeBits < bestBits ? (4 + escapeBits) * 16 + ESCAPE : (4 + bestBits) * 16 + best;
}

/** Sums the residuals of `res` per finest partition, merges them upward and returns the best partition order. */
function bestPartitionOrder(n: number, order: number): { order: number; bits: number } {
  let maxP = 0;
  while (maxP < MAX_PART && n % (2 << maxP) === 0 && n >> (maxP + 1) > order) maxP++;
  const size = n >> maxP;
  const base = (1 << maxP) - 1;
  for (let j = 0; j < 1 << maxP; j++) {
    let sum = 0;
    let max = 0;
    for (let i = j === 0 ? order : j * size, end = (j + 1) * size; i < end; i++) {
      const r = res[i]!;
      const u = (r << 1) ^ (r >> 31);
      sum += u;
      if (u > max) max = u;
    }
    partSum[base + j] = sum;
    partMax[base + j] = max;
  }
  for (let p = maxP - 1; p >= 0; p--) {
    for (let j = 0; j < 1 << p; j++) {
      const lo = (2 << p) - 1 + 2 * j;
      partSum[(1 << p) - 1 + j] = partSum[lo]! + partSum[lo + 1]!;
      partMax[(1 << p) - 1 + j] = Math.max(partMax[lo]!, partMax[lo + 1]!);
    }
  }
  let best = { order: 0, bits: Infinity };
  for (let p = 0; p <= maxP; p++) {
    let bits = 0;
    for (let j = 0; j < 1 << p; j++) {
      const at = (1 << p) - 1 + j;
      bits += partitionCode(partSum[at]!, partMax[at]!, (n >> p) - (j === 0 ? order : 0)) >> 4;
    }
    if (bits < best.bits) best = { order: p, bits };
  }
  return best;
}

function writeResidual(w: BitWriter, n: number, order: number, partOrder: number): void {
  w.write(0, 2); // RICE (4-bit parameters)
  w.write(partOrder, 4);
  const size = n >> partOrder;
  for (let j = 0; j < 1 << partOrder; j++) {
    const at = (1 << partOrder) - 1 + j;
    const first = j === 0 ? order : j * size;
    const end = (j + 1) * size;
    const p = partitionCode(partSum[at]!, partMax[at]!, end - first) & 15;
    w.write(p, 4);
    if (p === ESCAPE) {
      const width = Math.max(1, 32 - Math.clz32(partMax[at]!));
      w.write(width, 5);
      for (let i = first; i < end; i++) w.writeSigned(res[i]!, width);
      continue;
    }
    const low = (1 << p) - 1;
    for (let i = first; i < end; i++) {
      const r = res[i]!;
      const u = (r << 1) ^ (r >> 31);
      let q = u >>> p;
      while (q + 1 + p > 24) {
        const zeros = Math.min(q, 24);
        w.write(0, zeros);
        q -= zeros;
      }
      w.write((1 << p) | (u & low), q + 1 + p);
    }
  }
}

function writeSubframe(w: BitWriter, x: Int32Array, n: number, bps: number): void {
  const order = bestOrder(x, n, bps);
  if (order < 0) {
    w.write(0, 8); // CONSTANT
    return w.writeSigned(x[0]!, bps);
  }
  computeResidual(x, n, order);
  const part = bestPartitionOrder(n, order);
  if (8 + n * bps <= 8 + order * bps + 6 + part.bits) {
    w.write(0b10, 8); // VERBATIM
    for (let i = 0; i < n; i++) w.writeSigned(x[i]!, bps);
    return;
  }
  w.write((8 + order) << 1, 8); // FIXED
  for (let i = 0; i < order; i++) w.writeSigned(x[i]!, bps);
  writeResidual(w, n, order, part.order);
}

/** Encodes interleaved 16-bit `pcm` as a complete FLAC file (STREAMINFO + frames). */
export function encodeFlac(pcm: Int16Array, channels: 1 | 2, sampleRate: number): Uint8Array {
  const total = Math.floor(pcm.length / channels);
  const w = new BitWriter(pcm.length + 4096);
  w.pos = HEADER;
  let minFrame = Infinity;
  let maxFrame = 0;
  for (let start = 0, frame = 0; start < total; start += BLOCK, frame++) {
    const n = Math.min(BLOCK, total - start);
    w.ensure(n * channels * 4 + 256);
    const frameStart = w.pos;
    if (channels === 1) {
      for (let i = 0; i < n; i++) left[i] = pcm[start + i]!;
      writeFrameHeader(w, n, sampleRate, 0, frame);
      writeSubframe(w, left, n, BPS);
    } else {
      for (let i = 0, o = start * 2; i < n; i++, o += 2) {
        const l = pcm[o]!;
        const r = pcm[o + 1]!;
        left[i] = l;
        right[i] = r;
        mid[i] = (l + r) >> 1;
        side[i] = l - r;
      }
      const bl = quickBits(left, n, BPS);
      const br = quickBits(right, n, BPS);
      const bm = quickBits(mid, n, BPS);
      const bs = quickBits(side, n, BPS + 1);
      const cost = [bl + br, bl + bs, br + bs, bm + bs]; // as MODES
      const [slotA, slotB, chanCode] = MODES[cost.indexOf(Math.min(...cost))]!;
      writeFrameHeader(w, n, sampleRate, chanCode!, frame);
      const [a, b] = [CHANNELS[slotA!]!, CHANNELS[slotB!]!];
      writeSubframe(w, a, n, slotA === 3 ? BPS + 1 : BPS);
      writeSubframe(w, b, n, slotB === 3 ? BPS + 1 : BPS);
    }
    w.align();
    w.write(crc16(w.buf, frameStart, w.pos), 16);
    minFrame = Math.min(minFrame, w.pos - frameStart);
    maxFrame = Math.max(maxFrame, w.pos - frameStart);
  }
  const out = w.buf;
  out.set([0x66, 0x4c, 0x61, 0x43, 0x80, 0, 0, 34]); // "fLaC", last block, STREAMINFO, length 34
  const view = new DataView(out.buffer);
  // The nominal block size even for a single short block (only the last block may be shorter; sizes under 16 are invalid).
  view.setUint16(8, BLOCK);
  view.setUint16(10, BLOCK);
  view.setUint32(12, (Number.isFinite(minFrame) ? minFrame : 0) << 8); // 24-bit, then the next field's high byte
  view.setUint32(15, maxFrame << 8);
  view.setUint32(18, (sampleRate << 12) | ((channels - 1) << 9) | ((BPS - 1) << 4) | Math.floor(total / 2 ** 32));
  view.setUint32(22, total % 2 ** 32);
  return out.slice(0, w.pos);
}
