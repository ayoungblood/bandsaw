import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { crc32 } from '../src/bandsaw/stems/crc32.ts';

const text = (s: string) => new TextEncoder().encode(s);

describe('crc32', () => {
  it('matches known vectors', () => {
    assert.equal(crc32(new Uint8Array(0)), 0);
    assert.equal(crc32(text('a')), 0xe8b7be43);
    assert.equal(crc32(text('123456789')), 0xcbf43926);
    assert.equal(crc32(text('The quick brown fox jumps over the lazy dog')), 0x414fa339);
    assert.equal(crc32(new Uint8Array(32)), 0x190a55ad);
  });

  it('continues incrementally from a previous result', () => {
    const data = text('123456789');
    assert.equal(crc32(data.subarray(4), crc32(data.subarray(0, 4))), 0xcbf43926);
    assert.equal(crc32(new Uint8Array(0), 0xcbf43926), 0xcbf43926);
  });

  it('returns an unsigned 32-bit number', () => {
    assert.ok(crc32(text('abc')) > 0);
    assert.equal(crc32(text('abc')), 0x352441c2);
  });
});
