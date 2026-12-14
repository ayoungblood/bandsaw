import TempoWorker from './tempo.worker.ts?worker';
import type { TempoRequest } from './tempo.worker.ts';
import type { AutoResult } from './types.ts';

const cache = new WeakMap<Float32Array, AutoResult>();

/**
 * Auto tempo analysis in a Web Worker. Posts a copy of `mono` (the caller's array stays usable), caches the
 * result per array (treat it as read-only), and on abort terminates the worker and rejects with an AbortError.
 */
export function analyzeTempo(mono: Float32Array, sampleRate: number, signal?: AbortSignal): Promise<AutoResult> {
  const cached = cache.get(mono);
  if (cached) return Promise.resolve(cached);
  return new Promise((resolve, reject) => {
    const aborted = () => new DOMException('Tempo analysis aborted', 'AbortError');
    if (signal?.aborted) return reject(aborted());
    const worker = new TempoWorker();
    const done = () => {
      worker.terminate();
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      done();
      reject(aborted());
    };
    signal?.addEventListener('abort', onAbort);
    worker.onmessage = (e: MessageEvent<AutoResult>) => {
      done();
      cache.set(mono, e.data);
      resolve(e.data);
    };
    worker.onerror = (e) => {
      done();
      reject(new Error(`Tempo analysis failed: ${e.message}`));
    };
    const copy = mono.slice();
    const request: TempoRequest = { mono: copy, sampleRate };
    worker.postMessage(request, [copy.buffer]);
  });
}
