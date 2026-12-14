import SignalsmithStretch, { type StretchNode } from 'signalsmith-stretch';
import type { Timeline } from './engine.ts';

const FADE_TC = 0.002; // seconds; gain time constant, ~10 ms to silence
const LEVEL_TC = 0.0015; // seconds; each of the two smoothing poles on a track's level (settles in ~10 ms)
const RETIRE_MS = 200; // an outgoing node stays connected this long, so the fade-out above finishes first

/**
 * A gain whose level is smoothed on the audio thread: a ConstantSource holds the target, a critically damped two-pole
 * low-pass turns each step into a ~10 ms S-curve without overshoot, and that drives `gain.gain` (whose own value is 0).
 * Scheduling ramps against `currentTime` instead pops in Firefox, whose main-thread clock lags the rendered audio by
 * more than a short fade, so ramps start already partly elapsed.
 */
export function smoothedGain(ctx: BaseAudioContext, level: number): { gain: GainNode; level: ConstantSourceNode; parts: AudioNode[] } {
  const p = Math.exp(-1 / (LEVEL_TC * ctx.sampleRate));
  const target = ctx.createConstantSource();
  target.offset.value = level;
  const smooth = ctx.createIIRFilter([(1 - p) ** 2], [1, -2 * p, p * p]);
  const gain = ctx.createGain();
  gain.gain.value = 0;
  target.connect(smooth).connect(gain.gain);
  target.start();
  return { gain, level: target, parts: [target, smooth, gain] };
}

/**
 * A Stretch node holding every track (2 channels each; the channel count is fixed at construction) and one gain per
 * track, summed into `fade`. One node keeps all tracks sample-aligned through every schedule().
 */
interface Bank {
  node: StretchNode;
  /** Each track's target level (smoothed on the audio thread). */
  levels: ConstantSourceNode[];
  /** Every node wired up here, for disconnecting. */
  parts: AudioNode[];
}

async function createBank(ctx: AudioContext, fade: GainNode, tracks: number, levels: number[], spare?: StretchNode): Promise<Bank> {
  const node = spare ?? (await SignalsmithStretch(ctx, { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2 * tracks] }));
  const splitter = tracks > 1 ? ctx.createChannelSplitter(2 * tracks) : null;
  if (splitter) node.connect(splitter);
  const parts: AudioNode[] = [node, ...(splitter ? [splitter] : [])];
  const targets = Array.from({ length: tracks }, (_, k) => {
    const { gain, level, parts: own } = smoothedGain(ctx, levels[k] ?? 1);
    parts.push(...own);
    gain.connect(fade);
    if (!splitter) node.connect(gain);
    else {
      // Track k is node channels 2k and 2k+1: split them out and merge them back into a stereo pair.
      const merger = ctx.createChannelMerger(2);
      splitter.connect(merger, 2 * k, 0);
      splitter.connect(merger, 2 * k + 1, 1);
      merger.connect(gain);
      parts.push(merger);
    }
    return level;
  });
  return { node, levels: targets, parts };
}

/**
 * Pitch-preserving, variable-speed, loopable playback built on Signalsmith Stretch.
 *
 * Position is dead-reckoned from the last schedule() we sent (anchor time/position and rate):
 * `output` times are latency-compensated by the library, so this is the heard position, exactly,
 * without depending on the node's 0.1 s `inputTime` reports (which also lead by ~120 ms).
 */
export class Playback {
  /** Called when playback reaches the end of the track (no loop) and auto-pauses. */
  onEnded: (() => void) | null = null;

  private _duration = 0;
  private _playing = false;
  private rate = 1;
  private semitones = 0;
  private loop: { a: number; b: number } | null = null;
  private anchorPos = 0;
  private anchorTime = 0;
  private endTimer: ReturnType<typeof setTimeout> | undefined;
  private generation = 0; // bumped by every install, so an older one that is still waiting gives up
  private resumeAfter: boolean | null = null; // during setTracks: whether to play once the swap is done (play/pause set it)
  private queue: Promise<unknown> = Promise.resolve(); // installs run one at a time
  // Retired Stretch nodes by track count, reused by the next bank of that width: a worklet node can't be closed, so
  // making a new one per swap would leave a processor (and its WASM heap) behind each time.
  private spares = new Map<number, StretchNode>();

