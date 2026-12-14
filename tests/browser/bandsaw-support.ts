import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test as base } from '@playwright/test';
import type { Page } from '@playwright/test';
import { chord, rest, render as chordSamples, steady } from '../chord-fixtures.ts';
import type { Spec } from '../chord-fixtures.ts';
import { melody as melodySamples } from '../note-fixtures.ts';
import type { Tone } from '../note-fixtures.ts';
import { clicks, grid, whiteNoise } from '../tempo-fixtures.ts';
import { noteColor } from '../../src/bandsaw/notes/color.ts';
import { bands } from '../../src/bandsaw/separate/fake.ts';
import { MODELS } from '../../src/bandsaw/separate/types.ts';
import { crc32 } from '../../src/bandsaw/stems/crc32.ts';
import { encodeFlac, quantize16 } from '../../src/bandsaw/stems/flac.ts';
import { writeZip } from '../../src/bandsaw/stems/zip.ts';

export const PAGE = '/bandsaw/';
export { expect };

// Fixtures

const SAMPLE_RATE = 44100;
const TAU = 2 * Math.PI;
const DIR = join(process.cwd(), 'test-results', 'bandsaw-fixtures');

function wav(channels: number, seconds: number, sample: (t: number, channel: number) => number): Buffer {
  const frames = SAMPLE_RATE * seconds;
  const data = Buffer.alloc(frames * channels * 2);
  for (let i = 0; i < frames; i += 1) {
    for (let c = 0; c < channels; c += 1) {
      const value = Math.round(Math.max(-1, Math.min(1, sample(i / SAMPLE_RATE, c))) * 32767);
      data.writeInt16LE(value, (i * channels + c) * 2);
    }
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

/** Mono 16-bit WAV of precomputed samples at 44.1 kHz. */
const samples = (data: Float32Array): Buffer => wav(1, data.length / SAMPLE_RATE, (t) => data[Math.round(t * SAMPLE_RATE)] ?? 0);

/** Click track at 100 BPM, first beat at 0.37 s, 3/4 accents: the 2nd beat of the track (0.97 s) and every 3rd after it. */
export const CLICKS = { bpm: 100, offset: 0.37, downbeat: 0.97, barSeconds: 1.8, seconds: 12 };

/** An expected note bar: `midi` may be detuned (colors follow the rounded note); times in seconds. */
export interface Bar {
  midi: number;
  t0: number;
  t1: number;
}
const CELL = 0.125; // a sixteenth note at 120 BPM
const cells = (list: Array<[midi: number, from: number, to: number]>): Bar[] => list.map(([midi, a, b]) => ({ midi, t0: a * CELL, t1: b * CELL }));
const harmonic = (tones: Bar[], seconds: number) => samples(melodySamples(tones as Tone[], seconds, 3));

/**
 * 10 s of sine melody on the 120 BPM grid (offset 0): `bars` are the notes the lane must show, `hidden` the one it must not
 * (one sixteenth long). The D5 is played at 7.06-7.56 s, 60 ms off the grid, and shows snapped to 7-7.625 s. Detuned A3
 * (+8 cents) and a bass E2 included, rests between.
 */
const MELODY_BARS = cells([[60, 4, 8], [64, 8, 12], [67, 12, 16], [72, 16, 24], [57.08, 28, 36], [40, 40, 48], [74, 56, 61], [66, 64, 72], [71, 76, 78]]);
const MELODY_HIDDEN = cells([[67, 50, 51]]);
export const MELODY = {
  seconds: 10,
  bars: MELODY_BARS,
  hidden: MELODY_HIDDEN,
  tones: [...MELODY_BARS.map((b) => (b.midi === 74 ? { midi: 74, t0: 7.06, t1: 7.56 } : b)), ...MELODY_HIDDEN],
};
/**
 * Pure-sine bass and lead melodies on the 120 BPM grid for the separation cases: the fake separator (separate/fake.ts) puts the bass
 * (100-300 Hz) in its Bass stem and the lead (300-900 Hz) in Other, with almost nothing in the other stems. Their onsets coincide where
 * both play (a stem sees the other's note boundaries as faint clicks, which would split a held note) and the melodies are otherwise apart.
 */
export const STEMS = {
  seconds: 8,
  bass: cells([[52, 4, 12], [55, 12, 20], [50, 36, 48]]),
  lead: cells([[67, 4, 12], [71, 12, 20], [74, 24, 32], [69, 52, 60]]),
};
/** A second, shorter melody (for the new-file cases). */
export const MELODY_B = { seconds: 5, bars: cells([[62, 8, 16], [66, 24, 32]]) };
/** Quarter notes every 0.5 s (0.45 s long, from 0.3 s) with a clear attack each, for Auto mode. */
export const MELODY_AUTO = {
  seconds: 12,
  bars: Array.from({ length: 22 }, (_, k): Bar => ({ midi: [60, 62, 64, 65, 67, 69, 71, 72][k % 8]!, t0: 0.3 + 0.5 * k, t1: 0.75 + 0.5 * k })),
};
/** An expected chord block: root pitch class, quality, and times in seconds. */
export interface ChordBlock {
  root: number;
  t0: number;
  t1: number;
  label: string;
}
const chordFile = (specs: Spec[]) => samples(chordSamples(specs, steady(120, specs.reduce((n, s) => n + s.beats, 0))));
/** 12 s of F | Dm | B♭ | C (2 s each), a 2 s rest, then F, on the 120 BPM grid (beats 0.5 s); the key is F major. */
export const CHORDS = {
  seconds: 12,
  key: 'Key: F major',
  specs: [chord(5, 'maj', 4), chord(2, 'min', 4), chord(10, 'maj', 4), chord(0, 'maj', 4), rest(4), chord(5, 'maj', 4)],
  blocks: [
    { root: 5, t0: 0, t1: 2, label: 'F: F A C' },
    { root: 2, t0: 2, t1: 4, label: 'Dm: D F A' },
    { root: 10, t0: 4, t1: 6, label: 'B♭: B♭ D F' },
    { root: 0, t0: 6, t1: 8, label: 'C: C E G' },
    { root: 5, t0: 10, t1: 12, label: 'F: F A C' },
  ] as ChordBlock[],
};
/** A second, shorter progression for the new-file cases: G | C | D (2 s each). */
export const CHORDS_B = {
  seconds: 6,
  key: 'Key: G major',
  specs: [chord(7, 'maj', 4), chord(0, 'maj', 4), chord(2, 'maj', 4)],
  blocks: [
    { root: 7, t0: 0, t1: 2, label: 'G: G B D' },
    { root: 0, t0: 2, t1: 4, label: 'C: C E G' },
    { root: 2, t0: 4, t1: 6, label: 'D: D F♯ A' },
  ] as ChordBlock[],
};
/** MELODY repeated every 10 s for 10 minutes. */
const MELODY_LONG = Array.from({ length: 60 }, (_, k) => MELODY.tones.map((b) => ({ ...b, t0: b.t0 + 10 * k, t1: b.t1 + 10 * k }))).flat();

const bigTone = (seconds: number): Buffer =>
  wav(1, seconds, (t) => {
    const f = 110 * 2 ** (Math.floor(t / 2) % 12 / 12);
    return 0.4 * (Math.sin(TAU * f * t) + 0.3 * Math.sin(2 * TAU * f * t) + (Math.random() - 0.5) * 0.05);
  });

const FIXTURES = {
  'sine440.wav': () => wav(1, 10, (t) => 0.5 * Math.sin(TAU * 440 * t)),
  // 110 Hz fundamental with 8 harmonics at 1/k amplitude.
  'harm110.wav': () =>
    wav(1, 10, (t) => {
      let sum = 0;
      for (let k = 1; k <= 8; k += 1) sum += Math.sin(TAU * 110 * k * t) / k;
      return 0.3 * sum;
    }),
  // 110 Hz and 3 kHz together: the fake separator puts them in different stems (bass; guitar or, with 4 stems, vocals).
  'bands.wav': () => wav(1, 10, (t) => 0.3 * (Math.sin(TAU * 110 * t) + Math.sin(TAU * 3000 * t))),
  'stereo.wav': () => wav(2, 6, (t, c) => 0.5 * Math.sin(TAU * (c ? 330 : 220) * t)),
  // 5 s of 440 Hz, then 5 s of 220 Hz.
  'tones440_220.wav': () => wav(1, 10, (t) => 0.5 * Math.sin(TAU * (t < 5 ? 440 : 220) * t)),
  // 3 s of silence, then 3 s of 440 Hz.
  'silence_then_tone.wav': () => wav(1, 6, (t) => (t < 3 ? 0 : 0.5 * Math.sin(TAU * 440 * t))),
  'silence10.wav': () => wav(1, 10, () => 0),
  'noise10.wav': () => samples(whiteNoise(10, 0.3)),
  'clicks100.wav': () => samples(clicks(grid(CLICKS.bpm, CLICKS.offset, CLICKS.seconds), CLICKS.seconds, (i) => i % 3 === 1)),
  'melody.wav': () => harmonic(MELODY.tones, MELODY.seconds),
  'melodyB.wav': () => harmonic(MELODY_B.bars, MELODY_B.seconds),
  'stems.wav': () => {
    const [bass, lead] = [STEMS.bass, STEMS.lead].map((tones) => melodySamples(tones as Tone[], STEMS.seconds, 1, 0.3));
    return samples(bass!.map((v, i) => v + lead![i]!));
  },
  'melodyAuto.wav': () => harmonic(MELODY_AUTO.bars, MELODY_AUTO.seconds),
  'chords.wav': () => chordFile(CHORDS.specs),
  'chordsB.wav': () => chordFile(CHORDS_B.specs),
  // ~53 MB; only generated when the opt-in big-file tests ask for it.
  'melody10min.wav': () => harmonic(MELODY_LONG, 600),
  'notaudio.wav': () => Buffer.from('this is not audio at all, just text'),
  // Stepped tone plus noise: ~5 MB (60 s, the default for frame pacing) or ~50 MB (10 min, only with E2E_BIG=1).
  'big60s.wav': () => bigTone(60),
  'big10min.wav': () => bigTone(600),
};
export type FixtureName = keyof typeof FIXTURES;

/** Absolute path of a fixture under `test-results/`, generated first if missing. */
export function fixture(name: FixtureName): string {
  const file = join(DIR, name);
  if (!existsSync(file)) {
    mkdirSync(DIR, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, FIXTURES[name]());
    renameSync(tmp, file); // atomic, in case runs overlap
  }
  return file;
}

// Zips

export interface ZipItem {
  name: string;
  data: Uint8Array;
}

/** A zip (stored) of `items`. */
export async function zipBytes(items: readonly ZipItem[]): Promise<Buffer> {
  const zip = writeZip(items.map(({ name, data }) => ({ name, data, crc: crc32(data) })));
  return Buffer.from(await zip.arrayBuffer());
}

/** Sine WAV, `amp` peak, the same in every channel (so a mono and a stereo one sum to a known level). */
export const toneWav = (hz: number, seconds: number, { channels = 1, amp = 0.1 } = {}): Buffer => wav(channels, seconds, (t) => amp * Math.sin(TAU * hz * t));

/**
 * What "Download stems" would save for a mono fixture, built in Node: the original WAV as `Song.wav` and the fake separator's
 * bands (separate/fake.ts) as stereo 16-bit FLACs `Song_<stem>.flac`, in model order.
 */
export async function stemsZip(name: FixtureName): Promise<Buffer> {
  const original = readFileSync(fixture(name));
  const x = Float32Array.from({ length: (original.length - 44) / 2 }, (_, i) => original.readInt16LE(44 + 2 * i) / 32768);
  const stems = bands(x, SAMPLE_RATE, MODELS.htdemucs_6s.stems.length);
  return zipBytes([
    { name: 'Song.wav', data: original },
    ...MODELS.htdemucs_6s.stems.map((stem, k) => ({ name: `Song_${stem}.flac`, data: encodeFlac(quantize16([stems[k]!, stems[k]!]), 2, SAMPLE_RATE) })),
  ]);
}

// Audio tap

/** Patches `connect()` so everything wired to a destination also feeds an AnalyserNode. It sits before the output sink, so it works while muted. */
function installTap(): void {
  type Tapped = BaseAudioContext & { __an?: AnalyserNode };
  const contexts: Tapped[] = [];
  const connect = AudioNode.prototype.connect as (this: AudioNode, ...args: unknown[]) => unknown;
  (AudioNode.prototype as { connect: unknown }).connect = function (this: AudioNode, destination: unknown, ...rest: unknown[]) {
    if (destination instanceof AudioDestinationNode) {
      const context = this.context as Tapped;
      if (!context.__an) {
        context.__an = context.createAnalyser();
        context.__an.fftSize = 2048;
        contexts.push(context);
      }
      connect.call(this, context.__an);
    }
    return connect.call(this, destination, ...rest);
  };
  const w = window as unknown as Record<string, unknown>;
  w.__peak = () => {
    const analyser = contexts[0]?.__an;
    if (!analyser) return -1;
    const samples = new Float32Array(2048);
    analyser.getFloatTimeDomainData(samples);
    return samples.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
  };
  // Frequency of the output from its rising zero crossings (interpolated) over one analyser window; 0 without 3 of them.
  w.__freq = () => {
    const analyser = contexts[0]?.__an;
    if (!analyser) return 0;
    const x = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(x);
    const at: number[] = [];
    for (let i = 1; i < x.length; i += 1) if (x[i - 1]! < 0 && x[i]! >= 0) at.push(i - 1 + x[i - 1]! / (x[i - 1]! - x[i]!));
    return at.length < 3 ? 0 : (analyser.context.sampleRate * (at.length - 1)) / (at.at(-1)! - at[0]!);
  };
  w.__ctxState = () => contexts[0]?.state;
  w.__ctxTime = () => contexts[0]?.currentTime ?? -1;
  // Running maximum of the tap, sampled faster than the analyser window, so a short click can't fall between two reads.
  let max = 0;
  setInterval(() => (max = Math.max(max, (w.__peak as () => number)())), 20);
  w.__peakMax = (reset: boolean) => {
    const m = max;
    if (reset) max = 0;
    return m;
  };
  // Running maximum of the sample-to-sample step of the tap (a click or discontinuity shows as a step far above a sine's slope).
  let step = 0;
  setInterval(() => {
    const analyser = contexts[0]?.__an;
    if (!analyser) return;
    const x = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(x);
    for (let i = 1; i < x.length; i += 1) step = Math.max(step, Math.abs(x[i]! - x[i - 1]!));
  }, 20);
  w.__stepMax = (reset: boolean) => {
    const m = step;
    if (reset) step = 0;
    return m;
  };
  // Metronome clicks as scheduled: the buffer-source starts of short buffers (context time and buffer peak: the accent click is the louder one).
  const clickLog: Array<{ at: number; peak: number }> = [];
  w.__clickLog = clickLog;
  const start = AudioBufferSourceNode.prototype.start as (this: AudioBufferSourceNode, ...args: unknown[]) => void;
  (AudioBufferSourceNode.prototype as { start: unknown }).start = function (this: AudioBufferSourceNode, when?: number, ...rest: unknown[]) {
    const buffer = this.buffer;
    if (buffer && buffer.duration < 0.05) clickLog.push({ at: when ?? 0, peak: buffer.getChannelData(0).reduce((m, v) => Math.max(m, Math.abs(v)), 0) });
    return start.call(this, when, ...rest);
  };
}

// App

const FILTERED = /favicon|AudioContext was not allowed to start|willReadFrequently|downloadable font:/;

export interface Timeline {
  l: number; t: number; w: number; h: number; d: number;
  /** Vertical middle of the canvas. */
  y: number;
  /** A point below the canvas, still inside the page. */
  below: number;
  /** Screen x of `seconds` in the fit-to-window view. */
  x: (seconds: number) => number;
}

/** A bar found in the note lane: device-pixel x range [x0, x1), the pixel color at its middle, and how many label pixels it holds. */
export interface LaneRun {
  x0: number;
  x1: number;
  rgb: [number, number, number];
  ink: number;
}

export interface Reading {
  note: string;
  cents: string;
  hz: string;
  clarity: number;
  peaks: Array<{ hz: string; note: string; cents: string }>;
}

const parseTime = (text: string): number => {
  const m = text.match(/(\d+):(\d+)\.(\d+)/)!;
  return +m[1]! * 60 + +m[2]! + +m[3]! / 1000;
};
export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
export const argmax = (values: number[]): number => values.indexOf(Math.max(...values));

export class App {
  readonly errors: string[] = [];

  constructor(readonly page: Page) {
    page.on('pageerror', (error) => this.errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error' && !FILTERED.test(message.text())) this.errors.push(message.text());
    });
  }

  text = async (selector: string): Promise<string | null> => (await this.page.locator(selector).count()) ? this.page.locator(selector).first().innerText() : null;
  exists = async (selector: string): Promise<boolean> => (await this.page.locator(selector).count()) > 0;
  /** Polls until `fn` is truthy. */
  until = (fn: () => Promise<unknown> | unknown, message: string, timeout = 5000): Promise<void> => expect.poll(async () => !!(await fn()), { message, timeout }).toBe(true);

  pos = async (): Promise<number> => parseTime(await this.page.locator('[data-position]').innerText());
  duration = async (): Promise<number> => parseTime(await this.page.locator('[data-duration]').innerText());
  playLabel = (): Promise<string> => this.page.locator('[data-play]').innerText();
  loopText = (): Promise<string> => this.page.locator('.loop-range').innerText();
  /** The A/B loop region in seconds, or null ("no region"). */
  region = async (): Promise<[number, number] | null> => {
    const m = (await this.loopText()).match(/A (\d+):([\d.]+) – B (\d+):([\d.]+)/);
    return m && [+m[1]! * 60 + +m[2]!, +m[3]! * 60 + +m[4]!];
  };
  loopOn = (): Promise<boolean> => this.page.locator('[data-loop]').evaluate((el) => el.classList.contains('on'));
  ctxState = (): Promise<string | undefined> => this.page.evaluate(() => (window as unknown as { __ctxState: () => string | undefined }).__ctxState());
  /** Max |sample| at the master output (0 when silent, -1 before the context exists). */
  peak = (): Promise<number> => this.page.evaluate(() => (window as unknown as { __peak: () => number }).__peak());
  /** Largest tap sample over the next `ms` (catches short clicks that a single `peak()` read can miss). */
  async peakOver(ms: number): Promise<number> {
    await this.page.evaluate(() => (window as unknown as { __peakMax: (r: boolean) => number }).__peakMax(true));
    await sleep(ms);
    return this.page.evaluate(() => (window as unknown as { __peakMax: (r: boolean) => number }).__peakMax(false));
  }
  /** Largest sample-to-sample step at the master output over the next `ms`. */
  async stepOver(ms: number): Promise<number> {
    await this.page.evaluate(() => (window as unknown as { __stepMax: (r: boolean) => number }).__stepMax(true));
    await sleep(ms);
    return this.page.evaluate(() => (window as unknown as { __stepMax: (r: boolean) => number }).__stepMax(false));
  }
  /** Output frequency (Hz) from zero crossings of the tap's window: meaningful for a periodic output with one rising crossing per period. */
  freq = (): Promise<number> => this.page.evaluate(() => (window as unknown as { __freq: () => number }).__freq());
  /**
   * Width in CSS px of the scrub highlight (grain or cycle span), read from the canvas's bottom row (below the waveform, no
   * note lane): columns tinted towards the highlight's amber (red well above blue; the background, waveform and loop are bluish).
   */
  scrubWidth = (): Promise<number> =>
    this.page.evaluate(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const c = document.querySelector('canvas')!;
      const row = c.getContext('2d')!.getImageData(0, c.height - 3, c.width, 1).data;
      let n = 0;
      for (let x = 0; x < c.width; x += 1) if (row[x * 4]! - row[x * 4 + 2]! > 15) n += 1;
      return (n * c.clientWidth) / c.width;
    });
  /** The scrub mode buttons' pressed states, as the pressed mode ('' if none or both). */
  scrubMode = (): Promise<string> =>
    this.page.$$eval('[data-scrub-mode]', (buttons) => {
      const on = buttons.filter((b) => b.getAttribute('aria-pressed') === 'true' && b.classList.contains('on'));
      return on.length === 1 ? (on[0] as HTMLElement).dataset.scrubMode! : '';
    });
  /** Metronome clicks scheduled so far, with the context time now. */
  clickLog = (): Promise<{ now: number; clicks: Array<{ at: number; peak: number }> }> =>
    this.page.evaluate(() => {
      const w = window as unknown as { __ctxTime: () => number; __clickLog: Array<{ at: number; peak: number }> };
      return { now: w.__ctxTime(), clicks: [...w.__clickLog] };
    });
  space = (): Promise<void> => this.page.keyboard.press('Space');
  setRange = (selector: string, value: number): Promise<void> => this.page.locator(selector).fill(String(value));
  /** Types into a number field and commits it with Enter. */
  setField = async (selector: string, value: number): Promise<void> => {
    await this.page.locator(selector).fill(String(value));
    await this.page.locator(selector).press('Enter');
  };
  field = (selector: string): Promise<string> => this.page.locator(selector).inputValue();

  async timeline(): Promise<Timeline> {
    const box = (await this.page.locator('.wave canvas').boundingBox())!;
    const d = await this.duration();
    return { l: box.x, t: box.y, w: box.width, h: box.height, d, y: box.y + box.height / 2, below: box.y + box.height + 40, x: (s) => box.x + (box.width * s) / d };
  }

  reading = (): Promise<Reading> =>
    this.page.evaluate(() => {
      const q = (s: string) => (document.querySelector<HTMLElement>(s)?.innerText ?? '');
      const peaks = [...document.querySelectorAll('.peaks .row:not(.empty)')].map((r) => ({
        hz: r.querySelector<HTMLElement>('.hzcol')!.innerText,
        note: r.querySelector<HTMLElement>('.notecol')!.innerText,
        cents: r.querySelector<HTMLElement>('.centscol')!.innerText,
      }));
      return { note: q('.pitch .note'), cents: q('.pitch .cents'), hz: q('.pitch .hz'), clarity: +q('.clarity .value'), peaks };
    });

  /** x positions (device px) of near-white columns in one canvas row: the playhead line. */
  playheadCols = (): Promise<number[]> =>
    this.page.evaluate(() => {
      const c = document.querySelector('canvas')!;
      const y = Math.round((100 * c.height) / c.clientHeight);
      const d = c.getContext('2d')!.getImageData(0, y, c.width, 1).data;
      const xs: number[] = [];
      for (let x = 0; x < c.width; x += 1) if (d[x * 4]! > 235 && d[x * 4 + 1]! > 235 && d[x * 4 + 2]! > 235) xs.push(x);
      return xs;
    });

  /** The canvas's CSS-px height, whether it sits in a view with the lane (`.view.notes`), and whether the Notes toggle is on. */
  canvasHeight = (): Promise<number> => this.page.evaluate(() => document.querySelector('canvas')!.getBoundingClientRect().height);
  laneShown = (): Promise<boolean> => this.page.evaluate(() => !!document.querySelector('canvas')!.closest('.notes'));
  notesOn = (): Promise<boolean> => this.page.locator('[data-notes]').evaluate((el) => el.classList.contains('on') && el.getAttribute('aria-pressed') === 'true');

  /** The rendered RGB of a MIDI note's fill: paints the CSS color on a scratch canvas, so no color math here. */
  swatch = (midi: number): Promise<[number, number, number]> =>
    this.page.evaluate((fill) => {
      const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
      ctx.fillStyle = fill;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      return [d[0]!, d[1]!, d[2]!] as [number, number, number];
    }, noteColor(Math.round(midi)).fill);

  /**
   * Bars in the bottom 22 CSS px of the canvas, or of the strip at the bottom of lane `lane` (index into the headers) when given,
   * read from a row 4 px below the strip's top (above the labels, below the corners):
   * runs of tinted pixels, split where the color leaves the bar's own (adjacent bars) and without specks under 4 device px. The pointer is
   * moved off the canvas first (the cursor line would cut a bar); with no lane the same row lies in the empty waveform.
   * `hash` covers every lane pixel, so a relabel changes it.
   */
  async laneRuns(lane?: number): Promise<{ runs: LaneRun[]; width: number; hash: number }> {
    const box = (await this.page.locator('.wave canvas').boundingBox())!;
    await this.page.mouse.move(box.x + box.width / 2, box.y + box.height + 40);
    return this.page.evaluate(async (lane) => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const c = document.querySelector('canvas')!;
      const r = c.getBoundingClientRect();
      const [kx, ky] = [c.width / r.width, c.height / r.height];
      const ctx = c.getContext('2d')!;
      // The strip's bottom edge in device px: the canvas's, or the lane's (where its header ends).
      const head = lane === undefined ? null : document.querySelectorAll('.heads .head')[lane]!;
      const bottom = head ? Math.round((head.getBoundingClientRect().bottom - r.top) * ky) : c.height;
      const top = Math.round(bottom - 22 * ky);
      const row = ctx.getImageData(0, Math.round(bottom - 18 * ky), c.width, 1).data;
      const px = (x: number) => [row[x * 4]!, row[x * 4 + 1]!, row[x * 4 + 2]!] as [number, number, number];
      const tinted = (p: number[]) => Math.max(...p) - Math.min(...p) >= 25;
      const runs: LaneRun[] = [];
      let x0 = -1;
      let ref: number[] = [];
      const close = (x1: number) => {
        if (x0 >= 0 && x1 - x0 >= 4) runs.push({ x0, x1, rgb: px(Math.round((x0 + x1) / 2)), ink: 0 });
        x0 = -1;
      };
      for (let x = 0; x < c.width; x += 1) {
        const p = px(x);
        if (!tinted(p)) close(x);
        else {
          // A new bar starts where the color leaves the run's own (the 2nd pixel's, past the antialiased edge); the 1 px gap
          // between bars is antialiased into both neighbors, so comparing adjacent pixels would not split them.
          if (x0 >= 0 && x - x0 >= 2 && Math.max(...p.map((v, i) => Math.abs(v - ref[i]!))) > 30) close(x);
          if (x0 < 0) x0 = x;
          if (x - x0 === 1) ref = p;
        }
      }
      close(c.width);
      const strip = ctx.getImageData(0, top, c.width, bottom - top).data;
      for (const run of runs) {
        for (let y = Math.round(7 * ky); y < Math.round(15 * ky); y += 1) {
          for (let x = run.x0 + Math.round(3 * kx); x < run.x1 - Math.round(3 * kx); x += 1) {
            const i = (y * c.width + x) * 4;
            if (Math.abs(strip[i]! - run.rgb[0]) + Math.abs(strip[i + 1]! - run.rgb[1]) + Math.abs(strip[i + 2]! - run.rgb[2]) > 100) run.ink += 1;
          }
        }
      }
      let hash = 0;
      for (let i = 0; i < strip.length; i += 1) hash = (hash * 31 + strip[i]!) | 0;
      return { runs, width: c.width, hash };
    }, lane);
  }

  /**
   * Polls until the lane (or strip of lane `lane`) shows exactly `bars`: x ranges within `tol` device px and the swatch color of each note.
   * `labelled` bars (those at least `minLabelled` seconds long) must also carry label pixels. Returns the ms it took.
   */
  async expectBars(bars: Bar[], { tol = 2, timeout = 3000, minLabelled = 0.5, lane }: { tol?: number; timeout?: number; minLabelled?: number; lane?: number } = {}): Promise<number> {
    const d = await this.duration();
    const t0 = Date.now();
    const colors = await Promise.all(bars.map((b) => this.swatch(b.midi)));
    await expect
      .poll(
        async () => {
          const { runs, width } = await this.laneRuns(lane);
          if (runs.length !== bars.length) return `${runs.length} bars [${runs.map((r) => `${r.x0}-${r.x1}`)}], want ${bars.length}`;
          return bars
            .map((b, i) => {
              const run = runs[i]!;
              const want = [Math.round((b.t0 / d) * width), Math.round((b.t1 / d) * width)];
              const off = Math.max(Math.abs(run.x0 - want[0]!), Math.abs(run.x1 - want[1]!));
              const dc = Math.max(...run.rgb.map((v, k) => Math.abs(v - colors[i]![k]!)));
              if (off > tol) return `bar ${i} at ${run.x0}-${run.x1}, want ${want}`;
              if (dc > 8) return `bar ${i} color [${run.rgb}], want [${colors[i]}]`;
              if (b.t1 - b.t0 >= minLabelled && run.ink < 10) return `bar ${i} has no label (${run.ink} px)`;
              return '';
            })
            .find(Boolean) ?? '';
        },
        { message: 'note bars', timeout },
      )
      .toBe('');
    return Date.now() - t0;
  }

  /** The chord lane's hover text ("Dm: D F A") with the pointer at `seconds` in the fit-to-window view, '' if none. */
  async chordTitle(seconds: number): Promise<string> {
    const tl = await this.timeline();
    await this.page.mouse.move(tl.x(seconds), tl.t + 16 + 11); // RULER_HEIGHT, then the middle of the 22 px lane
    return this.page.evaluate(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      return document.querySelector('canvas')!.title;
    });
  }

  /**
   * Blocks in the chord lane (under the ruler), read from a row 5 px below its top (above the labels): runs of tinted pixels,
   * split where the color leaves the block's own, without specks under 4 device px. No-chord blocks are untinted, so they are
   * gaps. The pointer is moved off the canvas first (the cursor line would cut a block). `hash` covers every lane pixel,
   * so a relabel changes it.
   */
  async chordRuns(): Promise<{ runs: LaneRun[]; width: number; hash: number }> {
    const box = (await this.page.locator('.wave canvas').boundingBox())!;
    await this.page.mouse.move(box.x + box.width / 2, box.y + box.height + 40);
    return this.page.evaluate(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const c = document.querySelector('canvas')!;
      const r = c.getBoundingClientRect();
      const [kx, ky] = [c.width / r.width, c.height / r.height];
      const ctx = c.getContext('2d')!;
      const row = ctx.getImageData(0, Math.round(21 * ky), c.width, 1).data;
      const px = (x: number) => [row[x * 4]!, row[x * 4 + 1]!, row[x * 4 + 2]!] as [number, number, number];
      const tinted = (p: number[]) => Math.max(...p) - Math.min(...p) >= 25;
      const runs: LaneRun[] = [];
      let x0 = -1;
      let ref: number[] = [];
      const close = (x1: number) => {
        if (x0 >= 0 && x1 - x0 >= 4) runs.push({ x0, x1, rgb: px(Math.round((x0 + x1) / 2)), ink: 0 });
        x0 = -1;
      };
      for (let x = 0; x < c.width; x += 1) {
        const p = px(x);
        if (!tinted(p)) close(x);
        else {
          if (x0 >= 0 && x - x0 >= 2 && Math.max(...p.map((v, i) => Math.abs(v - ref[i]!))) > 30) close(x);
          if (x0 < 0) x0 = x;
          if (x - x0 === 1) ref = p;
        }
      }
      close(c.width);
      const lane = ctx.getImageData(0, Math.round(16 * ky), c.width, Math.round(22 * ky)).data;
      for (const run of runs) {
        for (let y = Math.round(7 * ky); y < Math.round(15 * ky); y += 1) {
          for (let x = run.x0 + Math.round(3 * kx); x < run.x1 - Math.round(3 * kx); x += 1) {
            const i = (y * c.width + x) * 4;
            if (Math.abs(lane[i]! - run.rgb[0]) + Math.abs(lane[i + 1]! - run.rgb[1]) + Math.abs(lane[i + 2]! - run.rgb[2]) > 100) run.ink += 1;
          }
        }
      }
      let hash = 0;
      for (let i = 0; i < lane.length; i += 1) hash = (hash * 31 + lane[i]!) | 0;
      return { runs, width: c.width, hash };
    });
  }

  /**
   * Polls until the chord lane shows exactly `blocks`, shifted by `shift` semitones (colors follow the heard root): x ranges
   * within `tol` device px, the swatch color of each root, and label pixels on every block of at least 1 s.
   */
  async expectChords(blocks: ChordBlock[], { tol = 2, timeout = 4000, shift = 0 }: { tol?: number; timeout?: number; shift?: number } = {}): Promise<void> {
    const d = await this.duration();
    const colors = await Promise.all(blocks.map((b) => this.swatch(60 + ((b.root + shift) % 12 + 12) % 12)));
    await expect
      .poll(
        async () => {
          const { runs, width } = await this.chordRuns();
          if (runs.length !== blocks.length) return `${runs.length} blocks [${runs.map((r) => `${r.x0}-${r.x1}`)}], want ${blocks.length}`;
          return (
            blocks
              .map((b, i) => {
                const run = runs[i]!;
                const want = [Math.round((b.t0 / d) * width), Math.round((b.t1 / d) * width)];
                const off = Math.max(Math.abs(run.x0 - want[0]!), Math.abs(run.x1 - want[1]!));
                const dc = Math.max(...run.rgb.map((v, k) => Math.abs(v - colors[i]![k]!)));
                if (off > tol) return `block ${i} at ${run.x0}-${run.x1}, want ${want}`;
                if (dc > 8) return `block ${i} color [${run.rgb}], want [${colors[i]}]`;
                if (b.t1 - b.t0 >= 1 && run.ink < 10) return `block ${i} has no label (${run.ink} px)`;
                return '';
              })
              .find(Boolean) ?? ''
          );
        },
        { message: 'chord blocks', timeout },
      )
      .toBe('');
  }

  /**
   * The spectrum panel canvas after two frames: per device column, the summed brightness (R+G+B) of the plot above the
   * label strip (Spectrum view), and per row, the brightness of column `x` (Spectrogram view; default: a quarter in, 0.5 s before the position).
   */
  spectrumPixels = (x?: number): Promise<{ width: number; height: number; cols: number[]; rows: number[] }> =>
    this.page.evaluate(async (x) => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const c = document.querySelector<HTMLCanvasElement>('.spectrum canvas')!;
      const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
      const plot = c.height - Math.round(14 * devicePixelRatio);
      const cols = Array.from({ length: c.width }, (_, i) => {
        let sum = 0;
        for (let y = 0; y < plot; y += 1) sum += d[(y * c.width + i) * 4]! + d[(y * c.width + i) * 4 + 1]! + d[(y * c.width + i) * 4 + 2]!;
        return sum;
      });
      const col = x ?? Math.round(c.width / 4);
      const rows = Array.from({ length: c.height }, (_, y) => d[(y * c.width + col) * 4]! + d[(y * c.width + col) * 4 + 1]! + d[(y * c.width + col) * 4 + 2]!);
      return { width: c.width, height: c.height, cols, rows };
    }, x);

  /** Chooses the tempo mode. */
  mode = (mode: 'off' | 'manual' | 'auto'): Promise<unknown> => this.page.locator('[data-tempo-mode]').selectOption(mode);
  /** The bar.beat readout (hidden without a grid). */
  barBeat = async (): Promise<string> => (await this.page.locator('[data-barbeat]').innerText()).trim();

  /**
   * Grid lines in the canvas's bottom row above the note lane (clear of the waveform), as the first device column of each run of
   * columns tinted like a bar (bright) or a beat (fainter); subdivision lines are fainter still and ignored,
   * and the playhead (> 235) and hover cursor (the pointer is moved off the canvas) never match.
   */
  async gridCols(): Promise<{ bars: number[]; beats: number[]; width: number }> {
    const box = (await this.page.locator('.wave canvas').boundingBox())!;
    await this.page.mouse.move(box.x + box.width / 2, box.y + box.height + 40);
    return this.page.evaluate(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const c = document.querySelector('canvas')!;
      const lane = c.closest('.notes') ? Math.round(22 * devicePixelRatio) : 0; // grid lines stop above the note lane
      const row = c.getContext('2d')!.getImageData(0, c.height - 3 - lane, c.width, 1).data;
      const BG = 0x12; // the canvas background's red channel (#12151b); bar lines add ~75, beat lines ~35, subdivisions ~15
      const kind = (x: number) => {
        const delta = row[x * 4]! - BG;
        return row[x * 4]! > 235 ? '' : delta >= 60 ? 'bar' : delta >= 28 ? 'beat' : '';
      };
      const out = { bars: [] as number[], beats: [] as number[], width: c.width };
      for (let x = 0; x < c.width; x += 1) {
        const k = kind(x);
        if (k && k !== kind(x - 1)) out[k === 'bar' ? 'bars' : 'beats'].push(x);
      }
      return out;
    });
  }

  /**
   * Polls until the canvas shows bar lines at `bars` and beat lines at `beats` (seconds; within `tol` device px,
   * ignoring lines near the edges, where the playhead and clipping interfere).
   */
  async expectGrid(bars: number[], beats: number[], { tol = 2, seconds = 0 }: { tol?: number; seconds?: number } = {}): Promise<void> {
    const d = await this.duration();
    await expect
      .poll(
        async () => {
          const found = await this.gridCols();
          const margin = Math.round((0.05 / d) * found.width);
          const slack = Math.max(tol, Math.ceil((seconds / d) * found.width)); // seconds-based slack, for detected (not exact) beats
          const inside = (cols: number[]) => cols.filter((c) => c > margin && c < found.width - margin);
          const want = (times: number[]) => inside(times.map((t) => Math.round((t / d) * found.width)));
          const diff = (kind: string, got: number[], expected: number[]) =>
            got.length === expected.length && got.every((c, i) => Math.abs(c - expected[i]!) <= slack) ? '' : `${kind}: got [${got}] want [${expected}]`;
          return [diff('bars', inside(found.bars), want(bars)), diff('beats', inside(found.beats), want(beats))].filter(Boolean).join('; ');
        },
        { message: 'grid lines (device px columns)', timeout: 8000 },
      )
      .toBe('');
  }

  /** Measured playback speed (media seconds per wall second) over `ms`. */
  async playbackRate(ms = 1500): Promise<number> {
    const p0 = await this.pos();
    const t0 = performance.now();
    await sleep(ms);
    return ((await this.pos()) - p0) / ((performance.now() - t0) / 1000);
  }

  async load(name: FixtureName): Promise<void> {
    await this.page.locator('[data-file-input]').setInputFiles(fixture(name));
    await expect(this.page.locator('.wave canvas'), `${name} to load`).toBeAttached({ timeout: 15000 });
  }

  /** Picks in-memory bytes as a file, without waiting for anything. */
  pick = (name: string, buffer: Buffer): Promise<void> =>
    this.page.locator('[data-file-input]').setInputFiles({ name, mimeType: name.endsWith('.zip') ? 'application/zip' : 'audio/wav', buffer });

  /** Opens in-memory bytes as a file through the picker and waits for the waveform. */
  async loadBytes(name: string, buffer: Buffer): Promise<void> {
    await this.pick(name, buffer);
    await expect(this.page.locator('.wave canvas'), `${name} to load`).toBeAttached({ timeout: 15000 });
  }

  async seek(seconds: number): Promise<void> {
    const { x, y } = await this.timeline();
    await this.page.mouse.click(x(seconds), y);
    await this.until(async () => Math.abs((await this.pos()) - seconds) < 0.1, `seek to ~${seconds} s`);
  }

  /** Mouse drag in `steps` moves. */
  async drag(x1: number, y1: number, x2: number, y2: number, steps = 10): Promise<void> {
    const { mouse } = this.page;
    await mouse.move(x1, y1);
    await mouse.down();
    await mouse.move(x2, y2, { steps });
    await mouse.up();
  }

  /** Ctrl+wheel zoom at (x, y); 60 is the app's per-event clamp (~1.8x). */
  async zoom(x: number, y: number, notches: number, direction: 1 | -1): Promise<void> {
    await this.page.mouse.move(x, y);
    await this.page.keyboard.down('Control');
    for (let i = 0; i < notches; i += 1) await this.page.mouse.wheel(0, direction * 60);
    await this.page.keyboard.up('Control');
  }
}

/** Opens the page, waits for the engine, then loads `file` (null leaves the empty state). */
export async function openApp(page: Page, file: FixtureName | null): Promise<App> {
  await page.addInitScript(installTap);
  const app = new App(page);
  await page.goto(PAGE);
  await expect(page.locator('[data-open]'), 'engine ready').toBeEnabled({ timeout: 15000 });
  if (file) await app.load(file);
  return app;
}

export const test = base.extend<{ file: FixtureName | null; allowErrors: boolean; app: App }>({
  /** Fixture loaded before each test; null leaves the empty state. */
  file: ['sine440.wav', { option: true }],
  /** Skips the no-console-errors check (for tests that provoke decode errors). */
  allowErrors: [false, { option: true }],
  app: async ({ page, file, allowErrors }, use) => {
    const app = await openApp(page, file);
    await use(app);
    if (!allowErrors) expect(app.errors, 'console errors').toEqual([]);
  },
});

/** Skips WebKit, which can't be muted, for specs that make sound. */
export const audible = (browserName: string): void => test.skip(browserName === 'webkit', 'makes sound and WebKit cannot be muted');
