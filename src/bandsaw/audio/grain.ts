import processorUrl from './grain-processor.ts?worker&url';
import type { Cycle } from '../dsp/cycle.ts';
import { centsToFactor } from '../dsp/transpose.ts';
import type { GrainMessage } from './grain-processor.ts';

/** Main-thread handle for the grain worklet ('bandsaw-grain', see grain-processor.ts). */
export class GrainPlayer {
  private constructor(
    private readonly node: AudioWorkletNode,
    private readonly sampleRate: number,
  ) {}

  static async create(ctx: AudioContext, destination: AudioNode): Promise<GrainPlayer> {
    await ctx.audioWorklet.addModule(processorUrl);
    const node = new AudioWorkletNode(ctx, 'bandsaw-grain', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [1],
    });
    node.connect(destination);
    return new GrainPlayer(node, ctx.sampleRate);
  }

  /** Copies the mono source into the worklet. */
  setSource(mono: Float32Array): void {
    const data = mono.slice();
    this.send({ type: 'source', data }, [data.buffer]);
  }

  setPosition(seconds: number): void {
    this.send({ type: 'position', sample: seconds * this.sampleRate });
  }

  setGrainLength(ms: number): void {
    this.send({ type: 'grainLength', samples: Math.round((ms * this.sampleRate) / 1000) });
  }

  /** The wave period to loop (seconds), or null to scrub grains. */
  setCycle(cycle: Cycle | null): void {
    const sr = this.sampleRate;
    this.send({ type: 'cycle', cycle: cycle && { start: cycle.start * sr, period: cycle.period * sr } });
  }

  /** Transposes the scrub by `cents`. */
  setTranspose(cents: number): void {
    this.send({ type: 'pitch', ratio: centsToFactor(cents) });
  }

  start(): void {
    this.send({ type: 'active', active: true });
  }

  stop(): void {
    this.send({ type: 'active', active: false });
  }

  private send(msg: GrainMessage, transfer: Transferable[] = []): void {
    this.node.port.postMessage(msg, transfer);
  }
}