  private constructor(
    private ctx: AudioContext,
    private bank: Bank,
    private fade: GainNode,
  ) {}

  static async create(ctx: AudioContext, destination: AudioNode): Promise<Playback> {
    // The library hard-cuts when stopped (its output keeps playing for ~120 ms, then stops abruptly), so
    // pause fades this gain instead. Starts and seeks are already smooth inside the library.
    const fade = ctx.createGain();
    fade.connect(destination);
    return new Playback(ctx, await createBank(ctx, fade, 1, []), fade);
  }

  /** Replaces the loaded audio with one track and resets position to 0 (paused). */
  async setBuffer(buffer: AudioBuffer): Promise<void> {
    clearTimeout(this.endTimer);
    this._playing = false;
    this.resumeAfter = null;
    this._duration = 0;
    this.loop = null;
    this.anchorPos = 0;
    this.setGain(0);
    // Copies: transferring would detach the AudioBuffer's own channel data.
    const channels = Array.from({ length: Math.min(buffer.numberOfChannels, 2) }, (_, c) => buffer.getChannelData(c).slice());
    const id = await this.install([channels], [1]);
    if (id !== this.generation) return;
    this._duration = buffer.length / buffer.sampleRate;
    this.reanchor(0);
  }

  /**
   * Replaces the audio with `tracks` (each 1–2 channels, all the same length; transferred, so detached afterwards) and
   * per-track gains, keeping the position, loop, rate and play state. Playback fades out, swaps, and resumes.
   */
  async setTracks(tracks: Float32Array[][], gains: number[]): Promise<void> {
    this.resumeAfter ??= this._playing;
    let id: number;
    try {
      id = await this.install(tracks, gains, () => this.halt());
    } catch (error) {
      this.resumeAfter = null;
      throw error;
    }
    if (id !== this.generation) return;
    this._playing = this.resumeAfter;
    this.resumeAfter = null;
    this.reanchor(this.anchorPos);
    this.setGain(this._playing ? 1 : 0);
  }

  /** Sets each track's level; the audio thread smooths the change (~10 ms), click-free even mid-fade. */
  setTrackGains(gains: number[]): void {
    this.bank.levels.forEach((level, k) => (level.offset.value = gains[k] ?? 1));
  }

  /**
   * Puts `tracks` into a bank of the right width: the current node when the track count matches, else a new one (the old
   * one is retired once its fade-out is done). `quiet` runs just before the swap. Resolves with this install's
   * generation; it is stale (another install started) when that is not `this.generation`.
   */
  private install(tracks: Float32Array[][], levels: number[], quiet?: () => void): Promise<number> {
    const id = ++this.generation;
    const run = async () => {
      if (id !== this.generation) return id;
      // Every track is stereo; a mono one plays on both channels.
      const channels = tracks.flatMap(([l, r]) => [l, r ?? l.slice()]);
      let next: Bank | null = null;
      if (tracks.length !== this.bank.levels.length) {
        const spare = this.spares.get(tracks.length);
        this.spares.delete(tracks.length);
        next = await createBank(this.ctx, this.fade, tracks.length, levels, spare);
        if (id !== this.generation) {
          this.retire(next);
          return id;
        }
      }
      quiet?.();
      const old = this.bank;
      if (next) {
        this.bank = next;
        this.retire(old);
      } else {
        await old.node.dropBuffers();
        if (id !== this.generation) return id;
      }
      await this.bank.node.addBuffers(channels, channels.map((c) => c.buffer));
      this.setTrackGains(levels);
      return id;
    };
    const result = this.queue.then(run, run);
    this.queue = result;
    return result;
  }

  private retire({ node, levels, parts }: Bank): void {
    setTimeout(() => {
      void node.dropBuffers();
      void node.schedule({ active: false });
      for (const part of parts) {
        if (part instanceof ConstantSourceNode) part.stop();
        part.disconnect();
      }
      this.spares.set(levels.length, node);
    }, RETIRE_MS);
  }

  get duration(): number {
    return this._duration;
  }

