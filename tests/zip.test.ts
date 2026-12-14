import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { crc32 } from '../src/bandsaw/stems/crc32.ts';
import { isZip, readZip, writeZip } from '../src/bandsaw/stems/zip.ts';

const text = (s: string) => new TextEncoder().encode(s);
const read = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

interface Raw {
  name: string | Uint8Array; // bytes are written as is (for non-UTF-8 names)
  data: Uint8Array; // already compressed for `method` 8
  size?: number; // uncompressed size, when different from data.length
  crc?: number; // of the uncompressed data; computed from `data` for stored entries
  method?: number;
  flags?: number;
  zip64Extra?: boolean; // sizes and offset go in a zip64 extra field of the central entry
}

/** Hand-built zip, to cover what writeZip doesn't emit (deflate, flags, directories, zip64). */
function buildZip(entries: Raw[], opts: { zip64?: boolean; comment?: string } = {}): Blob {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const u16 = (v: number) => [v & 255, v >> 8];
  const u32 = (v: number) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, v >>> 24];
  const u64 = (v: number) => [...u32(v % 2 ** 32), ...u32(Math.floor(v / 2 ** 32))];
  for (const e of entries) {
    const name = typeof e.name === 'string' ? text(e.name) : e.name;
    const size = e.size ?? e.data.length;
    const flags = e.flags ?? 0x800;
    const method = e.method ?? 0;
    const crc = e.crc ?? (method === 0 ? crc32(e.data) : 0);
    const local = Uint8Array.from([...u32(0x04034b50), ...u16(20), ...u16(flags), ...u16(method), 0, 0, 0, 0, ...u32(crc), ...u32(e.data.length), ...u32(size), ...u16(name.length), ...u16(3), ...name, 9, 9, 9]);
    const extra = e.zip64Extra ? [1, 0, 24, 0, ...u64(size), ...u64(e.data.length), ...u64(offset)] : [];
    const big = e.zip64Extra ? 0xffffffff : null;
    central.push(
      Uint8Array.from([
        ...u32(0x02014b50), ...u16(45), ...u16(20), ...u16(flags), ...u16(method), 0, 0, 0, 0, ...u32(crc),
        ...u32(big ?? e.data.length), ...u32(big ?? size), ...u16(name.length), ...u16(extra.length), ...u16(0),
        ...u16(0), ...u16(0), ...u32(0), ...u32(big ?? offset), ...name, ...extra,
      ]), // prettier-ignore
    );
    parts.push(local, e.data);
    offset += local.length + e.data.length;
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const comment = text(opts.comment ?? '');
  const tail: number[] = [];
  if (opts.zip64) {
    const recordAt = offset + cdSize;
    tail.push(...u32(0x06064b50), ...u64(44), ...u16(45), ...u16(45), ...u32(0), ...u32(0), ...u64(entries.length), ...u64(entries.length), ...u64(cdSize), ...u64(offset));
    tail.push(...u32(0x07064b50), ...u32(0), ...u64(recordAt), ...u32(1));
  }
  tail.push(...u32(0x06054b50), ...u16(0), ...u16(0));
  tail.push(...u16(opts.zip64 ? 0xffff : entries.length), ...u16(opts.zip64 ? 0xffff : entries.length));
  tail.push(...u32(opts.zip64 ? 0xffffffff : cdSize), ...u32(opts.zip64 ? 0xffffffff : offset), ...u16(comment.length), ...comment);
  return new Blob([...parts, ...central, Uint8Array.from(tail)] as BlobPart[]);
}

