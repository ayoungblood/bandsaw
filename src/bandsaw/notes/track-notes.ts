import NotesWorker from './notes.worker.ts?worker';
import type { NotesRequest, NotesResponse } from './notes.worker.ts';
import { createPitchTrack } from './pitch-track.ts';
import type { PitchTrack } from './types.ts';

const UPDATE_MS = 100;

/**
 * Main-thread mirror of a file's pitch track, filled progressively by a worker. `onupdate` fires (throttled to ~10 Hz,
 * and immediately when done) after the track changes. The worker starts on the first `focus`, with a copy of `mono`,
 * so it computes the view first. On a worker error the track stays partial: one warning, no more updates.
 */
export class NoteTracker {
  readonly track: PitchTrack;
  onupdate: (() => void) | null = null;
  private audio: { mono: Float32Array; sampleRate: number; duration: number } | null;
  private worker: Worker | null = null;
  private sent: { t0: number; t1: number; playhead: number } | null = null;
  private timer = 0;
  private last = 0;

  constructor(mono: Float32Array, sampleRate: number, duration: number) {
    this.track = createPitchTrack(duration);
    this.audio = { mono, sampleRate, duration };
  }

  /** Tells the worker what to compute first: the view [t0, t1] and the playhead (seconds). Cheap to call every frame. */
  focus(t0: number, t1: number, playhead: number): void {
    const s = this.sent;
    const tol = Math.min(1, 0.1 * (t1 - t0));
    if (s && Math.abs(t0 - s.t0) <= tol && Math.abs(t1 - s.t1) <= tol && Math.abs(playhead - s.playhead) <= 1) return;
    this.sent = { t0, t1, playhead };
    if (this.audio) this.start(t0, t1, playhead);
    else this.worker?.postMessage({ type: 'focus', t0, t1, playhead } satisfies NotesRequest);
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    this.audio = null;
    clearTimeout(this.timer);
    this.timer = 0;
    this.onupdate = null;
  }

  private start(t0: number, t1: number, playhead: number): void {
    const { mono, sampleRate, duration } = this.audio!;
    this.audio = null;
    const worker = (this.worker = new NotesWorker());
    worker.onmessage = (e: MessageEvent<NotesResponse>) => {
      const m = e.data;
      const done = m.type === 'done';
      if (done) {
        worker.terminate();
        this.worker = null;
      } else {
        this.track.hz.set(m.hz, m.from);
        this.track.clarity.set(m.clarity, m.from);
        this.track.onset.set(m.onset, m.from);
        this.track.level.set(m.level, m.from);
        this.track.computed.fill(1, m.from, m.to);
      }
      this.notify(done);
    };
    worker.onerror = (e) => {
      console.warn(`Note analysis failed: ${e.message}`);
      this.dispose();
    };
    const copy = mono.slice();
    const message: NotesRequest = { type: 'start', mono: copy, sampleRate, duration, t0, t1, playhead };
    worker.postMessage(message, [copy.buffer]);
  }

  private notify(now: boolean): void {
    if (this.timer) {
      if (!now) return;
      clearTimeout(this.timer);
    }
    const wait = now ? 0 : this.last + UPDATE_MS - performance.now();
    const fire = () => {
      this.timer = 0;
      this.last = performance.now();
      this.onupdate?.();
    };
    if (wait <= 0) {
      this.timer = 0;
      fire();
    } else this.timer = window.setTimeout(fire, wait);
  }
}
