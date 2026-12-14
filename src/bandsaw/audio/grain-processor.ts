/** AudioWorklet processor 'bandsaw-grain': wraps ScrubCore (grain and cycle scrubbing), controlled by GrainMessage. */
import { ScrubCore } from './scrub-core.ts';

// Minimal AudioWorkletGlobalScope types (not in the DOM lib); module-scoped so they stay off the main thread's globals.
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, ctor: new () => AudioWorkletProcessor): void;

export type GrainMessage =
  | { type: 'source'; data: Float32Array }
  | { type: 'position'; sample: number }
  | { type: 'grainLength'; samples: number }
  | { type: 'active'; active: boolean }
  | { type: 'pitch'; ratio: number }
  | { type: 'cycle'; cycle: { start: number; period: number } | null }; // samples

class GrainProcessor extends AudioWorkletProcessor {
  private core = new ScrubCore(sampleRate);

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<GrainMessage>) => {
      const m = e.data;
      switch (m.type) {
        case 'source':
          this.core.setSource(m.data);
          break;
        case 'position':
          this.core.setPosition(m.sample);
          break;
        case 'grainLength':
          this.core.setGrainLength(m.samples);
          break;
        case 'active':
          this.core.setActive(m.active);
          break;
        case 'pitch':
          this.core.setPitch(m.ratio);
          break;
        case 'cycle':
          this.core.setCycle(m.cycle);
          break;
      }
    };
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    this.core.process(outputs[0][0]);
    return true;
  }
}

registerProcessor('bandsaw-grain', GrainProcessor);
