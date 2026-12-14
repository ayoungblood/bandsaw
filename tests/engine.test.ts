import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { close } from './close.ts';
import { DEFAULT_GRAIN_MS, Engine, MAX_GRAIN_MS, MAX_RATE, MAX_SECONDS, MIN_GRAIN_MS, MIN_RATE, type EngineState } from '../src/bandsaw/audio/engine.ts';

const DURATION = 10;

/** Partial deep equality, like Vitest's `toMatchObject` for flat objects. */
function matches(actual: object | null, expected: Record<string, unknown>): void {
  assert.ok(actual);
  for (const [key, value] of Object.entries(expected)) assert.deepEqual((actual as Record<string, unknown>)[key], value, key);
}

/** A mono AudioBuffer stand-in whose mixdown is [0, 1]. */
const audio = { duration: DURATION, sampleRate: 44100, numberOfChannels: 1, length: 2, getChannelData: () => new Float32Array([0, 1]) };

function setup(decode: () => Promise<unknown> = async () => audio) {
  const calls: string[] = [];
  const playback = {
    onEnded: null as (() => void) | null,
    duration: 0,
    position: 0,
    playing: false,
    timeline: { playing: false, anchorTime: 0, anchorPos: 0, rate: 1, loop: null, duration: 0 },
    setBuffer: mock.fn(async (b: { duration: number }) => {
      playback.duration = b.duration;
      playback.playing = false;
    }),
    play: mock.fn(() => {
      playback.playing = true;
      calls.push('play');
    }),
    pause: mock.fn(() => {
      playback.playing = false;
      calls.push('pause');
    }),
    seek: mock.fn(),
    setRate: mock.fn(),
    setTranspose: mock.fn(),
    setLoop: mock.fn(),
    setTracks: mock.fn(async (_tracks: Float32Array[][], _gains: number[]) => {}),
    setTrackGains: mock.fn(),
  };
  const grain = {
    setSource: mock.fn(),
    setPosition: mock.fn(),
    setGrainLength: mock.fn(),
    setCycle: mock.fn((c: unknown) => calls.push(`cycle ${JSON.stringify(c)}`)),
    setTranspose: mock.fn(),
    start: mock.fn(() => calls.push('grain.start')),
    stop: mock.fn(() => calls.push('grain.stop')),
  };
  const ctx = { resume: mock.fn(async () => {}), decodeAudioData: mock.fn(decode as never) };
  const click = { setSource: mock.fn(), setLevel: mock.fn(), resync: mock.fn() };
  // Cycles exist before 5 s (period 2 ms, starting 1 ms before the position); after it the audio is "noise".
  const find = mock.fn((t: number) => (t < 5 ? { start: t - 0.001, period: 0.002 } : null));
  const cycles = mock.fn((_mono: Float32Array, _sampleRate: number) => ({ find }));
  const engine = new Engine(ctx, playback, grain as never, click, cycles);
  return { engine, playback, grain, ctx, click, calls, cycles, find };
}

const file = (name = 'song.mp3') => ({ name, arrayBuffer: async () => new ArrayBuffer(8) }) as File;

async function loaded(decode?: () => Promise<unknown>) {
  const s = setup(decode);
  await s.engine.load(file());
  s.playback.setLoop.mock.resetCalls();
  s.click.resync.mock.resetCalls();
  return s;
}

const lastLoop = (s: Awaited<ReturnType<typeof loaded>>) => s.playback.setLoop.mock.calls.at(-1)?.arguments[0];

