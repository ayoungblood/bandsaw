/** Web Worker: runs detectTempo on a posted copy of the mono mixdown (see analyze.ts). */
import { detectTempo } from './track.ts';

export interface TempoRequest {
  mono: Float32Array;
  sampleRate: number;
}

addEventListener('message', (e: MessageEvent<TempoRequest>) => {
  const result = detectTempo(e.data.mono, e.data.sampleRate);
  postMessage(result, { transfer: [result.pulses.buffer, result.accent.buffer] });
});
