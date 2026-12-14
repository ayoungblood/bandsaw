import { mixToMono } from '../dsp/buffer.ts';
import type { Cycle } from '../dsp/cycle.ts';
import { clampTranspose, NO_TRANSPOSE, transposeCents, type Transpose } from '../dsp/transpose.ts';
import type { BeatSource } from '../tempo/types.ts';

export const MIN_RATE = 0.25;
export const MAX_RATE = 1;
export const RATE_STEP = 0.05;
export const MIN_GRAIN_MS = 20;
export const MAX_GRAIN_MS = 100;
export const DEFAULT_GRAIN_MS = 50;
export const MAX_SECONDS = 600; // longest file accepted, plus 0.5 s for encoder padding (memory scales with length)

/** Grain loops a short Hann-windowed slice; Cycle loops one detected wave period, falling back to the grain. */
export type ScrubMode = 'grain' | 'cycle';

export interface LoopRegion {
  a: number; // seconds, always < b
  b: number;
  enabled: boolean;
}

export interface EngineState {
  loaded: boolean;
  fileName: string | null;
  duration: number;
  sampleRate: number;
  playing: boolean;
  rate: number;
  /** Pitch shift of everything heard but the metronome; resets with each file. */
  transpose: Transpose;
  loop: LoopRegion | null;
  grainActive: boolean;
  grainCenter: number; // seconds, meaningful while grainActive
  grainMs: number;
  scrubMode: ScrubMode;
  grainCycle: Cycle | null; // the looped period while grainActive in Cycle mode; null when falling back to the grain
}

const MIN_LOOP_SECONDS = 0.01;

/**
 * Where playback is heard: source position `anchorPos` at AudioContext time `anchorTime`, advancing at
 * `rate` track-seconds per context-second, wrapping from `loop.b` to `loop.a` when looping.
 */
export interface Timeline {
  playing: boolean;
  anchorTime: number;
  anchorPos: number;
  rate: number;
  loop: { a: number; b: number } | null;
  duration: number;
}

/** What Engine needs from Playback / GrainPlayer / AudioContext, so tests can inject fakes. */
export interface PlaybackLike {
  onEnded: (() => void) | null;
  readonly duration: number;
  readonly position: number;
  readonly playing: boolean;
  readonly timeline: Timeline;
  setBuffer(buffer: AudioBuffer): Promise<void>;
  /** Swaps the audio for these tracks (stereo or mono; may be detached) without moving the playhead or changing play state. */
  setTracks(tracks: Float32Array[][], gains: number[]): Promise<void>;
  setTrackGains(gains: number[]): void;
  play(): void;
  pause(): void;
  seek(seconds: number): void;
  setRate(rate: number): void;
  /** Pitch shift in cents (fractional semitones in the stretcher); the pitch changes without moving the playhead. */
  setTranspose(cents: number): void;
  setLoop(loop: { a: number; b: number } | null): void;
}

export interface GrainLike {
  setSource(mono: Float32Array): void;
  setPosition(seconds: number): void;
  setGrainLength(ms: number): void;
  setCycle(cycle: Cycle | null): void;
  /** Pitch shift in cents: grains and cycles are read at 2 ** (cents / 1200). */
  setTranspose(cents: number): void;
  start(): void;
  stop(): void;
}

/** The metronome: Engine calls `resync` after every change to playback timing. */
export interface ClickLike {
  setSource(source: BeatSource | null): void;
  setLevel(level: number): void;
  resync(): void;
}

/** Finds the wave period at a position (`CycleFinder` in dsp/cycle.ts); built per file by Engine's `cycles` factory. */
export interface CycleFinderLike {
  find(seconds: number): Cycle | null;
}

export interface ContextLike {
  resume(): Promise<void>;
  decodeAudioData(data: ArrayBuffer): Promise<AudioBuffer>;
}

const clamp = (x: number, min: number, max: number) => Math.min(Math.max(x, min), max);

/**
 * Owns the AudioContext, Playback and GrainPlayer (built by `createEngine` in create.ts). The UI talks only to this.
 * Subscribers are notified on every state change (not on position changes; poll `position` per frame).
 */
