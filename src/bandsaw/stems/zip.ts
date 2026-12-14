/** Zip writer (STORE only, no zip64) and reader (store and deflate, zip64 aware), both working on `Blob` slices. */
import { crc32 } from './crc32.ts';

const LOCAL_SIG = 0x04034b50;
const CENTRAL_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const EOCD64_SIG = 0x06064b50;
const LOCATOR64_SIG = 0x07064b50;
const UTF8_FLAG = 0x800;
const MAX_ZIP = 0xffffffff;
const TWO32 = 2 ** 32;
const INVALID = "This file isn't a valid zip archive.";
const MAX_DEFLATE_RATIO = 1032; // deflate can't expand more than this, so a larger declared size is a lie

export interface ZipInput {
  name: string;
  data: Blob | Uint8Array;
  crc: number;
}

const TOO_LARGE = 'The stems are too large for a zip file (4 GB limit).';

/** A zip of `entries` stored uncompressed, with a DOS timestamp of `date`. Throws a user-facing error past 4 GB. */
export function writeZip(entries: readonly ZipInput[], date = new Date()): Blob {
  const year = Math.min(Math.max(date.getFullYear(), 1980), 2107);
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const encoder = new TextEncoder();
  const parts: BlobPart[] = [];
  const central: ArrayBuffer[] = [];
  let offset = 0;
  for (const { name, data, crc } of entries) {
    const nameBytes = encoder.encode(name);
    const size = data instanceof Blob ? data.size : data.length;
    const local = new DataView(new ArrayBuffer(30 + nameBytes.length));
    local.setUint32(0, LOCAL_SIG, true);
    const dir = new DataView(new ArrayBuffer(46 + nameBytes.length));
    dir.setUint32(0, CENTRAL_SIG, true);
    dir.setUint16(4, 20, true); // version made by
    dir.setUint32(42, offset, true);
    // fields shared by both headers, at offset 4 of the local one and 6 of the central one
    for (const [view, at] of [[local, 4], [dir, 6]] as const) {
      view.setUint16(at, 20, true); // version needed
      view.setUint16(at + 2, UTF8_FLAG, true);
      view.setUint16(at + 4, 0, true); // STORE
      view.setUint16(at + 6, dosTime, true);
      view.setUint16(at + 8, dosDate, true);
      view.setUint32(at + 10, crc, true);
      view.setUint32(at + 14, size, true); // compressed
      view.setUint32(at + 18, size, true); // uncompressed
      view.setUint16(at + 22, nameBytes.length, true);
    }
    new Uint8Array(local.buffer).set(nameBytes, 30);
    new Uint8Array(dir.buffer).set(nameBytes, 46);
    parts.push(local.buffer, data as BlobPart);
    central.push(dir.buffer);
    offset += 30 + nameBytes.length + size;
  }
  const centralSize = central.reduce((sum, c) => sum + c.byteLength, 0);
  if (entries.length > 0xfffe || offset + centralSize > MAX_ZIP) throw new Error(TOO_LARGE);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, EOCD_SIG, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}

export interface ZipEntry {
  name: string;
  size: number;
  supported: boolean;
  read(): Promise<Uint8Array>;
}

const bytes = async (blob: Blob): Promise<Uint8Array> => new Uint8Array(await blob.arrayBuffer());

/** Whether `file` starts like a zip (a local file header, or the end record of an empty zip). */
export async function isZip(file: Blob): Promise<boolean> {
  const head = await bytes(file.slice(0, 4));
  return head[0] === 0x50 && head[1] === 0x4b && ((head[2] === 3 && head[3] === 4) || (head[2] === 5 && head[3] === 6));
}

const u64 = (view: DataView, at: number): number => view.getUint32(at, true) + view.getUint32(at + 4, true) * TWO32;

/** The files in a zip (directories left out). Entry data is read lazily from `file`. Malformed zips fail with a user-facing error. */
export async function readZip(file: Blob): Promise<ZipEntry[]> {
  try {
    return await parseZip(file);
  } catch (error) {
    throw error instanceof RangeError ? new Error(INVALID) : error; // a read past the end of a damaged directory
  }
}