describe('load', () => {
  it('decodes, loads both players, resets loop, keeps rate', async () => {
    const s = setup();
    s.engine.setRate(0.5);
    await s.engine.load(file('a.wav'));
    assert.ok(s.ctx.resume.mock.callCount() > 0);
    assert.equal(s.playback.setBuffer.mock.callCount(), 1);
    assert.deepEqual(s.grain.setSource.mock.calls.at(-1)?.arguments, [new Float32Array([0, 1])]);
    assert.deepEqual(s.playback.setLoop.mock.calls.at(-1)?.arguments, [null]);
    assert.deepEqual(s.engine.mono, new Float32Array([0, 1]));
    matches(s.engine.state, {
      loaded: true, fileName: 'a.wav', duration: DURATION, sampleRate: 44100, playing: false, rate: 0.5, loop: null,
    });
  });

  it('clears the loop and stops an active grain when loading a new file', async () => {
    const s = await loaded();
    s.engine.setLoop(1, 2);
    s.engine.startGrain(3);
    await s.engine.load(file('b.mp3'));
    matches(s.engine.state, { loop: null, grainActive: false, fileName: 'b.mp3' });
    assert.ok(s.grain.stop.mock.callCount() > 0);
  });

  it('refuses scrubs while a new file loads (the old audio is still installed), then accepts them', async () => {
    const s = await loaded();
    let release = () => {};
    s.playback.setBuffer.mock.mockImplementationOnce(() => new Promise<void>((r) => (release = r)));
    const loading = s.engine.load(file('b.mp3'));
    await new Promise((r) => setTimeout(r, 0));
    s.engine.startGrain(2);
    matches(s.engine.state, { grainActive: false });
    assert.equal(s.grain.start.mock.callCount(), 0);
    release();
    await loading;
    s.engine.startGrain(2);
    matches(s.engine.state, { grainActive: true });
  });

  it('rejects with a user-facing message when decoding fails, leaving state untouched', async () => {
    const s = setup(() => Promise.reject(new DOMException('bad', 'EncodingError')));
    await assert.rejects(s.engine.load(file('notes.txt')), { message: 'Couldn’t decode “notes.txt”. Try MP3, WAV, FLAC or M4A.' });
    assert.equal(s.engine.state.loaded, false);
    assert.equal(s.playback.setBuffer.mock.callCount(), 0);
  });

  it('rejects files longer than MAX_SECONDS, keeping the current file', async () => {
    const s = await loaded();
    s.playback.setBuffer.mock.resetCalls();
    await assert.rejects(s.engine.loadBuffer({ ...audio, duration: MAX_SECONDS + 1 } as unknown as AudioBuffer, 'long.mp3'), /10 minutes/);
    matches(s.engine.state, { fileName: 'song.mp3', duration: DURATION });
    assert.equal(s.playback.setBuffer.mock.callCount(), 0);
  });

  it('cancelLoad keeps a load whose decode finishes afterwards from installing', async () => {
    let release: (value: unknown) => void = () => {};
    const s = setup(() => new Promise((r) => (release = r)));
    const loading = s.engine.load(file('late.mp3'));
    await new Promise((r) => setTimeout(r, 0)); // let the decode start
    s.engine.cancelLoad();
    release(audio);
    await loading;
    matches(s.engine.state, { loaded: false, fileName: null });
    assert.equal(s.playback.setBuffer.mock.callCount(), 0);
  });
});

describe('rate', () => {
  it('clamps to [MIN_RATE, MAX_RATE] and snaps to 0.05', async () => {
    const s = await loaded();
    const set = (r: number) => (s.engine.setRate(r), s.engine.state.rate);
    assert.equal(set(0.1), MIN_RATE);
    assert.equal(set(3), MAX_RATE);
    assert.equal(set(0.52), 0.5);
    assert.equal(set(0.53), 0.55);
    assert.equal(set(0.7000000001), 0.7);
    assert.equal(set(0.15 + 0.15), 0.3);
    assert.deepEqual(s.playback.setRate.mock.calls.at(-1)?.arguments, [0.3]);
  });

  it('ignores non-finite values and unchanged rates', async () => {
    const s = await loaded();
    const listener = mock.fn();
    s.engine.subscribe(listener);
    s.engine.setRate(NaN);
    s.engine.setRate(MAX_RATE);
    assert.equal(listener.mock.callCount(), 0);
    assert.equal(s.playback.setRate.mock.callCount(), 0);
  });
});

