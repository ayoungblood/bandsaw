/** Types for signalsmith-stretch 1.3.2 (no bundled declarations); only what bandsaw uses. */
declare module 'signalsmith-stretch' {
  export interface StretchSchedule {
    /** AudioContext time at which this change is heard (latency-compensated). Defaults to the worklet's currentTime. */
    output?: number;
    active?: boolean;
    /** Position in the buffer, seconds. Defaults to the position extrapolated from the previous segment. */
    input?: number;
    rate?: number;
    semitones?: number;
    /** Seconds; looping is disabled when loopStart === loopEnd. */
    loopStart?: number;
    loopEnd?: number;
  }

  export interface StretchNode extends AudioWorkletNode {
    /** Last reported buffer position (seconds). Leads the heard position by ~latency(); updated every 0.1 s by default. */
    inputTime: number;
    schedule(change: StretchSchedule): Promise<unknown>;
    /** One Float32Array per channel; a single channel plays on both outputs. Pass buffers in `transfer` to avoid a copy. */
    addBuffers(buffers: Float32Array[], transfer?: Transferable[]): Promise<number>;
    dropBuffers(): Promise<{ start: number; end: number }>;
    /** Total processing latency in seconds (~0.12 s with the default preset). */
    latency(): Promise<number>;
    setUpdateInterval(seconds: number, callback?: (inputTime: number) => void): Promise<unknown>;
  }

  const SignalsmithStretch: (ctx: BaseAudioContext, options?: AudioWorkletNodeOptions) => Promise<StretchNode>;
  export default SignalsmithStretch;
}