describe('zip', () => {
  it('writes and reads back stored entries, including UTF-8 names', async () => {
    const a = text('hello');
    const b = Uint8Array.from({ length: 5000 }, (_, i) => (i * 7) & 255);
    const zip = writeZip([
      { name: 'Søng — 歌.mp3', data: new Blob([a]), crc: crc32(a) },
      { name: 'Song_drums.flac', data: b, crc: crc32(b) },
      { name: 'empty.bin', data: new Uint8Array(0), crc: 0 },
    ]);
    assert.ok(await isZip(zip));
    const entries = await readZip(zip);
    assert.deepEqual(entries.map((e) => [e.name, e.size, e.supported]), [['Søng — 歌.mp3', 5, true], ['Song_drums.flac', 5000, true], ['empty.bin', 0, true]]);
    assert.deepEqual(await entries[0]!.read(), a);
    assert.deepEqual(await entries[1]!.read(), b);
    assert.equal((await entries[2]!.read()).length, 0);
  });

  it('writes valid headers: UTF-8 flag, STORE, CRC, DOS date and time, EOCD', async () => {
    const data = text('abc');
    const bytes = await read(writeZip([{ name: 'a.txt', data, crc: crc32(data) }], new Date(2026, 10, 22, 13, 45, 30)));
    const v = new DataView(bytes.buffer);
    assert.equal(v.getUint32(0, true), 0x04034b50);
    assert.equal(v.getUint16(6, true) & 0x800, 0x800);
    assert.equal(v.getUint16(8, true), 0);
    assert.equal(v.getUint16(10, true), (13 << 11) | (45 << 5) | 15);
    assert.equal(v.getUint16(12, true), ((2026 - 1980) << 9) | (11 << 5) | 22);
    assert.equal(v.getUint32(14, true), 0x352441c2);
    assert.equal(v.getUint32(18, true), 3);
    assert.equal(v.getUint32(bytes.length - 22, true), 0x06054b50);
    assert.equal(v.getUint16(bytes.length - 12, true), 1);
  });

  it('writes an empty zip that is recognized and reads as no entries', async () => {
    const zip = writeZip([]);
    assert.equal(zip.size, 22);
    assert.ok(await isZip(zip));
    assert.deepEqual(await readZip(zip), []);
  });

  it('refuses to write past 4 GB', () => {
    class Huge extends Blob {
      override get size() {
        return 2 ** 31 + 1; // only the size is read
      }
    }
    const huge = new Huge();
    assert.throws(() => writeZip([{ name: 'a', data: huge, crc: 0 }, { name: 'b', data: huge, crc: 0 }]), /4 GB/);
  });

  it('reads deflated entries made with zlib, and finds the end record past a comment', async () => {
    const raw = text('deflate me '.repeat(500));
    const zip = buildZip(
      [
        { name: 'a.wav', method: 8, data: deflateRawSync(raw), size: raw.length, crc: crc32(raw) },
        { name: 'b.wav', data: text('stored') },
      ],
      { comment: 'a zip comment with PK\x05\x06 inside' },
    );
    const entries = await readZip(zip);
    assert.deepEqual(entries.map((e) => [e.name, e.size]), [['a.wav', raw.length], ['b.wav', 6]]);
    assert.deepEqual(await entries[0]!.read(), raw);
    assert.deepEqual(await entries[1]!.read(), text('stored'));
  });

  it('skips directory entries and reads Latin-1 names without the UTF-8 flag', async () => {
    const zip = buildZip([
      { name: 'folder/', data: new Uint8Array(0) },
      { name: 'folder/Song.wav', data: text('x') },
      { name: Uint8Array.from([0x63, 0x61, 0x66, 0xe9, 0x2e, 0x77, 0x61, 0x76]), flags: 0, data: text('y') },
    ]);
    assert.deepEqual((await readZip(zip)).map((e) => e.name), ['folder/Song.wav', 'café.wav']);
  });

  it('marks encrypted entries and unknown methods unsupported, and refuses to read them', async () => {
    const zip = buildZip([
      { name: 'enc.wav', flags: 0x801, data: text('zzz') },
      { name: 'bz.wav', method: 12, data: text('zzz') },
      { name: 'ok.wav', data: text('ok') },
    ]);
    const entries = await readZip(zip);
    assert.deepEqual(entries.map((e) => e.supported), [false, false, true]);
    await assert.rejects(entries[0]!.read(), /encrypted|unsupported/);
    assert.deepEqual(await entries[2]!.read(), text('ok'));
  });

  it('reads a zip64 end record (and zip64 extra fields)', async () => {
    const zip = buildZip(
      [
        { name: 'a.flac', data: text('first') },
        { name: 'b.flac', data: text('second'), zip64Extra: true },
      ],
      { zip64: true },
    );
    const entries = await readZip(zip);
    assert.deepEqual(entries.map((e) => [e.name, e.size]), [['a.flac', 5], ['b.flac', 6]]);
    assert.deepEqual(await entries[0]!.read(), text('first'));
    assert.deepEqual(await entries[1]!.read(), text('second'));
  });

  it('rejects files that are not zips with a user-facing error', async () => {
    await assert.rejects(readZip(new Blob([text('just some text, long enough to have a tail')])), /valid zip/);
    await assert.rejects(readZip(new Blob([])), /valid zip/);
    const zip = await read(writeZip([{ name: 'a', data: text('a'), crc: crc32(text('a')) }]));
    await assert.rejects(readZip(new Blob([zip.subarray(0, zip.length - 5)])), /valid zip/);
    const broken = zip.slice();
    broken[zip.length - 22 - 46] = 0; // damage the central directory signature
    await assert.rejects(readZip(new Blob([broken])), /valid zip/);
  });

  it('isZip checks the first bytes only', async () => {
    assert.ok(await isZip(new Blob([Uint8Array.of(0x50, 0x4b, 3, 4, 0)])));
    assert.ok(await isZip(new Blob([Uint8Array.of(0x50, 0x4b, 5, 6)])));
    assert.ok(!(await isZip(new Blob([Uint8Array.of(0x50, 0x4b, 7, 8)]))));
    assert.ok(!(await isZip(new Blob([text('ID3')]))));
    assert.ok(!(await isZip(new Blob([]))));
  });

  it('stops a deflate bomb at the declared size and rejects wrong sizes', async () => {
    const raw = new Uint8Array(1 << 20); // compresses ~1000:1
    const data = deflateRawSync(raw);
    const entry = (size: number, extra: Partial<Raw> = {}) => buildZip([{ name: 'a.wav', method: 8, data, size, crc: crc32(raw), ...extra }]);
    assert.equal((await (await readZip(entry(raw.length)))[0]!.read()).length, raw.length);
    for (const size of [raw.length - 1, raw.length + 1, 2 ** 31]) {
      await assert.rejects((await readZip(entry(size)))[0]!.read(), /"a\.wav" is corrupt/);
    }
    // stored entries must have as many bytes as the directory says
    await assert.rejects((await readZip(buildZip([{ name: 'b', data: text('abc'), size: 4 }])))[0]!.read(), /corrupt/);
  });

  it('fails an entry whose CRC-32 does not match, and one with a broken deflate stream', async () => {
    const raw = text('checksum me '.repeat(100));
    const entries = await readZip(
      buildZip([
        { name: 'a.wav', method: 8, data: deflateRawSync(raw), size: raw.length, crc: crc32(raw) ^ 1 },
        { name: 'b.wav', data: text('stored'), crc: 123 },
        { name: 'c.wav', method: 8, data: Uint8Array.of(0xff, 0xff, 0xff, 0xff), size: 10, crc: 0 },
        { name: 'd.wav', data: text('fine') },
      ]),
    );
    for (const e of entries.slice(0, 3)) await assert.rejects(e.read(), /is corrupt/);
    assert.deepEqual(await entries[3]!.read(), text('fine'));
  });

  it('turns an out-of-bounds directory or local header into the invalid-zip error', async () => {
    const zip = await read(writeZip([{ name: 'a', data: text('a'), crc: crc32(text('a')) }]));
    const dirAt = zip.length - 22 - 47;
    const tooLong = (offset: number) => {
      const broken = zip.slice();
      new DataView(broken.buffer).setUint16(dirAt + offset, 0xffff, true);
      return readZip(new Blob([broken]));
    };
    for (const offset of [28, 30, 32]) await assert.rejects(tooLong(offset), /valid zip/); // name, extra and comment lengths
    const far = zip.slice();
    new DataView(far.buffer).setUint32(dirAt + 20, 1000, true); // compressed size past the end of the file
    await assert.rejects((await readZip(new Blob([far])))[0]!.read(), /valid zip/);
  });
});