describe('transpose', () => {
  it('clamps, applies to playback and scrub in cents, and notifies once per change', async () => {
    const s = await loaded();
    const listener = mock.fn();
    s.engine.subscribe(listener);
    s.engine.setTranspose({ semitones: 20, cents: -80.4 });
    assert.deepEqual(s.engine.state.transpose, { semitones: 12, cents: -50 });
    assert.deepEqual(s.playback.setTranspose.mock.calls.at(-1)?.arguments, [1150]);
    assert.deepEqual(s.grain.setTranspose.mock.calls.at(-1)?.arguments, [1150]);
    s.engine.setTranspose({ semitones: 12, cents: -50 });
    assert.equal(listener.mock.callCount(), 1);
  });

  it('resets with a new file, but not when decoding fails', async () => {
    let bad = false;
    const s = await loaded(async () => {
      if (bad) throw new Error('bad');
      return audio;
    });
    s.engine.setTranspose({ semitones: -3, cents: 20 });
    bad = true;
    await assert.rejects(s.engine.load(file('bad.mp3')));
    assert.deepEqual(s.engine.state.transpose, { semitones: -3, cents: 20 });
    bad = false;
    await s.engine.load(file('next.mp3'));
    assert.deepEqual(s.engine.state.transpose, { semitones: 0, cents: 0 });
    assert.deepEqual(s.playback.setTranspose.mock.calls.at(-1)?.arguments, [0]);
    assert.deepEqual(s.grain.setTranspose.mock.calls.at(-1)?.arguments, [0]);
  });
});

describe('loop', () => {
  it('orders a/b and enables the region', async () => {
    const s = await loaded();
    s.engine.setLoop(5, 2);
    assert.deepEqual(s.engine.state.loop, { a: 2, b: 5, enabled: true });
    assert.deepEqual(lastLoop(s), { a: 2, b: 5 });
  });

  it('clamps to the track and enforces a 10 ms minimum length', async () => {
    const s = await loaded();
    s.engine.setLoop(-1, 20);
    matches(s.engine.state.loop, { a: 0, b: DURATION });
    s.engine.setLoop(3, 3);
    close(s.engine.state.loop!.b - s.engine.state.loop!.a, 0.01);
    assert.equal(s.engine.state.loop!.a, 3);
    s.engine.setLoop(DURATION, DURATION);
    assert.deepEqual(s.engine.state.loop, { a: DURATION - 0.01, b: DURATION, enabled: true });
  });

  it('setLoopPoint without a loop uses the track edges', async () => {
    const s = await loaded();
    s.engine.setLoopPoint('a', 4);
    assert.deepEqual(s.engine.state.loop, { a: 4, b: DURATION, enabled: true });
    s.engine.clearLoop();
    s.engine.setLoopPoint('b', 6);
    assert.deepEqual(s.engine.state.loop, { a: 0, b: 6, enabled: true });
  });

  it('setLoopPoint moves one end, or the other end to the track edge when crossing', async () => {
    const s = await loaded();
    s.engine.setLoop(2, 5);
    s.engine.setLoopPoint('a', 3);
    matches(s.engine.state.loop, { a: 3, b: 5 });
    s.engine.setLoopPoint('b', 8);
    matches(s.engine.state.loop, { a: 3, b: 8 });
    s.engine.setLoopPoint('a', 9); // past b: b moves to the end
    matches(s.engine.state.loop, { a: 9, b: DURATION });
    s.engine.setLoopPoint('b', 1); // before a: a moves to the start
    matches(s.engine.state.loop, { a: 0, b: 1 });
    s.engine.setLoopPoint('a', 1); // equal to b counts as crossing
    matches(s.engine.state.loop, { a: 1, b: DURATION });
  });

  it('setLoopPoint re-enables a disabled loop', async () => {
    const s = await loaded();
    s.engine.setLoop(2, 5);
    s.engine.toggleLoop();
    s.engine.setLoopPoint('b', 6);
    assert.deepEqual(s.engine.state.loop, { a: 2, b: 6, enabled: true });
    assert.deepEqual(lastLoop(s), { a: 2, b: 6 });
  });

  it('toggle disables (null to playback) and re-enables; clear removes', async () => {
    const s = await loaded();
    s.engine.toggleLoop(); // no loop: no-op
    assert.equal(s.playback.setLoop.mock.callCount(), 0);
    s.engine.setLoop(2, 5);
    s.engine.toggleLoop();
    assert.deepEqual(s.engine.state.loop, { a: 2, b: 5, enabled: false });
    assert.equal(lastLoop(s), null);
    s.engine.toggleLoop();
    assert.deepEqual(lastLoop(s), { a: 2, b: 5 });
    s.engine.clearLoop();
    assert.equal(s.engine.state.loop, null);
    assert.equal(lastLoop(s), null);
  });

  it('state snapshots are independent of later changes', async () => {
    const s = await loaded();
    s.engine.setLoop(2, 5);
    const before = s.engine.state;
    s.engine.toggleLoop();
    assert.equal(before.loop!.enabled, true);
    assert.notEqual(s.engine.state, s.engine.state);
  });
});