async function parseZip(file: Blob): Promise<ZipEntry[]> {
  if (file.size < 22) throw new Error(INVALID);
  const tailStart = Math.max(0, file.size - 0x10000 - 22);
  const tail = new DataView((await file.slice(tailStart).arrayBuffer()) as ArrayBuffer);
  let eocd = tail.byteLength - 22;
  while (eocd >= 0 && !(tail.getUint32(eocd, true) === EOCD_SIG && eocd + 22 + tail.getUint16(eocd + 20, true) <= tail.byteLength)) eocd--;
  if (eocd < 0) throw new Error(INVALID);
  let count = tail.getUint16(eocd + 10, true);
  let cdSize = tail.getUint32(eocd + 12, true);
  let cdOffset = tail.getUint32(eocd + 16, true);
  if ((count === 0xffff || cdSize === MAX_ZIP || cdOffset === MAX_ZIP) && eocd >= 20 && tail.getUint32(eocd - 20, true) === LOCATOR64_SIG) {
    const recordAt = u64(tail, eocd - 20 + 8);
    const record = new DataView(await file.slice(recordAt, recordAt + 56).arrayBuffer());
    if (record.byteLength < 56 || record.getUint32(0, true) !== EOCD64_SIG) throw new Error(INVALID);
    [count, cdSize, cdOffset] = [u64(record, 32), u64(record, 40), u64(record, 48)];
  }
  if (cdOffset + cdSize > file.size) throw new Error(INVALID);
  const dir = new DataView(await file.slice(cdOffset, cdOffset + cdSize).arrayBuffer());
  const entries: ZipEntry[] = [];
  for (let at = 0, i = 0; i < count; i++) {
    if (at + 46 > dir.byteLength || dir.getUint32(at, true) !== CENTRAL_SIG) throw new Error(INVALID);
    const flags = dir.getUint16(at + 8, true);
    const method = dir.getUint16(at + 10, true);
    const [nameLen, extraLen, commentLen] = [dir.getUint16(at + 28, true), dir.getUint16(at + 30, true), dir.getUint16(at + 32, true)];
    if (at + 46 + nameLen + extraLen + commentLen > dir.byteLength) throw new Error(INVALID);
    const crc = dir.getUint32(at + 16, true);
    let compressed = dir.getUint32(at + 20, true);
    let size = dir.getUint32(at + 24, true);
    let local = dir.getUint32(at + 42, true);
    const nameBytes = new Uint8Array(dir.buffer, at + 46, nameLen);
    // zip64 extra field: the 64-bit values of the fields that hold 0xffffffff, in this order
    for (let x = at + 46 + nameLen, xEnd = x + extraLen; x + 4 <= xEnd; x += 4 + dir.getUint16(x + 2, true)) {
      if (dir.getUint16(x, true) !== 1) continue;
      let v = x + 4;
      if (size === MAX_ZIP) [size, v] = [u64(dir, v), v + 8];
      if (compressed === MAX_ZIP) [compressed, v] = [u64(dir, v), v + 8];
      if (local === MAX_ZIP) local = u64(dir, v);
    }
    at += 46 + nameLen + extraLen + commentLen;
    const name = flags & UTF8_FLAG ? new TextDecoder().decode(nameBytes) : String.fromCharCode(...nameBytes);
    if (name.endsWith('/')) continue;
    const supported = !(flags & 1) && (method === 0 || method === 8);
    entries.push({ name, size, supported, read: () => readEntry(file, { local, compressed, size, crc, method, supported, name }) });
  }
  return entries;
}

interface EntryInfo {
  local: number;
  compressed: number;
  size: number;
  crc: number;
  method: number;
  supported: boolean;
  name: string;
}

/** An entry's bytes, held to the directory's size and CRC-32 (decompression stops once it outgrows the size). */
async function readEntry(file: Blob, { local, compressed, size, crc, method, supported, name }: EntryInfo): Promise<Uint8Array> {
  if (!supported) throw new Error(`"${name}" is encrypted or uses an unsupported compression method.`);
  const header = new DataView(await file.slice(local, local + 30).arrayBuffer());
  if (header.byteLength < 30 || header.getUint32(0, true) !== LOCAL_SIG) throw new Error(INVALID);
  const start = local + 30 + header.getUint16(26, true) + header.getUint16(28, true);
  if (start + compressed > file.size) throw new Error(INVALID);
  const data = file.slice(start, start + compressed);
  const corrupt = new Error(`"${name}" is corrupt.`);
  let out: Uint8Array;
  if (method === 0) {
    if (compressed !== size) throw corrupt;
    out = await bytes(data);
  } else {
    if (size > compressed * MAX_DEFLATE_RATIO + 64) throw corrupt; // also keeps the allocation below proportional to the file
    out = new Uint8Array(size);
    let length = 0;
    const reader = data.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (length + value.length > size) throw corrupt;
        out.set(value, length);
        length += value.length;
      }
    } catch {
      await reader.cancel().catch(() => {});
      throw corrupt;
    }
    if (length !== size) throw corrupt;
  }
  if (crc32(out) !== crc) throw corrupt;
  return out;
}
