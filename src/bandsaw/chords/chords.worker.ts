/** Web Worker: computes chord frames for one (harmony, bass) source and posts them back (see track-chords.ts). */
import { analyzeFrames } from './frames.ts';
import type { ChordFrames } from './types.ts';

export interface ChordsRequest {
  harmony: Float32Array;
  bass: Float32Array | null; // null: read the bass out of `harmony`
  sampleRate: number;
}

export type ChordsResponse = { type: 'done'; frames: ChordFrames };

addEventListener('message', (e: MessageEvent<ChordsRequest>) => {
  const { harmony, bass, sampleRate } = e.data;
  const frames = analyzeFrames(harmony, bass ?? harmony, sampleRate);
  const transfer = [frames.treble.buffer, frames.bass.buffer, frames.level.buffer];
  postMessage({ type: 'done', frames } satisfies ChordsResponse, { transfer });
});