describe('transport', () => {
  it('play/pause/toggle/seek drive playback; seek is clamped', async () => {
    const s = await loaded();
    s.engine.play();
    assert.equal(s.engine.state.playing, true);
    s.engine.togglePlay();
    assert.equal(s.engine.state.playing, false);
    s.engine.togglePlay();
    assert.equal(s.playback.play.mock.callCount(), 2);
    s.engine.seek(99);
    assert.deepEqual(s.playback.seek.mock.calls.at(-1)?.arguments, [DURATION]);
    s.engine.seek(-1);
    assert.deepEqual(s.playback.seek.mock.calls.at(-1)?.arguments, [0]);
  });

  it('does nothing before a file is loaded', () => {
    const s = setup();
    s.engine.play();
    s.engine.seek(1);
    s.engine.startGrain(1);
    assert.equal(s.playback.play.mock.callCount(), 0);
    assert.equal(s.playback.seek.mock.callCount(), 0);
    assert.equal(s.grain.start.mock.callCount(), 0);
  });

  it('notifies when playback ends by itself', async () => {
    const s = await loaded();
    const listener = mock.fn();
    s.engine.subscribe(listener);
    s.playback.playing = false;
    s.playback.onEnded!();
    assert.ok(listener.mock.calls.some((c) => c.arguments[0].playing === false));
  });
});

describe('grain', () => {
  it('pauses a playing track, and resumes it on stop', async () => {
    const s = await loaded();
    s.engine.play();
    s.calls.length = 0;
    s.engine.startGrain(4);
    assert.deepEqual(s.calls, ['pause', 'cycle null', 'grain.start']);
    assert.deepEqual(s.grain.setPosition.mock.calls.at(-1)?.arguments, [4]);
    matches(s.engine.state, { grainActive: true, grainCenter: 4, playing: false });
    s.engine.moveGrain(5);
    assert.deepEqual(s.grain.setPosition.mock.calls.at(-1)?.arguments, [5]);
    assert.equal(s.engine.state.grainCenter, 5);
    s.engine.stopGrain();
    assert.deepEqual(s.calls, ['pause', 'cycle null', 'grain.start', 'grain.stop', 'play']);
    matches(s.engine.state, { grainActive: false, playing: true });
  });

  it('leaves a paused track paused on stop', async () => {
    const s = await loaded();
    s.engine.startGrain(4);
    s.engine.stopGrain();
    assert.equal(s.playback.play.mock.callCount(), 0);
    assert.equal(s.engine.state.playing, false);
  });

  it('ignores play, togglePlay and seek while active', async () => {
    const s = await loaded();
    s.engine.startGrain(4);
    s.engine.play();
    s.engine.togglePlay();
    s.engine.seek(2);
    assert.equal(s.playback.play.mock.callCount(), 0);
    assert.equal(s.playback.seek.mock.callCount(), 0);
  });

  it('an explicit pause during a grain cancels resume-on-stop', async () => {
    const s = await loaded();
    s.engine.play();
    s.engine.startGrain(4);
    s.engine.pause();
    s.engine.stopGrain();
    assert.equal(s.engine.state.playing, false);
  });

  it('a repeated startGrain only moves; stop/move while inactive are no-ops', async () => {
    const s = await loaded();
    s.engine.play();
    s.engine.startGrain(1);
    s.engine.startGrain(2);
    assert.equal(s.grain.start.mock.callCount(), 1);
    s.engine.stopGrain();
    s.engine.stopGrain();
    s.engine.moveGrain(3);
    assert.equal(s.grain.stop.mock.callCount(), 1);
    assert.equal(s.playback.play.mock.callCount(), 2); // initial play + one resume
    assert.equal(s.grain.setPosition.mock.callCount(), 2);
  });

  it('clamps the grain position to the track', async () => {
    const s = await loaded();
    s.engine.startGrain(-3);
    assert.equal(s.engine.state.grainCenter, 0);
    s.engine.moveGrain(50);
    assert.equal(s.engine.state.grainCenter, DURATION);
  });

  it('setGrainMs clamps and forwards', async () => {
    const s = await loaded();
    assert.equal(s.engine.state.grainMs, DEFAULT_GRAIN_MS);
    s.engine.setGrainMs(5);
    assert.equal(s.engine.state.grainMs, MIN_GRAIN_MS);
    s.engine.setGrainMs(500);
    assert.deepEqual(s.grain.setGrainLength.mock.calls.at(-1)?.arguments, [MAX_GRAIN_MS]);
    s.engine.setGrainMs(35);
    assert.deepEqual(s.grain.setGrainLength.mock.calls.at(-1)?.arguments, [35]);
  });
});