export class Engine {
  private listeners = new Set<(state: EngineState) => void>();
  private monoData: Float32Array | null = null;
  private audioBuffer: AudioBuffer | null = null;
  private fileName: string | null = null;
  private sampleRate = 0;
  private rate = MAX_RATE;
  private transpose = NO_TRANSPOSE;
  private loop: LoopRegion | null = null;
  private grainActive = false;
  private grainCenter = 0;
  private grainMs = DEFAULT_GRAIN_MS;
  private scrubMode: ScrubMode = 'grain';
  private grainCycle: Cycle | null = null;
  private finder: CycleFinderLike | null = null;
  private wasPlaying = false; // playing when the grain started, so stopGrain resumes
  private loadId = 0;
  private swaps = 0; // loads between stopping the old file and installing the new one

  constructor(
    private ctx: ContextLike,
    private playback: PlaybackLike,
    private grain: GrainLike,
    private click: ClickLike,
    private cycles: (mono: Float32Array, sampleRate: number) => CycleFinderLike,
  ) {
    playback.onEnded = () => {
      this.click.resync();
      this.notify();
    };
    grain.setGrainLength(this.grainMs);
  }

  get state(): EngineState {
    return {
      loaded: this.monoData !== null,
      fileName: this.fileName,
      duration: this.playback.duration,
      sampleRate: this.sampleRate,
      playing: this.playback.playing,
      rate: this.rate,
      transpose: this.transpose,
      loop: this.loop && { ...this.loop },
      grainActive: this.grainActive,
      grainCenter: this.grainCenter,
      grainMs: this.grainMs,
      scrubMode: this.scrubMode,
      grainCycle: this.grainCycle && { ...this.grainCycle },
    };
  }

  /** Live playback position in seconds. */
  get position(): number {
    return this.playback.position;
  }

  /** Mono mixdown of the loaded file (the original mix, whatever is audible), for waveform and tempo analysis. */
  get mono(): Float32Array | null {
    return this.monoData;
  }

  /** The decoded file; read-only (its channels are not copied). */
  get buffer(): AudioBuffer | null {
    return this.audioBuffer;
  }

