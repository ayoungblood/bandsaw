import { FFT, nextPow2 } from '../dsp/fft.ts';
import { MODELS, type Separator, type Stem } from './types.ts';

/** Stem k is the band between crossover k-1 and k; the first stem is below the first crossover, the last above the final one. */
const CROSSOVERS = [100, 300, 900, 2700, 8100];
const EDGE = 1 / 6; // octaves either side of a crossover over which a band fades into the next
const STEP_MS = 100;

/** Share of frequency `f` below crossover `hz`: 1 well below, 0 well above, a raised-cosine fade over ±EDGE octaves. */
const below = (f: number, hz: number) => {
  const x = Math.min(1, Math.max(-1, Math.log2(f / hz) / EDGE));
  return 0.5 * (1 - Math.sin((Math.PI / 2) * x));
};

/**
 * Splits `x` into bands in the frequency domain (zero phase). Band k weighs each frequency by below(c_k) - below(c_k-1), so
 * the bands sum back to the input, and a tone more than EDGE octaves from a crossover lands in one stem only.
 */
export function bands(x: Float32Array, sampleRate: number, count: number): Float32Array[] {
  const size = nextPow2(x.length);
  const fft = new FFT(size);
  const re = new Float32Array(size);
  const im = new Float32Array(size);
  re.set(x);
  fft.forward(re, im);
  const cuts = CROSSOVERS.slice(0, count - 1);
  return Array.from({ length: count }, (_, k) => {
    const [r, i] = [new Float32Array(size), new Float32Array(size)];
    for (let j = 0; j <= size / 2; j++) {
      const f = (j * sampleRate) / size;
      const w = (k < cuts.length ? below(f, cuts[k]) : 1) - (k > 0 ? below(f, cuts[k - 1]) : 0);
      r[j] = re[j] * w;
      i[j] = im[j] * w;
      if (j > 0 && j < size / 2) [r[size - j], i[size - j]] = [re[size - j] * w, im[size - j] * w];
    }
    fft.inverse(r, i);
    return r.slice(0, x.length);
  });
}

/**
 * DEV/test only (loaded when `window.__bandsawFakeSeparator` is set): "separates" by splitting each channel into
 * frequency bands (`bands`), one per stem in order, with progress events over ~1.5 s. Deterministic; honors the AbortSignal.
 * Mode `unsupported` has no backend; `error` fails once the download is done.
 */
export function createFakeSeparator(mode: 'ok' | 'unsupported' | 'error' = 'ok'): Separator {
  return {
    detect: async () => (mode === 'unsupported' ? { backends: [], threads: 0, note: 'No WebGPU or WebAssembly here.' } : { backends: ['webgpu'], threads: 4, note: null }),
    estimate: async (model) => ({ backend: 'webgpu', seconds: 70, downloadBytes: MODELS[model].bytes }),
    async separate(buffer, model, capability, onprogress, signal) {
      const { stems: names, bytes } = MODELS[model];
      const backend = capability.backends[0];
      const step = (ms: number) =>
        new Promise<void>((resolve, reject) => {
          const cancelled = () => new DOMException('Separation cancelled', 'AbortError');
          if (signal.aborted) return reject(cancelled());
          const timer = setTimeout(resolve, ms);
          signal.addEventListener('abort', () => (clearTimeout(timer), reject(cancelled())), { once: true });
        });
      for (let i = 1; i <= 4; i++) {
        onprogress({ phase: 'download', loaded: (bytes * i) / 4, total: bytes });
        await step(STEP_MS);
      }
      if (mode === 'error') throw new Error('The separation model failed to run (fake).');
      onprogress({ phase: 'prepare', backend });
      await step(STEP_MS);
      const total = 10;
      for (let done = 0; done < total; done++) {
        onprogress({ phase: 'separate', backend, done, total, etaSeconds: ((total - done) * STEP_MS) / 1000 });
        await step(STEP_MS);
      }
      const left = buffer.getChannelData(0);
      const first = bands(left, buffer.sampleRate, names.length);
      const second = buffer.numberOfChannels > 1 ? bands(buffer.getChannelData(1), buffer.sampleRate, names.length) : first.map((x) => x.slice());
      const split = [first, second];
      const stems = names.map((name, k): Stem => ({ name, channels: [split[0][k], split[1][k]] }));
      onprogress({ phase: 'finish' });
      return { model, backend, stems, seconds: (4 + 1 + total) * (STEP_MS / 1000) };
    },
  };
}