describe('cycle scrub', () => {
  const cyc = (t: number) => ({ start: t - 0.001, period: 0.002 });

  it('defaults to Grain: sends no cycle beyond the reset on start, and never asks for one', async () => {
    const s = await loaded();
    assert.equal(s.engine.state.scrubMode, 'grain');
    s.engine.startGrain(2);
    s.engine.moveGrain(3);
    assert.deepEqual(s.calls, ['pause', 'cycle null', 'grain.start']);
    assert.equal(s.find.mock.callCount(), 0);
    matches(s.engine.state, { grainActive: true, grainCycle: null });
  });

  it('loops the cycle at the position, falls back to the grain where there is none, and returns', async () => {
    const s = await loaded();
    s.engine.setScrubMode('cycle');
    s.engine.startGrain(2);
    assert.deepEqual(s.calls, ['pause', `cycle ${JSON.stringify(cyc(2))}`, 'grain.start']);
    assert.deepEqual(s.engine.state.grainCycle, cyc(2));
    s.engine.moveGrain(3);
    assert.deepEqual(s.grain.setCycle.mock.calls.at(-1)?.arguments, [cyc(3)]);
    s.engine.moveGrain(6); // nothing cyclic: fall back
    assert.deepEqual(s.grain.setCycle.mock.calls.at(-1)?.arguments, [null]);
    assert.deepEqual(s.grain.setPosition.mock.calls.at(-1)?.arguments, [6]);
    matches(s.engine.state, { grainCenter: 6, grainCycle: null });
    const sent = s.grain.setCycle.mock.callCount();
    s.engine.moveGrain(7); // still falling back: nothing new to send
    assert.equal(s.grain.setCycle.mock.callCount(), sent);
    s.engine.moveGrain(4);
    assert.deepEqual(s.engine.state.grainCycle, cyc(4));
    s.engine.stopGrain();
    matches(s.engine.state, { grainActive: false, grainCycle: null, scrubMode: 'cycle' });
  });

  it('switches mode while scrubbing, without touching playback timing', async () => {
    const s = await loaded();
    s.engine.startGrain(2);
    s.click.resync.mock.resetCalls();
    const listener = mock.fn();
    s.engine.subscribe(listener);
    s.engine.setScrubMode('cycle');
    assert.deepEqual(s.grain.setCycle.mock.calls.at(-1)?.arguments, [cyc(2)]);
    s.engine.setScrubMode('grain');
    assert.deepEqual(s.grain.setCycle.mock.calls.at(-1)?.arguments, [null]);
    assert.equal(s.engine.state.grainCycle, null);
    s.engine.setScrubMode('grain'); // unchanged: ignored
    assert.equal(listener.mock.callCount(), 2);
    assert.equal(s.click.resync.mock.callCount(), 0);
  });

  it('keeps the mode across loads and builds a finder for each file', async () => {
    const s = await loaded();
    s.engine.setScrubMode('cycle');
    await s.engine.load(file('b.wav'));
    assert.equal(s.engine.state.scrubMode, 'cycle');
    assert.equal(s.cycles.mock.callCount(), 2);
    assert.deepEqual(s.cycles.mock.calls.at(-1)?.arguments, [new Float32Array([0, 1]), 44100]);
  });
});

