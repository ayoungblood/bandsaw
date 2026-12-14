/** Web Worker: downloads/loads the model, runs one onnxruntime-web session segment by segment, overlap-adds the stems. */
import * as ort from 'onnxruntime-web/webgpu';
import { denormalize, normalize, normStats, OverlapAdd, planSegments, SEGMENT } from './chunks.ts';
import { loadModel } from './model.ts';
import { addInverse, BINS, FRAMES, PLANE, spectrogram } from './spec.ts';
import type { Backend, StemModel } from './types.ts';

export type SeparateRequest =
  | { type: 'start'; model: StemModel; backend: Backend; threads: number; left: Float32Array; right: Float32Array }
  | { type: 'cancel' };

/** `download` errors are final (no other backend helps); the rest make the main thread try the next backend. */
export type FailureStage = 'download' | 'session' | 'run' | 'invalid';

export type SeparateResponse =
  | { type: 'download'; loaded: number; total: number }
  | { type: 'prepare' }
  | { type: 'progress'; done: number; total: number; seconds: number }
  | { type: 'done'; channels: Float32Array[]; segmentSeconds: number[] }
  | { type: 'cancelled' }
  | { type: 'error'; stage: FailureStage; message: string };

// The wasm is ~29 MB, over Cloudflare Pages' file limit, so it (and its glue) load from jsDelivr at the installed version.
ort.env.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ort.env.versions.web}/dist/`;

class StageError extends Error {
  constructor(
    readonly stage: FailureStage,
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}

let cancelled = false;

function post(message: SeparateResponse, transfer: Transferable[] = []): void {
  postMessage(message, { transfer });
}

/** Runs `step`, labelling any failure with `stage`. */
async function stage<T>(name: FailureStage, step: () => T | Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (error) {
    throw new StageError(name, error);
  }
}

function assertFinite(data: ArrayLike<number>): void {
  for (let i = 0; i < data.length; i++) if (!Number.isFinite(data[i])) throw new Error('The model produced invalid (non-finite) output.');
}

async function start(request: Extract<SeparateRequest, { type: 'start' }>): Promise<void> {
  const { model, backend, threads, left, right } = request;
  let session: ort.InferenceSession | undefined;
  try {
    let lastPost = 0;
    let bytes: Uint8Array | null = await stage('download', () =>
      loadModel(model, (loaded, total) => {
        if (loaded < total && performance.now() - lastPost < 100) return; // throttle: chunks arrive far faster than the UI needs
        lastPost = performance.now();
        post({ type: 'download', loaded, total });
      }),
    );
    post({ type: 'prepare' });
    ort.env.wasm.numThreads = backend === 'wasm-mt' ? threads : 1;
    session = await stage('session', () =>
      ort.InferenceSession.create(bytes!, { executionProviders: [backend === 'webgpu' ? 'webgpu' : 'wasm'], graphOptimizationLevel: 'all' }),
    );
    bytes = null; // the session holds its own copy
    if (cancelled) return post({ type: 'cancelled' });

    const norm = normStats(left, right);
    normalize(left, norm);
    normalize(right, norm);
    const stems = model.stems.length;
    const offsets = planSegments(left.length);
    const mix = new OverlapAdd(stems, left.length);
    const segmentSeconds: number[] = [];
    const spectral = model.io === 'spectrogram';

    for (const [index, offset] of offsets.entries()) {
      if (cancelled) return post({ type: 'cancelled' });
      const t0 = performance.now();
      const wave = new Float32Array(2 * SEGMENT); // zero-padded past the end of the track
      const n = Math.min(SEGMENT, left.length - offset);
      wave.set(left.subarray(offset, offset + n), 0);
      wave.set(right.subarray(offset, offset + n), SEGMENT);
      const input = new ort.Tensor('float32', wave, [1, 2, SEGMENT]);
      const feeds: Record<string, ort.Tensor> = spectral
        ? { input, x: new ort.Tensor('float32', spectrogram(wave), [1, 4, BINS, FRAMES]) }
        : { mix: input };
      const outputs = await stage('run', () => session!.run(feeds));
      const segment = await stage('invalid', async () => {
        if (!spectral) {
          const data = outputs.stems.data as Float32Array;
          assertFinite(data);
          return data;
        }
        const time = (outputs.add_67.data as Float32Array).slice(); // time branch; the freq branch is added per stem
        const freq = outputs.output.data as Float32Array;
        assertFinite(time);
        assertFinite(freq);
        for (let s = 0; s < stems; s++) addInverse(freq, s * 4 * PLANE, time.subarray(s * 2 * SEGMENT, (s + 1) * 2 * SEGMENT));
        return time;
      });
      mix.add(offset, segment);
      for (const tensor of Object.values(outputs)) tensor.dispose();
      const seconds = (performance.now() - t0) / 1000;
      segmentSeconds.push(seconds);
      post({ type: 'progress', done: index + 1, total: offsets.length, seconds });
    }

    const channels = mix.finish();
    for (const channel of channels) denormalize(channel, norm);
    post({ type: 'done', channels, segmentSeconds }, channels.map((c) => c.buffer));
  } catch (error) {
    const failure = error instanceof StageError ? error : new StageError('run', error);
    post({ type: 'error', stage: failure.stage, message: failure.message });
  } finally {
    await session?.release().catch(() => {});
  }
}

self.onmessage = (event: MessageEvent<SeparateRequest>) => {
  if (event.data.type === 'cancel') cancelled = true;
  else void start(event.data);
};