  /** Current source position in seconds, smooth enough to drive the playhead every frame. */
  get position(): number {
    return Math.min(this.rawPosition(), this._duration);
  }

  /** Whether playback is on, or will be once a track swap finishes. */
  get playing(): boolean {
    return this.resumeAfter ?? this._playing;
  }

  /** The dead-reckoning anchor, for scheduling things (the metronome) against the heard audio. */
  get timeline(): Timeline {
    return {
      playing: this._playing,
      anchorTime: this.anchorTime,
      anchorPos: this.anchorPos,
      rate: this.rate,
      loop: this.loop && { ...this.loop },
      duration: this._duration,
    };
  }

  play(): void {
    if (this.resumeAfter !== null) this.resumeAfter = true; // starts when the swap is done
    if (this.resumeAfter !== null || this._playing || !this._duration) return;
    let p = this.anchorPos;
    if (this.loop) {
      if (p < this.loop.a || p >= this.loop.b) p = this.loop.a;
    } else if (p >= this._duration) {
      p = 0;
    }
    this._playing = true;
    this.reanchor(p);
    this.setGain(1);
  }

  pause(): void {
    if (this.resumeAfter !== null) this.resumeAfter = false;
    this.halt();
  }

  private halt(): void {
    if (!this._playing) return;
    const p = this.position;
    this._playing = false;
    this.reanchor(p);
    this.setGain(0);
  }

  seek(seconds: number): void {
    let p = Math.min(Math.max(seconds, 0), this._duration);
    if (!this._playing) {
      this.anchorPos = p;
      return;
    }
    if (this.loop && p >= this.loop.b) p = this.loop.a;
    this.reanchor(p);
  }

  setRate(rate: number): void {
    const p = this.position; // at the old rate
    this.rate = rate;
    if (this._playing) this.reanchor(p);
  }

  /** Pitch shift in cents, without changing tempo; the stretcher glides to it while playing. */
  setTranspose(cents: number): void {
    this.semitones = cents / 100;
    if (this._playing) this.reanchor(this.position);
  }

  /** null disables looping. Playback wraps from b to a. */
  setLoop(loop: { a: number; b: number } | null): void {
    const p = this.position; // wrapped by the old loop
    this.loop = loop && { ...loop };
    if (!this._playing) return;
    this.reanchor(this.loop && p >= this.loop.b ? this.loop.a : p);
  }

  /** Unclamped heard position; wraps inside an active loop. */
  private rawPosition(): number {
    if (!this._playing) return this.anchorPos;
    const p = this.anchorPos + (this.ctx.currentTime - this.anchorTime) * this.rate;
    const l = this.loop;
    return l && p >= l.b ? l.a + ((p - l.a) % (l.b - l.a)) : p;
  }

  private reanchor(position: number): void {
    this.anchorPos = position;
    this.anchorTime = this.ctx.currentTime;
    this.commit();
  }

  /** Sends the anchor, rate and loop to the worklet, and arms the end-of-track timer. */
  private commit(): void {
    const l = this.loop;
    void this.bank.node.schedule({
      output: this.anchorTime,
      active: this._playing,
      input: this.anchorPos,
      rate: this.rate,
      semitones: this.semitones,
      loopStart: l?.a ?? 0,
      loopEnd: l?.b ?? 0,
    });
    clearTimeout(this.endTimer);
    if (this._playing && !l) {
      const ms = ((this._duration - this.anchorPos) / this.rate) * 1000;
      this.endTimer = setTimeout(() => this.checkEnd(), ms + 5);
    }
  }

  private checkEnd(): void {
    if (!this._playing || this.loop) return;
    if (this.rawPosition() >= this._duration) {
      this.pause();
      this.onEnded?.();
    } else {
      // Context time lags the wall clock (e.g. suspended): wait for the remainder.
      this.endTimer = setTimeout(() => this.checkEnd(), ((this._duration - this.rawPosition()) / this.rate) * 1000 + 5);
    }
  }

  private setGain(value: number): void {
    const g = this.fade.gain;
    const now = this.ctx.currentTime;
    g.cancelScheduledValues(now);
    g.setTargetAtTime(value, now, FADE_TC);
  }
}