  subscribe(listener: (state: EngineState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Decodes encoded audio at the context's sample rate (the data is detached). Rejects if it can't be decoded. */
  decode(data: ArrayBuffer): Promise<AudioBuffer> {
    this.resume();
    return this.ctx.decodeAudioData(data);
  }

  /** Decodes and loads a file. Rejects with a user-facing message on failure. */
  async load(file: File): Promise<void> {
    const id = ++this.loadId;
    let audio: AudioBuffer;
    try {
      audio = await this.decode(await file.arrayBuffer());
    } catch {
      throw new Error(`Couldn’t decode “${file.name}”. Try MP3, WAV, FLAC or M4A.`);
    }
    if (id !== this.loadId) return; // superseded by a newer load
    await this.install(audio, file.name, id);
  }

  /** Loads already decoded audio (shown under `name`). */
  loadBuffer(audio: AudioBuffer, name: string): Promise<void> {
    this.resume();
    return this.install(audio, name, ++this.loadId);
  }

  /** Supersedes any load in progress, e.g. while a newer file is still being read or unzipped. */
  cancelLoad(): void {
    this.loadId++;
  }

  private async install(audio: AudioBuffer, name: string, id: number): Promise<void> {
    if (audio.duration > MAX_SECONDS + 0.5) throw new Error(`“${name}” is longer than ${MAX_SECONDS / 60} minutes, the longest file bandsaw opens.`);
    const mono = mixToMono(audio);
    this.stopGrainNow();
    this.applyTranspose(NO_TRANSPOSE);
    this.wasPlaying = false;
    this.swaps++; // the old file is still in monoData while the buffer loads, so scrubs are refused
    try {
      const loading = this.playback.setBuffer(audio);
      this.click.resync(); // setBuffer stops playback synchronously
      await loading;
    } finally {
      this.swaps--;
    }
    if (id !== this.loadId) return;
    this.grain.setSource(mono);
    this.monoData = mono;
    this.audioBuffer = audio;
    this.finder = this.cycles(mono, audio.sampleRate);
    this.fileName = name;
    this.sampleRate = audio.sampleRate;
    this.loop = null;
    this.playback.setLoop(null);
    this.click.resync();
    this.notify();
  }

  /**
   * Replaces the audio with `tracks` (see `PlaybackLike.setTracks`), e.g. the mix plus separated stems, all as long as the
   * loaded file. Scrubs are refused meanwhile. `gains` set which tracks are heard; change them later with `setTrackGains`.
   */
  async setTracks(tracks: Float32Array[][], gains: number[]): Promise<void> {
    if (!this.monoData) return;
    const id = this.loadId;
    this.swaps++;
    try {
      await this.playback.setTracks(tracks, gains);
    } finally {
      this.swaps--;
    }
    if (id !== this.loadId) return;
    this.click.resync();
    this.notify();
  }

  /** Per-track playback gains (0 mutes), ramped over ~10 ms. */
  setTrackGains(gains: number[]): void {
    this.playback.setTrackGains(gains);
  }

  /**
   * Points scrubbing at what is heard: the mono mix of the audible tracks (equal in length to the file). `mono` is
   * copied for the grain; the Cycle finder keeps the reference.
   */
  setAudibleMono(mono: Float32Array): void {
    if (!this.monoData) return;
    this.grain.setSource(mono);
    this.finder = this.cycles(mono, this.sampleRate);
    if (this.grainActive) this.findCycle(true);
  }

  // While the grain is active (playback is paused for it), play/togglePlay/seek are ignored so the
  // paused position and the resume-on-release behaviour stay well defined.
  play(): void {
    if (!this.monoData || this.grainActive) return;
    this.resume();
    this.playback.play();
    this.click.resync();
    this.notify();
  }

  pause(): void {
    this.wasPlaying = false; // an explicit pause cancels resume-on-release
    this.playback.pause();
    this.click.resync();
    this.notify();
  }

  togglePlay(): void {
    if (this.grainActive) return;
    if (this.playback.playing) this.pause();
    else this.play();
  }

  seek(seconds: number): void {
    if (!this.monoData || this.grainActive) return;
    this.playback.seek(clamp(seconds, 0, this.playback.duration));
    this.click.resync();
  }

  /** Clamped to [MIN_RATE, MAX_RATE] and snapped to RATE_STEP. */
  setRate(rate: number): void {
    if (!Number.isFinite(rate)) return;
    const snapped = Number((Math.round(rate / RATE_STEP) * RATE_STEP).toFixed(2));
    const next = clamp(snapped, MIN_RATE, MAX_RATE);
    if (next === this.rate) return;
    this.rate = next;
    this.playback.setRate(next);
    this.click.resync();
    this.notify();
  }

  /** Rounds and clamps to ±12 semitones and ±50¢; applies to playback, scrubbing and Cycle (not the metronome) while playing. */
  setTranspose(transpose: Transpose): void {
    const next = clampTranspose(transpose);
    if (next.semitones === this.transpose.semitones && next.cents === this.transpose.cents) return;
    this.applyTranspose(next);
    this.notify();
  }

  private applyTranspose(transpose: Transpose): void {
    this.transpose = transpose;
    this.playback.setTranspose(transposeCents(transpose));
    this.grain.setTranspose(transposeCents(transpose));
  }

  /** Sets and enables a loop region; a and b may be given in either order. */
  setLoop(a: number, b: number): void {
    this.applyLoop(a, b);
  }

  /** Sets one end of the loop (creating a region from the other end or the track edge if needed). */
  setLoopPoint(which: 'a' | 'b', seconds: number): void {
    const dur = this.playback.duration;
    const s = clamp(seconds, 0, dur);
    const { a, b } = this.loop ?? { a: 0, b: dur };
    if (which === 'a') this.applyLoop(s, s >= b ? dur : b);
    else this.applyLoop(s <= a ? 0 : a, s);
  }

  toggleLoop(): void {
    if (!this.loop) return;
    this.loop.enabled = !this.loop.enabled;
    this.pushLoop();
  }

  clearLoop(): void {
    if (!this.loop) return;
    this.loop = null;
    this.pushLoop();
  }

  /** Pauses playback (remembering whether it was playing) and starts looping a grain (or cycle) at seconds. */
  startGrain(seconds: number): void {
    if (!this.monoData || this.swaps) return;
    if (this.grainActive) return this.moveGrain(seconds);
    this.resume();
    this.wasPlaying = this.playback.playing;
    this.playback.pause();
    this.click.resync();
    this.grainCenter = clamp(seconds, 0, this.playback.duration);
    this.grain.setPosition(this.grainCenter);
    this.findCycle(true);
    this.grain.start();
    this.grainActive = true;
    this.notify();
  }

  moveGrain(seconds: number): void {
    if (!this.grainActive) return;
    this.grainCenter = clamp(seconds, 0, this.playback.duration);
    this.grain.setPosition(this.grainCenter);
    this.findCycle();
    this.notify();
  }

  /** Stops the grain loop and resumes playback if it was playing before startGrain. */
  stopGrain(): void {
    if (!this.grainActive) return;
    this.stopGrainNow();
    if (this.wasPlaying) this.playback.play();
    this.wasPlaying = false;
    this.click.resync();
    this.notify();
  }

  /** Clamped to [MIN_GRAIN_MS, MAX_GRAIN_MS]. */
  setGrainMs(ms: number): void {
    if (!Number.isFinite(ms)) return;
    this.grainMs = clamp(ms, MIN_GRAIN_MS, MAX_GRAIN_MS);
    this.grain.setGrainLength(this.grainMs);
    this.notify();
  }

  /** Kept across file loads; switching while scrubbing crossfades. */
  setScrubMode(mode: ScrubMode): void {
    if (mode === this.scrubMode) return;
    this.scrubMode = mode;
    if (this.grainActive) this.findCycle();
    this.notify();
  }

  /** In Cycle mode, the period at the grain center (null: fall back to the grain). Sent on start and whenever it may change. */
  private findCycle(start = false): void {
    const prev = this.grainCycle;
    this.grainCycle = this.scrubMode === 'cycle' ? (this.finder?.find(this.grainCenter) ?? null) : null;
    if (start || prev || this.grainCycle) this.grain.setCycle(this.grainCycle);
  }

  private stopGrainNow(): void {
    if (!this.grainActive) return;
    this.grain.stop();
    this.grainActive = false;
    this.grainCycle = null;
  }

  /** Orders, clamps and min-length-enforces a region, then enables it. */
  private applyLoop(a: number, b: number): void {
    const dur = this.playback.duration;
    let lo = clamp(Math.min(a, b), 0, dur);
    let hi = clamp(Math.max(a, b), 0, dur);
    if (hi - lo < MIN_LOOP_SECONDS) {
      hi = Math.min(lo + MIN_LOOP_SECONDS, dur);
      lo = Math.max(hi - MIN_LOOP_SECONDS, 0);
    }
    const l = this.loop;
    if (l?.enabled && l.a === lo && l.b === hi) return; // drags repeat the same region; don't resync the click
    this.loop = { a: lo, b: hi, enabled: true };
    this.pushLoop();
  }

  private pushLoop(): void {
    const l = this.loop;
    this.playback.setLoop(l?.enabled ? { a: l.a, b: l.b } : null);
    this.click.resync();
    this.notify();
  }

  /** Sets the beats the metronome clicks on (track time), or null for none. */
  setMetronome(source: BeatSource | null): void {
    this.click.setSource(source);
  }

  /** Metronome level, 0–1. */
  setMetronomeLevel(level: number): void {
    this.click.setLevel(level);
  }

  /** Resumes the AudioContext; call from a user gesture (iOS won't unlock from timers). */
  resume(): void {
    this.ctx.resume().catch(() => {});
  }

  private notify(): void {
    const state = this.state;
    for (const listener of this.listeners) listener(state);
  }
}