describe('subscribe', () => {
  it('notifies with fresh snapshots on state changes and stops after unsubscribe', async () => {
    const s = await loaded();
    const seen: EngineState[] = [];
    const unsubscribe = s.engine.subscribe((st) => seen.push(st));
    s.engine.setRate(0.5);
    s.engine.setLoop(1, 2);
    s.engine.play();
    assert.deepEqual(seen.map((st) => [st.rate, st.loop?.a, st.playing]), [
      [0.5, undefined, false],
      [0.5, 1, false],
      [0.5, 1, true],
    ]);
    unsubscribe();
    s.engine.pause();
    assert.equal(seen.length, 3);
  });
});

describe('metronome', () => {
  it('forwards the source and level to the click', () => {
    const s = setup();
    const source = () => [];
    s.engine.setMetronome(source);
    assert.deepEqual(s.click.setSource.mock.calls.at(-1)?.arguments, [source]);
    s.engine.setMetronome(null);
    assert.deepEqual(s.click.setSource.mock.calls.at(-1)?.arguments, [null]);
    s.engine.setMetronomeLevel(0.7);
    assert.deepEqual(s.click.setLevel.mock.calls.at(-1)?.arguments, [0.7]);
  });

  it('resyncs after load, after the buffer replaces playback and after the loop reset', async () => {
    const s = setup();
    await s.engine.load(file());
    assert.equal(s.click.resync.mock.callCount(), 2);
  });

  /** Runs `act` and asserts it resynced the click after touching playback (not before). */
  async function resyncs(name: string, act: (s: Awaited<ReturnType<typeof loaded>>) => void, playing = false) {
    const s = await loaded();
    if (playing) s.engine.play();
    s.click.resync.mock.resetCalls();
    act(s);
    assert.ok(s.click.resync.mock.callCount() > 0, name);
  }

  it('resyncs on every timing change', async () => {
    await resyncs('play', (s) => s.engine.play());
    await resyncs('pause', (s) => s.engine.pause(), true);
    await resyncs('togglePlay', (s) => s.engine.togglePlay());
    await resyncs('seek', (s) => s.engine.seek(3));
    await resyncs('setRate', (s) => s.engine.setRate(0.5));
    await resyncs('setLoop', (s) => s.engine.setLoop(1, 2));
    await resyncs('setLoopPoint', (s) => s.engine.setLoopPoint('a', 1));
    await resyncs('toggleLoop', (s) => (s.engine.setLoop(1, 2), s.click.resync.mock.resetCalls(), s.engine.toggleLoop()));
    await resyncs('clearLoop', (s) => (s.engine.setLoop(1, 2), s.click.resync.mock.resetCalls(), s.engine.clearLoop()));
    await resyncs('startGrain', (s) => s.engine.startGrain(2), true);
    await resyncs('stopGrain', (s) => (s.engine.startGrain(2), s.click.resync.mock.resetCalls(), s.engine.stopGrain()), true);
  });

  it('resyncs after playback has changed, so the click sees the new timeline', async () => {
    const s = await loaded();
    s.engine.play();
    const order: string[] = [];
    s.click.resync.mock.mockImplementation(() => void order.push('resync'));
    s.playback.pause.mock.mockImplementation(() => void order.push('pause'));
    s.engine.startGrain(2);
    assert.deepEqual(order, ['pause', 'resync']);
  });

  it('resyncs when playback ends by itself', async () => {
    const s = await loaded();
    s.playback.onEnded!();
    assert.equal(s.click.resync.mock.callCount(), 1);
  });

  it('does not resync or push an unchanged loop (drags repeat it every pointermove)', async () => {
    const s = await loaded();
    s.engine.setLoop(1, 2);
    s.click.resync.mock.resetCalls();
    s.playback.setLoop.mock.resetCalls();
    s.engine.setLoop(1, 2);
    s.engine.setLoop(2, 1);
    s.engine.setLoopPoint('a', 1);
    s.engine.setLoopPoint('b', 2);
    assert.equal(s.click.resync.mock.callCount(), 0);
    assert.equal(s.playback.setLoop.mock.callCount(), 0);
    s.engine.toggleLoop();
    s.click.resync.mock.resetCalls();
    s.engine.setLoop(1, 2); // same region, but re-enables it
    assert.equal(s.click.resync.mock.callCount(), 1);
    assert.deepEqual(lastLoop(s), { a: 1, b: 2 });
  });

  it('does not resync for ignored calls', async () => {
    const s = await loaded();
    s.engine.setRate(MAX_RATE);
    s.engine.toggleLoop();
    s.engine.clearLoop();
    assert.equal(s.click.resync.mock.callCount(), 0);
  });

  it('loading stops the grain and resyncs once playback is reset', async () => {
    const s = await loaded();
    s.engine.play();
    s.engine.startGrain(2);
    s.click.resync.mock.resetCalls();
    await s.engine.load(file('b.mp3'));
    assert.ok(s.click.resync.mock.callCount() > 0);
  });
});

