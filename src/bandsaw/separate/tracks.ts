/** Whether a track gets note bars, by its stem role (null: none, e.g. a zip's own track): every track but the drums, which have no steady pitch. */
export const hasNotes = (stem: string | null): boolean => stem !== 'drums';

/** Per-track volume in dB: the slider's floor, `MIN_DB`, stands for −∞ (silence). */
export const MIN_DB = -60;
export const MAX_DB = 6;
export const DB_STEP = 0.5;

/** Linear gain for a volume in dB: 1 at 0 dB, 0 at the floor. */
export const dbToGain = (db: number): number => (db <= MIN_DB ? 0 : 10 ** (db / 20));

/** "−6.0 dB", "0.0 dB", "+3.5 dB", "−∞ dB" (U+2212 minus, like the cents). */
export function formatDb(db: number): string {
  if (db <= MIN_DB) return '−∞ dB';
  const r = Math.round(db * 10) / 10;
  return `${r < 0 ? '−' : r > 0 ? '+' : ''}${Math.abs(r).toFixed(1)} dB`;
}

/**
 * The track list (the original mix plus separated stems) and its mute/solo state. Pure: no audio, no DOM.
 * Standard semantics: if any track is soloed only soloed tracks are heard, otherwise every unmuted track is. A track's
 * volume (dB, default 0) scales it, and one at the floor (−∞) is silent and counts as not audible.
 */
export class TrackSet {
  readonly muted: boolean[];
  readonly soloed: boolean[];
  readonly volumes: number[];

  constructor(
    readonly names: readonly string[],
    muted: readonly boolean[] = [],
  ) {
    this.muted = names.map((_, i) => muted[i] ?? false);
    this.soloed = names.map(() => false);
    this.volumes = names.map(() => 0);
  }

  /** After separation: the Mix row on top, muted so the stems are heard; nothing soloed. */
  static separated(stems: readonly string[]): TrackSet {
    return new TrackSet(['Mix', ...stems], [true]);
  }

  toggleMute(i: number): void {
    this.muted[i] = !this.muted[i];
  }

  toggleSolo(i: number): void {
    this.soloed[i] = !this.soloed[i];
  }

  /** Clamped to [MIN_DB, MAX_DB]. */
  setVolume(i: number, db: number): void {
    this.volumes[i] = Math.min(Math.max(db, MIN_DB), MAX_DB);
  }

  audible(): boolean[] {
    const solo = this.soloed.some(Boolean);
    return this.names.map((_, i) => (solo ? this.soloed[i] : !this.muted[i]) && this.volumes[i] > MIN_DB);
  }

  /** Per-track playback gain: the volume's gain when audible, else 0. */
  gains(): number[] {
    const audible = this.audible();
    return this.volumes.map((db, i) => (audible[i] ? dbToGain(db) : 0));
  }

  /**
   * The mono mixdown of what is heard (one `mono` per track, equal length): the audible tracks weighted by their gains,
   * summed, silence if none. A single audible track at unity gain is returned as is (not copied); otherwise the result is new.
   */
  audibleMono(monos: readonly Float32Array[]): Float32Array {
    const gains = this.gains();
    const heard = monos.map((_, i) => i).filter((i) => gains[i] > 0);
    if (heard.length === 1 && gains[heard[0]] === 1) return monos[heard[0]];
    const out = new Float32Array(monos[0]?.length ?? 0);
    for (const k of heard) {
      const mono = monos[k];
      const g = gains[k];
      for (let i = 0; i < out.length; i++) out[i] += g * mono[i];
    }
    return out;
  }
}
