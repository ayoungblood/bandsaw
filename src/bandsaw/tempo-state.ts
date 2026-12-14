import { autoGrid, isCompound } from './tempo/downbeat.ts';
import { doubleTime, fitManual, halfTime, shiftDownbeat } from './tempo/fit.ts';
import { fromManual, snap, type SnapLimit } from './tempo/grid.ts';
import { alignToTap, TapTempo } from './tempo/tap.ts';
import type { AutoResult, Grid, ManualTempo, SnapResolution, TimeSignature } from './tempo/types.ts';

export const MIN_BPM = 20;
export const MAX_BPM = 300;
export const UNITS = [2, 4, 8, 16];

export type TempoMode = 'off' | 'manual' | 'auto';
/** Auto corrections, applied in order to the detected grid: ×2, ÷2, or a downbeat shift in beats. */
export type Correction = 'double' | 'half' | -1 | 1;

export interface TempoState {
  mode: TempoMode;
  sig: TimeSignature;
  manual: ManualTempo;
  auto: { status: 'idle' | 'analyzing' | 'done' | 'error'; result: AutoResult | null; grid: Grid | null };
  snap: SnapResolution;
  click: { on: boolean; level: number };
  notes: boolean; // note bars under the waveform
  chords: boolean; // the chord lane under the ruler
}

const MANUAL: ManualTempo = { bpm: 120, offset: 0 };
const AUTO_IDLE: TempoState['auto'] = { status: 'idle', result: null, grid: null };

/** Auto analysis (`analyzeTempo` in the app; injected so tests can run without a worker). */
export type Analyze = (mono: Float32Array, sampleRate: number, signal?: AbortSignal) => Promise<AutoResult>;

const clamp = (x: number, min: number, max: number) => Math.min(Math.max(x, min), max);

/** BPM limits for a signature (or grid). BPM counts eighths in compound meters, so their range is three times the pulse's. */
export function bpmRange(sig: TimeSignature): [number, number] {
  const k = isCompound(sig) ? 3 : 1;
  return [k * MIN_BPM, k * MAX_BPM];
}
const clampBpm = (bpm: number, sig: TimeSignature) => clamp(bpm, ...bpmRange(sig));
const usable = (g: Grid | null) => (g && g.beats.length > 1 ? g : null);
const inverse = (c: Correction): Correction => (c === 'double' ? 'half' : c === 'half' ? 'double' : (-c as Correction));

/** Mean tempo of a grid's beats, in BPM (0 with fewer than two beats). */
export function averageBpm(g: Grid): number {
  const n = g.beats.length;
  return n > 1 ? (60 * (n - 1)) / (g.beats[n - 1] - g.beats[0]) : 0;
}

/** `g` corrected by `c`, or null when ×2/÷2 would leave fewer than two beats or the BPM range. */
export function corrected(g: Grid, c: Correction): Grid | null {
  if (typeof c === 'number') return shiftDownbeat(g, c);
  const next = usable(c === 'double' ? doubleTime(g) : halfTime(g));
  const bpm = next ? averageBpm(next) : 0;
  const [min, max] = bpmRange(g);
  return bpm >= min && bpm <= max ? next : null;
}

/** Straight-line fit of an Auto grid for Manual, with the BPM clamped to its range. */
const fitted = (g: Grid): ManualTempo => {
  const m = fitManual(g);
  return { bpm: clampBpm(m.bpm, g), offset: m.offset };
};

/**
 * Tempo settings plus the derived current grid, with subscribe → DOM like the engine. A new file resets the
 * tempo values (and cancels analysis); mode, signature, snap, click, notes and chords settings are kept. Auto analysis runs
 * in a worker whenever Auto is selected with a file loaded and no result yet. An Auto result with fewer than
 * two beats gives no grid.
 */
