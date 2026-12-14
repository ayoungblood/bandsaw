/** Backend detection and the separation-time estimate (seeded from measurements, calibrated per device). */
import { planSegments } from './chunks.ts';
import type { Backend, Capability, StemModelId } from './types.ts';

export const SAMPLE_RATE = 44100;
const MT_EFFICIENCY = 0.2; // each extra thread adds this fraction of a thread (measured 3.75 s at 9 threads vs 10.1 s at 1)
const SPEC_SECONDS = 0.17; // JS STFT + iSTFT per segment for the `spectrogram` graph

/** Seconds per 7.8 s segment through this pipeline, measured on an Apple M3 Pro in Chrome: [webgpu, wasm with 1 thread]. */
const SEEDS: Readonly<Record<StemModelId, readonly [number, number]>> = {
  htdemucs_6s: [2.2, 10.1],
  htdemucs: [0.71 + SPEC_SECONDS, 8.3 + SPEC_SECONDS],
};

export interface Calibration {
  [key: string]: number;
}

/** Speed-up of `threads` WASM threads over one. */
export function speedup(threads: number): number {
  return 1 + (Math.max(1, threads) - 1) * MT_EFFICIENCY;
}

/** Seconds per segment on one backend, seeded or from `calibration` (stored normalized to 1 thread for wasm-mt). */
export function secondsPerSegment(model: StemModelId, backend: Backend, threads: number, calibration: Calibration = {}): number {
  const [gpu, single] = SEEDS[model];
  const stored = calibration[`${model}:${backend}`];
  const base = stored ?? (backend === 'webgpu' ? gpu : single);
  return backend === 'wasm-mt' ? base / speedup(threads) : base;
}

export function estimateSeconds(model: StemModelId, backend: Backend, threads: number, duration: number, calibration: Calibration = {}): number {
  const segments = planSegments(Math.ceil(duration * SAMPLE_RATE)).length;
  return segments * secondsPerSegment(model, backend, threads, calibration);
}

/** Folds a measured seconds-per-segment into the calibration (exponential moving average, 1-thread equivalent for wasm-mt). */
export function updateCalibration(calibration: Calibration, model: StemModelId, backend: Backend, threads: number, measured: number): Calibration {
  const key = `${model}:${backend}`;
  const value = backend === 'wasm-mt' ? measured * speedup(threads) : measured;
  const old = calibration[key];
  return { ...calibration, [key]: old === undefined ? value : 0.5 * old + 0.5 * value };
}

const STORAGE_KEY = 'bandsaw.separation.speed.v1';

export function loadCalibration(): Calibration {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    if (typeof parsed !== 'object' || parsed === null) return {};
    return Object.fromEntries(Object.entries(parsed).filter(([, v]) => typeof v === 'number' && v > 0)) as Calibration;
  } catch {
    return {};
  }
}

export function saveCalibration(calibration: Calibration): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(calibration));
  } catch {
    /* storage unavailable: the seed estimate is used next time */
  }
}

const failed = new Set<Backend>();

/** Remembers a backend that failed, so later `detect()` calls skip it for this page session. */
export function markFailed(backend: Backend): void {
  failed.add(backend);
}

export function usable(backends: readonly Backend[]): Backend[] {
  return backends.filter((b) => !failed.has(b));
}

export interface Environment {
  gpu: boolean;
  isolated: boolean;
  cores: number;
  /** `navigator.deviceMemory` in GB, where reported. */
  memory?: number;
  wasm?: boolean;
}

/** Pure backend choice from detected facts. */
export function chooseBackends({ gpu, isolated, cores, memory, wasm = true }: Environment): Capability {
  const threads = Math.max(1, cores - 2);
  if (!wasm) return { backends: [], threads, note: 'Stem separation needs WebAssembly and Web Workers, which this browser lacks.' };
  const backends: Backend[] = [];
  if (gpu) backends.push('webgpu');
  if (isolated) backends.push('wasm-mt');
  backends.push('wasm');
  const note = memory !== undefined && memory < 4 ? 'This device reports little memory; separation may fail on long tracks.' : null;
  return { backends, threads, note };
}

interface GpuAdapter {
  isFallbackAdapter?: boolean;
  info?: { isFallbackAdapter?: boolean };
}

async function hasWebGPU(): Promise<boolean> {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<GpuAdapter | null> } }).gpu;
    const adapter = await gpu?.requestAdapter();
    return !!adapter && !(adapter.isFallbackAdapter ?? adapter.info?.isFallbackAdapter);
  } catch {
    return false;
  }
}

export async function detect(): Promise<Capability> {
  const capability = chooseBackends({
    gpu: await hasWebGPU(),
    isolated: typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated && typeof SharedArrayBuffer !== 'undefined',
    cores: navigator.hardwareConcurrency || 4,
    memory: (navigator as Navigator & { deviceMemory?: number }).deviceMemory,
    wasm: typeof WebAssembly !== 'undefined' && typeof Worker !== 'undefined',
  });
  const backends = usable(capability.backends);
  const note = backends.length || !capability.backends.length ? capability.note : 'Stem separation failed on every backend in this browser.';
  return { ...capability, backends, note };
}
