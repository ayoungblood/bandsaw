import ChordsWorker from './chords.worker.ts?worker';
import type { ChordsRequest, ChordsResponse } from './chords.worker.ts';
import type { ChordFrames } from './types.ts';

/**
 * Computes the chord frames of one audio source in a worker. Takes ownership of `harmony` and `bass` (their buffers
 * are transferred, so don't reuse them; a bass of null reads the bass out of `harmony`). `onframes` fires once with
 * the frames; they don't depend on the tempo grid, so a grid change only reruns `chordsFromFrames`. After separation,
 * `dispose()` this tracker and create one for the stem sum. On a worker error: one warning, no frames.
 */
export class ChordTracker {
  frames: ChordFrames | null = null;
  onframes: ((frames: ChordFrames) => void) | null = null;
  private worker: Worker | null;

  constructor(harmony: Float32Array, bass: Float32Array | null, sampleRate: number) {
    const worker = (this.worker = new ChordsWorker());
    worker.onmessage = (e: MessageEvent<ChordsResponse>) => {
      this.frames = e.data.frames;
      this.dispose(false);
      this.onframes?.(e.data.frames);
    };
    worker.onerror = (e) => {
      console.warn(`Chord analysis failed: ${e.message}`);
      this.dispose();
    };
    const transfer = [harmony.buffer, ...(bass ? [bass.buffer] : [])];
    worker.postMessage({ harmony, bass, sampleRate } satisfies ChordsRequest, transfer);
  }

  /** Stops the worker; with `clear` (the default) the callback is dropped too, so a stale tracker stays silent. */
  dispose(clear = true): void {
    this.worker?.terminate();
    this.worker = null;
    if (clear) this.onframes = null;
  }
}