export class TempoStore {
  #state: TempoState = {
    mode: 'off',
    sig: { beatsPerBar: 4, unit: 4 },
    manual: MANUAL,
    auto: AUTO_IDLE,
    snap: 'beat',
    click: { on: false, level: 0.5 },
    notes: true,
    chords: true,
  };
  #grid: Grid | null = null;
  #audio: { mono: Float32Array; sampleRate: number; duration: number } | null = null;
  #fixes: Correction[] = [];
  #abort: AbortController | null = null;
  #edited = false; // Manual values changed by the user since the file loaded
  #taps = new TapTempo();
  #listeners = new Set<(state: TempoState) => void>();

  constructor(private analyze: Analyze) {}

  get state(): TempoState {
    return this.#state;
  }

  /** The grid for the current mode: null when Off, without a file, or before Auto has a result. */
  get grid(): Grid | null {
    return this.#grid;
  }

  get loaded(): boolean {
    return this.#audio !== null;
  }

  subscribe(listener: (state: TempoState) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  load(mono: Float32Array, sampleRate: number, duration: number): void {
    this.#abort?.abort();
    this.#abort = null;
    this.#audio = { mono, sampleRate, duration };
    this.#fixes = [];
    this.#edited = false;
    this.#taps.reset();
    this.#set({ manual: MANUAL, auto: AUTO_IDLE });
  }

  /** Auto → Manual pre-fills Manual from the Auto grid while the user hasn't edited the Manual values. */
  setMode(mode: TempoMode): void {
    const { auto } = this.#state;
    const prefill = mode === 'manual' && this.#state.mode === 'auto' && auto.grid && !this.#edited;
    this.#set({
      mode,
      auto: auto.status === 'error' ? AUTO_IDLE : auto, // switching back to Auto retries
      ...(prefill && { manual: fitted(auto.grid!) }),
    });
  }

  /** Runs a failed Auto analysis again. */
  retry(): void {
    if (this.#state.auto.status === 'error') this.#set({ auto: AUTO_IDLE });
  }

  setSig({ beatsPerBar = this.#state.sig.beatsPerBar, unit = this.#state.sig.unit }: Partial<TimeSignature>): void {
    if (!Number.isFinite(beatsPerBar) || !UNITS.includes(unit)) return;
    this.#set({ sig: { beatsPerBar: clamp(Math.round(beatsPerBar), 1, 16), unit } });
  }

  setManual({ bpm = this.#state.manual.bpm, offset = this.#state.manual.offset }: Partial<ManualTempo>): void {
    if (!Number.isFinite(bpm) || !Number.isFinite(offset)) return;
    this.#edited = true;
    this.#set({ manual: { bpm: clampBpm(bpm, this.#state.sig), offset } });
  }

  setSnap(snap: SnapResolution): void {
    this.#set({ snap }, false);
  }

  setClick(click: Partial<TempoState['click']>): void {
    this.#set({ click: { ...this.#state.click, ...click } }, false);
  }

  setNotes(notes: boolean): void {
    this.#set({ notes }, false);
  }

  setChords(chords: boolean): void {
    this.#set({ chords }, false);
  }

  /**
   * Applies an Auto correction; ×2/÷2 are ignored when they would leave the BPM range or fewer than two beats.
   * The inverse of the last correction undoes it, so ×2 then ÷2 restores the detected grid exactly.
   */
  correct(c: Correction): void {
    const g = this.#state.auto.grid;
    if (!g || !corrected(g, c)) return;
    if (this.#fixes.at(-1) === inverse(c)) this.#fixes.pop();
    else this.#fixes.push(c);
    this.#set({});
  }

  /** Switches to Manual with a straight-line fit of the Auto grid. */
  editInManual(): void {
    const g = this.#state.auto.grid;
    if (!g) return;
    this.#set({ mode: 'manual', manual: fitted(g) });
  }

  /** Tap tempo (Manual only), in track time: from the 4th tap, sets the BPM and moves the nearest beat onto the tap. */
  tap(trackTime: number, nowMs: number): void {
    if (this.#state.mode !== 'manual' || !this.#audio) return;
    const bpm = this.#taps.tap(trackTime, nowMs);
    if (bpm === null) return;
    this.#edited = true;
    this.#set({ manual: alignToTap({ ...this.#state.manual, bpm: clampBpm(bpm, this.#state.sig) }, trackTime) });
  }

  /** `t` snapped to the grid at the current resolution, within `limit` (unchanged without a grid or with snap off). */
  snap(t: number, limit?: SnapLimit): number {
    const g = this.#grid;
    return g && this.#state.snap !== 'off' ? snap(g, t, this.#state.snap, limit) : t;
  }

  #set(patch: Partial<TempoState>, regrid = true): void {
    this.#state = { ...this.#state, ...patch };
    if (regrid) this.#regrid();
    this.#analyze();
    for (const listener of this.#listeners) listener(this.#state);
  }

  #regrid(): void {
    const s = this.#state;
    const result = s.auto.result;
    // Re-check each correction against the new signature; drop those it puts out of range.
    let auto = usable(result && autoGrid(result, s.sig));
    if (auto) {
      const kept: Correction[] = [];
      for (const c of this.#fixes) {
        const next = corrected(auto, c);
        if (!next) continue;
        auto = next;
        kept.push(c);
      }
      this.#fixes = kept;
    }
    this.#state = { ...s, auto: { ...s.auto, grid: auto } };
    const audio = this.#audio;
    this.#grid = !audio ? null : s.mode === 'manual' ? fromManual(s.manual, s.sig, audio.duration) : s.mode === 'auto' ? auto : null;
  }

  #analyze(): void {
    const { mode, auto } = this.#state;
    const audio = this.#audio;
    if (mode !== 'auto' || !audio || auto.status !== 'idle') return;
    const abort = (this.#abort = new AbortController());
    this.#state = { ...this.#state, auto: { ...auto, status: 'analyzing' } };
    this.analyze(audio.mono, audio.sampleRate, abort.signal).then(
      (result) => abort.signal.aborted || this.#set({ auto: { status: 'done', result, grid: null } }),
      () => abort.signal.aborted || this.#set({ auto: { status: 'error', result: null, grid: null } }),
    );
  }
}
