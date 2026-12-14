import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { loadModel } from '../src/bandsaw/separate/model.ts';
import type { StemModel } from '../src/bandsaw/separate/types.ts';

const model: StemModel = { id: 'htdemucs', label: '', stems: [], url: 'https://example.test/m.onnx', bytes: 8, io: 'waveform' };
const good = Uint8Array.from({ length: 8 }, (_, i) => i);

// Minimal Cache Storage and fetch stand-ins
const store = new Map<string, Uint8Array>();
let served: Uint8Array;
let fetches: number;
const cache = {
  match: async (url: string) => (store.has(url) ? new Response(store.get(url) as BodyInit) : undefined),
  put: async (url: string, response: Response) => void store.set(url, new Uint8Array(await response.arrayBuffer())),
  delete: async (url: string) => store.delete(url),
};
const globals = globalThis as unknown as Record<string, unknown>;

describe('loadModel', () => {
  beforeEach(() => {
    store.clear();
    fetches = 0;
    served = good;
    globals.caches = { open: async () => cache };
    globals.fetch = async () => (fetches++, new Response(served as BodyInit)); // no Content-Length, like a chunked response
  });
  afterEach(() => {
    delete globals.caches;
    delete globals.fetch;
  });

  it('downloads, caches and then serves from the cache', async () => {
    assert.deepEqual(await loadModel(model, () => {}), good);
    assert.deepEqual(await loadModel(model, () => {}), good);
    assert.equal(fetches, 1);
  });

  it('refuses (and does not cache) a truncated or oversized download', async () => {
    served = good.subarray(0, 5);
    await assert.rejects(loadModel(model, () => {}), /cut short/);
    served = new Uint8Array(9);
    await assert.rejects(loadModel(model, () => {}), /larger than expected/);
    assert.equal(store.size, 0);
  });

  it('replaces a wrong-sized cache entry with a fresh download', async () => {
    store.set(model.url, good.subarray(0, 3));
    assert.deepEqual(await loadModel(model, () => {}), good);
    assert.deepEqual(store.get(model.url), good);
  });
});
