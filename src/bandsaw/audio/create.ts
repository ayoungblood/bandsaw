import { CycleFinder } from '../dsp/cycle.ts';
import { Engine } from './engine.ts';
import { GrainPlayer } from './grain.ts';
import { Metronome } from './metronome.ts';
import { Playback } from './playback.ts';

/** Builds the browser-backed Engine: AudioContext, master gain, stretch playback and grain worklet. */
export async function createEngine(): Promise<Engine> {
  const ctx = new AudioContext({ latencyHint: 'interactive' });
  const master = ctx.createGain();
  master.connect(ctx.destination);
  let parts: [Playback, GrainPlayer];
  try {
    parts = await Promise.all([Playback.create(ctx, master), GrainPlayer.create(ctx, master)]);
  } catch (error) {
    void ctx.close();
    throw error;
  }
  const [playback, grain] = parts;
  const click = new Metronome(ctx, master, () => playback.timeline);
  return new Engine(ctx, playback, grain, click, (mono, sampleRate) => new CycleFinder(mono, sampleRate));
}
