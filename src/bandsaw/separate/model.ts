/** Model download with progress, cached in Cache Storage by URL (works on the main thread and in workers). */
import type { StemModel } from './types.ts';

const CACHE_NAME = 'bandsaw-models-v1';

async function openCache(): Promise<Cache | null> {
  try {
    return await caches.open(CACHE_NAME);
  } catch {
    return null; // no Cache Storage (private mode, insecure context): download every time
  }
}

export async function isCached(model: StemModel): Promise<boolean> {
  try {
    return !!(await caches.match(model.url, { cacheName: CACHE_NAME }));
  } catch {
    return false;
  }
}

/** Drops the cached model, so the next attempt downloads it again. */
async function evictModel(model: StemModel): Promise<void> {
  try {
    await (await openCache())?.delete(model.url);
  } catch {
    /* nothing more to do */
  }
}

/**
 * Reads `response` into one buffer, reporting progress. The pinned size is the only check: Content-Length is unreliable
 * (absent when chunked, the encoded size when compressed), and a truncated body must never be cached.
 */
async function readBody(response: Response, model: StemModel, onprogress: (loaded: number, total: number) => void): Promise<Uint8Array> {
  if (!response.body) throw new Error('The model download returned no data.');
  const buffer = new Uint8Array(model.bytes);
  let loaded = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (loaded + value.length > buffer.length) {
      await reader.cancel();
      throw new Error('The model download was larger than expected.');
    }
    buffer.set(value, loaded);
    loaded += value.length;
    onprogress(loaded, buffer.length);
  }
  if (loaded !== buffer.length) throw new Error('The model download was cut short.');
  return buffer;
}

/** Returns the model bytes from the cache, or downloads (and caches) them. Cache failures never fail the load. */
export async function loadModel(model: StemModel, onprogress: (loaded: number, total: number) => void): Promise<Uint8Array> {
  const cache = await openCache();
  try {
    const hit = await cache?.match(model.url);
    if (hit) return await readBody(hit, model, onprogress);
  } catch {
    await evictModel(model); // unreadable or wrong-sized entry: download again
  }
  let response: Response;
  try {
    response = await fetch(model.url);
  } catch {
    throw new Error('Could not download the separation model. Check your connection.');
  }
  if (!response.ok) throw new Error(`Could not download the separation model (HTTP ${response.status}).`);
  const bytes = await readBody(response, model, onprogress);
  try {
    await cache?.put(model.url, new Response(bytes as BodyInit, { headers: { 'Content-Length': String(bytes.length) } }));
  } catch {
    /* quota exceeded or storage blocked: continue uncached */
  }
  return bytes;
}