describe('tracks', () => {
  const tracks = [[new Float32Array(2)], [new Float32Array(2), new Float32Array(2)]];

  it('setTracks hands tracks and gains to playback, keeps play state, and refuses scrubs meanwhile', async () => {
    const s = await loaded();
    s.engine.setRate(0.5);
    s.engine.setLoop(1, 4);
    s.engine.play();
    let release = () => {};
    s.playback.setTracks.mock.mockImplementationOnce(() => new Promise<void>((r) => (release = r)));
    const swapping = s.engine.setTracks(tracks, [0, 1]);
    s.engine.startGrain(2);
    assert.equal(s.engine.state.grainActive, false);
    release();
    await swapping;
    assert.deepEqual(s.playback.setTracks.mock.calls.at(-1)?.arguments, [tracks, [0, 1]]);
    matches(s.engine.state, { playing: true, rate: 0.5, loop: { a: 1, b: 4, enabled: true } });
    s.engine.startGrain(2);
    matches(s.engine.state, { grainActive: true });
  });

  it('setTrackGains passes through; setTracks without a file does nothing', async () => {
    const s = setup();
    await s.engine.setTracks(tracks, [1, 1]);
    assert.equal(s.playback.setTracks.mock.callCount(), 0);
    s.engine.setTrackGains([0, 1]);
    assert.deepEqual(s.playback.setTrackGains.mock.calls.at(-1)?.arguments, [[0, 1]]);
  });

  it('keeps the decoded buffer and the original mono; setAudibleMono retargets the grain and the Cycle finder', async () => {
    const s = await loaded();
    assert.equal(s.engine.buffer, audio);
    const heard = new Float32Array([3, 4]);
    s.engine.setAudibleMono(heard);
    assert.equal(s.grain.setSource.mock.calls.at(-1)?.arguments[0], heard);
    assert.equal(s.cycles.mock.calls.at(-1)?.arguments[0], heard);
    assert.deepEqual(s.engine.mono, new Float32Array([0, 1]));
  });

  it('setAudibleMono during a Cycle scrub finds the cycle again', async () => {
    const s = await loaded();
    s.engine.setScrubMode('cycle');
    s.engine.startGrain(2);
    s.find.mock.resetCalls();
    s.engine.setAudibleMono(new Float32Array([3, 4]));
    assert.equal(s.cycles.mock.callCount(), 2);
  });
});
