/** Stem separation contract shared by the separation core (separate/*) and the UI (client.ts, separate-panel.ts). */

export type StemModelId = 'htdemucs_6s' | 'htdemucs';

export interface StemModel {
  id: StemModelId;
  /** Offer-bar label, e.g. "6 stems". */
  label: string;
  /** Stem names in the model's output order. */
  stems: readonly string[];
  url: string;
  bytes: number;
  /** `waveform`: `mix` → `stems`, STFT inside the graph. `spectrogram`: waveform + JS STFT in, freq + time branches out. */
  io: 'waveform' | 'spectrogram';
}

export const MODELS: Readonly<Record<StemModelId, StemModel>> = {
  htdemucs_6s: {
    id: 'htdemucs_6s',
    label: '6 stems',
    stems: ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'],
    url: 'https://huggingface.co/kramp/htdemucs-6s-webgpu-onnx/resolve/0c850a01007f48d94900b21b49a0d0ae1a17239f/htdemucs_6s.onnx',
    bytes: 284797240,
    io: 'waveform',
  },
  htdemucs: {
    id: 'htdemucs',
    label: '4 stems',
    stems: ['drums', 'bass', 'other', 'vocals'],
    url: 'https://huggingface.co/timcsy/demucs-web-onnx/resolve/92e33df61cfc9eb820272aaa62d2ef6dcf4d950d/htdemucs_embedded.onnx',
    bytes: 180534758,
    io: 'spectrogram',
  },
};

export const DEFAULT_MODEL: StemModelId = 'htdemucs_6s';

/** In fallback order. `wasm-mt` needs cross-origin isolation. */
export type Backend = 'webgpu' | 'wasm-mt' | 'wasm';

export interface Capability {
  /** Backends to try, best first; empty when separation can't run here. */
  backends: Backend[];
  /** Threads `wasm-mt` would use. */
  threads: number;
  /** User-facing reason when `backends` is empty (or a caveat, e.g. low memory). */
  note: string | null;
}

export interface Estimate {
  backend: Backend;
  seconds: number;
  /** Model bytes still to download; 0 when cached. */
  downloadBytes: number;
}

export type SeparationProgress =
  | { phase: 'download'; loaded: number; total: number }
  | { phase: 'prepare'; backend: Backend }
  | { phase: 'separate'; backend: Backend; done: number; total: number; etaSeconds: number | null }
  | { phase: 'finish' };

export interface Stem {
  name: string;
  /** Stereo, at the input buffer's sample rate and length. */
  channels: [Float32Array, Float32Array];
}

export interface SeparationResult {
  model: StemModelId;
  backend: Backend;
  stems: Stem[];
  /** Wall-clock seconds for the separation itself (download excluded). */
  seconds: number;
}

export interface Separator {
  detect(): Promise<Capability>;
  estimate(model: StemModelId, duration: number, capability: Capability): Promise<Estimate>;
  /**
   * Separates `buffer` (any sample rate, mono or stereo). Downloads and caches the model first if needed, then tries
   * `capability.backends` in order, falling back on a session error or non-finite output. Rejects with a
   * DOMException named 'AbortError' when `signal` aborts, and with a user-facing Error otherwise.
   */
  separate(
    buffer: AudioBuffer,
    model: StemModelId,
    capability: Capability,
    onprogress: (progress: SeparationProgress) => void,
    signal: AbortSignal,
  ): Promise<SeparationResult>;
}
