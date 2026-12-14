import type { BeatSource } from '../tempo/types.ts';
import type { ClickLike, Timeline } from './engine.ts';

const TICK_MS = 25;
const LOOKAHEAD = 0.15; // seconds of clicks scheduled ahead
const HIDDEN_LOOKAHEAD = 1.5; // background tabs throttle timers to ~1 Hz
const CLICK_SECONDS = 0.015;
const ATTACK_SECONDS = 0.001;
const DECAY_TC = 0.003; // seconds; exponential decay time constant
const KEEP_SECONDS = 0.01; // resync leaves clicks this close (or already sounding) alone, so they aren't cut
const DEDUPE_SECONDS = 0.005; // no new click this close to a scheduled one

/**
 * Context times in [from, to) at which beats are heard under `timeline`: track time t is heard at
 * `anchorTime + (t − anchorPos) / rate`. Walks across loop wraps (b → a), or stops at the end of the track.
 */
export function clickTimes(timeline: Timeline, source: BeatSource, from: number, to: number): { at: number; accent: boolean }[] {
  const { playing, rate, loop, duration } = timeline;
  const out: { at: number; accent: boolean }[] = [];
  if (!playing || !(rate > 0) || !(to > from)) return out;
  let pos = loop && timeline.anchorPos >= loop.b ? loop.a : timeline.anchorPos;
  let t0 = timeline.anchorTime; // context time at which `pos` is heard
  for (;;) {
    const end = loop ? loop.b : duration;
    const endTime = t0 + (end - pos) / rate;
    if (endTime > from) {
      const tFrom = pos + (Math.max(from, t0) - t0) * rate;
      const tTo = Math.min(pos + (to - t0) * rate, end);
      if (tTo > tFrom) for (const e of source(tFrom, tTo)) out.push({ at: t0 + (e.time - pos) / rate, accent: e.accent });
    }
    if (!loop || endTime >= to || !(loop.b > loop.a)) return out;
    pos = loop.a;
    t0 = endTime;
    const pass = (loop.b - loop.a) / rate;
    if (t0 + pass <= from) t0 += Math.floor((from - t0) / pass) * pass; // skip whole passes before `from`
  }
}

/** Renders one click: a sine with a fast attack and exponential decay. */
function renderClick(ctx: BaseAudioContext, freq: number, peak: number): AudioBuffer {
  const buffer = ctx.createBuffer(1, Math.ceil(CLICK_SECONDS * ctx.sampleRate), ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) {
    const t = i / ctx.sampleRate;
    data[i] = peak * Math.min(t / ATTACK_SECONDS, 1) * Math.exp(-t / DECAY_TC) * Math.sin(2 * Math.PI * freq * t);
  }
  return buffer;
}

/**
 * Lookahead click scheduler: while playing with a source set, a ~25 ms timer schedules clicks up to ~150 ms
 * ahead as `AudioBufferSourceNode`s, aligned with the heard audio via the playback timeline. Output latency
 * is shared with the music, so it cancels. `resync` must follow every timing change (seek, rate, loop, pause).
 */
export class Metronome implements ClickLike {
  private source: BeatSource | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private scheduled = new Map<number, AudioBufferSourceNode>(); // by context time
  private onVisibility = () => this.tick(); // apply the hidden-tab lookahead now, not at the next (throttled) tick
  private gain: GainNode;
  private accent: AudioBuffer;
  private normal: AudioBuffer;

  constructor(
    private ctx: BaseAudioContext,
    destination: AudioNode,
    private timeline: () => Timeline,
  ) {
    this.gain = ctx.createGain();
    this.gain.gain.value = 0.5;
    this.gain.connect(destination);
    this.accent = renderClick(ctx, 1500, 1);
    this.normal = renderClick(ctx, 1000, 0.6);
  }

  setSource(source: BeatSource | null): void {
    this.source = source;
    this.resync();
  }

  /** 0–1. */
  setLevel(level: number): void {
    this.gain.gain.value = Math.min(Math.max(level, 0), 1);
  }

  /** Drops clicks not yet played (except imminent ones) and re-plans from the current timeline. */
  resync(): void {
    const keep = this.ctx.currentTime + KEEP_SECONDS;
    for (const [at, node] of this.scheduled) {
      if (at < keep) continue;
      node.stop();
      this.scheduled.delete(at);
    }
    const run = this.source !== null && this.timeline().playing;
    if (!run) return this.halt();
    if (this.timer === undefined) {
      this.timer = setInterval(() => this.tick(), TICK_MS);
      if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.onVisibility);
    }
    this.tick();
  }

  private halt(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.onVisibility);
  }

  private near(at: number): boolean {
    for (const t of this.scheduled.keys()) if (Math.abs(t - at) < DEDUPE_SECONDS) return true;
    return false;
  }

  private tick(): void {
    const tl = this.timeline();
    if (!this.source || !tl.playing) return this.halt();
    const now = this.ctx.currentTime;
    const ahead = typeof document !== 'undefined' && document.hidden ? HIDDEN_LOOKAHEAD : LOOKAHEAD;
    for (const { at, accent } of clickTimes(tl, this.source, now, now + ahead)) {
      if (this.near(at)) continue;
      const node = this.ctx.createBufferSource();
      node.buffer = accent ? this.accent : this.normal;
      node.connect(this.gain);
      node.onended = () => {
        node.disconnect();
        if (this.scheduled.get(at) === node) this.scheduled.delete(at);
      };
      node.start(at);
      this.scheduled.set(at, node);
    }
  }
}
