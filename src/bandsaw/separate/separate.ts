/** Main-thread side of stem separation: resampling, worker lifecycle, backend fallback, cancel and calibration. */
import { detect, estimateSeconds, loadCalibration, markFailed, SAMPLE_RATE, saveCalibration, updateCalibration, usable } from './capability.ts';
import { isCached } from './model.ts';
import { resample } from './resample.ts';
import type { FailureStage, SeparateRequest, SeparateResponse } from './separate.worker.ts';
import { MODELS, type Backend, type Capability, type SeparationProgress, type SeparationResult, type Separator, type StemModelId } from './types.ts';

const abortError = () => new DOMException('Stem separation aborted', 'AbortError');

class BackendError extends Error {
  constructor(
    readonly stage: FailureStage,
    message: string,
  ) {
    super(message);
  }
}

interface Attempt {
  channels: Float32Array[];
  segmentSeconds: number[];
  seconds: number;
}

/** One backend attempt in its own worker (ORT fixes its thread count at first use). Resolves with the 44.1 kHz stems. */
async function attempt(
  backend: Backend,
  threads: number,
  modelId: StemModelId,
  left: Float32Array,
  right: Float32Array,
  onprogress: (progress: SeparationProgress) => void,
  signal: AbortSignal,
): Promise<Attempt> {
  const { default: SeparateWorker } = await import('./separate.worker.ts?worker');
  if (signal.aborted) throw abortError();
  return new Promise((resolve, reject) => {
    const worker = new SeparateWorker();
    const segmentSeconds: number[] = [];
    let started = 0;
    const finish = () => {
      worker.terminate();
      signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      finish();
      reject(abortError());
    };
    signal.addEventListener('abort', onAbort);
    worker.onmessage = ({ data }: MessageEvent<SeparateResponse>) => {
      switch (data.type) {
        case 'download':
          return onprogress({ phase: 'download', loaded: data.loaded, total: data.total });
        case 'prepare':
          started = performance.now();
          return onprogress({ phase: 'prepare', backend });
        case 'progress': {
          segmentSeconds.push(data.seconds);
          const steady = segmentSeconds.length > 1 ? segmentSeconds.slice(1) : segmentSeconds; // the first run includes warm-up
          const perSegment = steady.reduce((a, b) => a + b, 0) / steady.length;
          return onprogress({ phase: 'separate', backend, done: data.done, total: data.total, etaSeconds: (data.total - data.done) * perSegment });
        }
        case 'done':
          finish();
          return resolve({ channels: data.channels, segmentSeconds: data.segmentSeconds, seconds: (performance.now() - started) / 1000 });
        case 'cancelled':
          finish();
          return reject(abortError());
        case 'error':
          finish();
          return reject(new BackendError(data.stage, data.message));
      }
    };
    worker.onerror = (event) => {
      finish();
      reject(new BackendError('session', event.message || 'The separation worker failed to start.'));
    };
    const request: SeparateRequest = { type: 'start', model: MODELS[modelId], backend, threads, left, right };
    worker.postMessage(request, [left.buffer, right.buffer]);
  });
}

/** Seconds per segment for calibration; drops the first (warm-up) run when there are enough segments. */
function steadySeconds(segmentSeconds: number[]): number {
  const steady = segmentSeconds.length >= 3 ? segmentSeconds.slice(1) : segmentSeconds;
  return steady.reduce((a, b) => a + b, 0) / steady.length;
}

export function createSeparator(): Separator {
  return {
    detect,

    async estimate(model, duration, capability) {
      const backend = usable(capability.backends)[0] ?? 'wasm';
      const seconds = estimateSeconds(model, backend, capability.threads, duration, loadCalibration());
      return { backend, seconds, downloadBytes: (await isCached(MODELS[model])) ? 0 : MODELS[model].bytes };
    },

    async separate(buffer, modelId, capability: Capability, onprogress, signal): Promise<SeparationResult> {
      if (signal.aborted) throw abortError();
      const backends = usable(capability.backends);
      if (!backends.length) throw new Error(capability.note ?? 'Stem separation is not available in this browser.');
      const model = MODELS[modelId];

      const length = Math.max(1, Math.ceil((buffer.length * SAMPLE_RATE) / buffer.sampleRate));
      const source = Array.from({ length: Math.min(buffer.numberOfChannels, 2) }, (_, c) => buffer.getChannelData(c));
      const [left, right = left.slice()] = await resample(source, buffer.sampleRate, SAMPLE_RATE, length); // mono is duplicated to both channels
      if (signal.aborted) throw abortError();

      let failure = 'no backend available';
      const failed: Backend[] = [];
      for (const [i, backend] of backends.entries()) {
        const last = i === backends.length - 1; // earlier attempts get copies, since posting transfers the buffers
        let result: Attempt;
        try {
          result = await attempt(backend, capability.threads, modelId, last ? left : left.slice(), last ? right : right.slice(), onprogress, signal);
        } catch (error) {
          if (signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) throw abortError();
          const { stage, message } = error instanceof BackendError ? error : new BackendError('run', String(error));
          if (stage === 'download') throw new Error(message);
          failed.push(backend);
          failure = `${backend}: ${message}`;
          continue;
        }
        // Only a backend that failed where a later one worked is skipped from now on. When every one fails, the cause is
        // likely shared (network, memory), so the next run tries them all again.
        failed.forEach(markFailed);
        saveCalibration(updateCalibration(loadCalibration(), modelId, backend, capability.threads, steadySeconds(result.segmentSeconds)));

        onprogress({ phase: 'finish' });
        const stems = [];
        for (const [s, name] of model.stems.entries()) {
          const [l, r] = result.channels.slice(2 * s, 2 * s + 2);
          result.channels[2 * s] = result.channels[2 * s + 1] = new Float32Array(0); // release the 44.1 kHz copy
          const channels = await resample([l, r], SAMPLE_RATE, buffer.sampleRate, buffer.length);
          if (signal.aborted) throw abortError();
          stems.push({ name, channels: channels as [Float32Array, Float32Array] });
        }
        return { model: modelId, backend, stems, seconds: result.seconds };
      }
      throw new Error(`Stem separation failed (${failure}).`);
    },
  };
}
