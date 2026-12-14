import { chordLabelVariants, transposeSemitones } from '../chords/key.ts';
import type { Chord, Key } from '../chords/types.ts';
import { formatCents, hzToNote } from '../dsp/notes.ts';
import { noteColor } from '../notes/color.ts';
import type { Note } from '../notes/types.ts';
import type { GridLine } from '../tempo/grid.ts';
import type { PeakPyramid } from './peaks.ts';
import type { Viewport } from './viewport.ts';

export interface WaveformColors {
  background: string;
  wave: string;
  playhead: string;
  cursor: string;
  loop: string; // fill for an enabled loop region
  loopDisabled: string; // fill for a disabled loop region
  marker: string; // A/B marker lines and labels
  grain: string; // fill for the scrubbed span (grain or cycle)
  bar: string; // tempo grid: bar lines and bar numbers
  beat: string; // tempo grid: beat lines
  sub: string; // tempo grid: subdivision lines
  lane: string; // note strip and chord lane background
  noChord: string; // a no-chord block in the chord lane
  divider: string; // line between waveform lanes
}

/** One waveform lane: the stacked lanes share the ruler, grid, loop region, playhead and cursor. */
export interface WaveformLane {
  pyramid: PeakPyramid;
  color: string;
  dim: boolean; // drawn faded (waveform and note strip): not audible
  notes: Note[] | null; // the lane's note strip under its waveform (sorted by t0, non-overlapping); null: no strip
}

/** The chord lane under the ruler: blocks sorted by time, named for `key` as heard after transposing by `cents`. */
export interface ChordScene {
  chords: Chord[];
  key: Key | null;
  cents: number;
}

export interface WaveformScene {
  lanes: WaveformLane[]; // at least one; their waveforms split the height under the ruler (less the chord lane and the note strips) equally
  chords: ChordScene | null;
  viewport: Viewport;
  sampleRate: number;
  playhead: number; // seconds
  cursor: number | null; // seconds, null when the mouse is not over the waveform
  loop: { a: number; b: number; enabled: boolean } | null;
  grain: { start: number; end: number } | null; // seconds, while scrubbing: the grain, or the looped cycle
  grid: GridLine[] | null; // tempo grid lines in the visible range, sorted by time
  a4: number; // reference for the note labels
}

/** Time ruler layout, so bar numbers can avoid the time labels. */
interface Ruler {
  step: number; // seconds between labelled ticks
  labelWidth: number; // px, upper bound
}

export const RULER_HEIGHT = 16;
const DIM_ALPHA = 0.3;
/** Height of a lane's note strip, CSS px (the view adds it to its minimum height per strip, and to the lane's header). */
export const NOTE_LANE = 22;
/** Height of the chord lane under the ruler, CSS px (the view adds it to its minimum height, and to the lane headers' top padding). */
export const CHORD_LANE = 22;
const FONT = '10px system-ui, sans-serif';
const STEPS = [
  0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600,
];

/** Where a lane sits in the canvas: its waveform spans [top, top + wave); its note strip, if any, starts at `strip`. */
export interface LaneBox {
  top: number;
  wave: number;
  strip: number | null;
}

/**
 * Stacks the lanes under the ruler (and under the chord lane, CHORD_LANE tall, when `chords`): every waveform gets the same
 * height, and a lane with a note strip is taller by NOTE_LANE.
 */
export function layoutLanes(height: number, lanes: ReadonlyArray<{ notes: unknown }>, chords = false): LaneBox[] {
  const strips = lanes.filter((l) => l.notes).length;
  const start = RULER_HEIGHT + (chords ? CHORD_LANE : 0);
  const wave = (height - start - strips * NOTE_LANE) / lanes.length;
  let top = start;
  return lanes.map((l) => {
    const box = { top, wave, strip: l.notes ? top + wave : null };
    top += wave + (l.notes ? NOTE_LANE : 0);
    return box;
  });
}

// Reused across frames (this runs every animation frame)
const noteColors = new Map<number, { fill: string; text: string }>(); // per MIDI note
const noteLabels = new WeakMap<Note, { a4: number; fill: string; text: string; full: string; short: string; wFull: number; wShort: number }>();
const chordLabels = new WeakMap<Chord, { key: Key | null; cents: number; fill: string; text: string; labels: string[]; widths: number[] }>();
let minBuf = new Float32Array(0);
let maxBuf = new Float32Array(0);

function ensureBuffers(n: number): void {
  if (minBuf.length >= n) return;
  const size = Math.max(n, minBuf.length * 2);
  minBuf = new Float32Array(size);
  maxBuf = new Float32Array(size);
}

/** Formats seconds as m:ss.fff (h:mm:ss.fff from one hour) with `decimals` fractional digits. */
function formatTime(seconds: number, decimals: number): string {
  const f = 10 ** decimals;
  const total = Math.round(seconds * f) / f;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const sec = (s < 10 ? '0' : '') + s.toFixed(decimals);
  return h > 0 ? `${h}:${m < 10 ? '0' : ''}${m}:${sec}` : `${m}:${sec}`;
}

/** Crisp 1px line position. */
const crisp = (x: number) => Math.round(x) + 0.5;

function drawRuler(ctx: CanvasRenderingContext2D, vp: Viewport, color: string): Ruler {
  ctx.font = FONT;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  const charWidth = ctx.measureText('0').width;
  // smallest step whose labels (estimated width + gap) fit between ticks
  let step = STEPS[STEPS.length - 1];
  let decimals = 0;
  let chars = 0;
  for (const candidate of STEPS) {
    const d = candidate >= 1 ? 0 : candidate >= 0.1 ? 1 : candidate >= 0.01 ? 2 : 3;
    chars = (vp.end >= 3600 ? 7 : 4) + (d ? d + 1 : 0);
    if (candidate / vp.secondsPerPixel >= chars * charWidth + 12) {
      step = candidate;
      decimals = d;
      break;
    }
  }
  ctx.beginPath();
  const last = Math.floor(vp.end / step);
  for (let i = Math.floor(vp.start / step); i <= last; i++) {
    const t = i * step;
    const x = crisp(vp.timeToX(t));
    ctx.moveTo(x, RULER_HEIGHT - 5);
    ctx.lineTo(x, RULER_HEIGHT);
    ctx.fillText(formatTime(t, decimals), x + 3, 2);
  }
  ctx.stroke();
  return { step, labelWidth: (chars + (vp.end >= 600 && vp.end < 3600 ? 1 : 0)) * charWidth }; // mm:ss from 10 minutes
}

/**
 * Grid lines under the waveform: subdivisions faintest, beats faint (both 1 device px), bars brighter and
 * 2 device px on HiDPI, reaching into the ruler.
 */
function drawGrid(ctx: CanvasRenderingContext2D, vp: Viewport, lines: GridLine[], colors: WaveformColors, height: number): void {
  const dpr = ctx.getTransform().a;
  const passes = [
    ['sub', colors.sub, 1, RULER_HEIGHT],
    ['beat', colors.beat, 1, RULER_HEIGHT],
    ['bar', colors.bar, dpr >= 1.5 ? 2 : 1, 0],
  ] as const;
  for (const [kind, color, px, top] of passes) {
    ctx.strokeStyle = color;
    ctx.lineWidth = px / dpr;
    ctx.beginPath();
    for (const line of lines) {
      if (line.kind !== kind) continue;
      const x = (Math.round(vp.timeToX(line.time) * dpr) + px / 2) / dpr; // covers device columns from round(x·dpr)
      ctx.moveTo(x, top);
      ctx.lineTo(x, height);
    }
    ctx.stroke();
  }
}

/**
 * Bar numbers in the ruler, right of the bar line or else left of it, skipping any that would overlap a time
 * label or the previous number.
 */
function drawBarNumbers(ctx: CanvasRenderingContext2D, vp: Viewport, lines: GridLine[], ruler: Ruler, color: string): void {
  const GAP = 4;
  ctx.font = FONT;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillStyle = color;
  // Time labels span [x + 3, x + 3 + labelWidth] from each tick x; ticks are more than a label apart.
  const hitsTime = (x1: number, x2: number) => {
    for (let k = Math.floor(vp.xToTime(x1 - 3 - ruler.labelWidth - GAP) / ruler.step); ; k++) {
      const lx = crisp(vp.timeToX(k * ruler.step)) + 3;
      if (lx > x2 + GAP) return false;
      if (lx + ruler.labelWidth + GAP > x1) return true;
    }
  };
  let free = 0; // x where the previous bar number ends
  for (const line of lines) {
    if (line.kind !== 'bar' || line.bar === undefined) continue;
    const label = line.bar < 0 ? `−${-line.bar}` : String(line.bar);
    const w = ctx.measureText(label).width;
    const x = crisp(vp.timeToX(line.time));
    const at = !hitsTime(x + 3, x + 3 + w) ? x + 3 : !hitsTime(x - 3 - w, x - 3) ? x - 3 - w : NaN;
    if (!(at >= free)) continue;
    ctx.fillText(label, at, 2);
    free = at + w + GAP;
  }
}

function drawLoopFill(ctx: CanvasRenderingContext2D, vp: Viewport, loop: NonNullable<WaveformScene['loop']>, colors: WaveformColors, width: number, height: number): void {
  const x1 = Math.max(0, vp.timeToX(Math.min(loop.a, loop.b)));
  const x2 = Math.min(width, vp.timeToX(Math.max(loop.a, loop.b)));
  if (x2 <= x1) return;
  ctx.fillStyle = loop.enabled ? colors.loop : colors.loopDisabled;
  ctx.fillRect(x1, 0, x2 - x1, height);
}

/** The A and B marker lines (full height, across the note strips) and their labels. */
function drawLoopMarkers(ctx: CanvasRenderingContext2D, vp: Viewport, loop: NonNullable<WaveformScene['loop']>, colors: WaveformColors, width: number, height: number): void {
  const xa = vp.timeToX(Math.min(loop.a, loop.b));
  const xb = vp.timeToX(Math.max(loop.a, loop.b));
  const aVisible = xa >= 0 && xa <= width;
  const bVisible = xb >= 0 && xb <= width;
  ctx.strokeStyle = colors.marker;
  ctx.fillStyle = colors.marker;
  ctx.lineWidth = 1;
  ctx.font = `bold ${FONT}`;
  ctx.textBaseline = 'top';
  ctx.beginPath();
  if (aVisible) {
    ctx.moveTo(crisp(xa), 0);
    ctx.lineTo(crisp(xa), height);
  }
  if (bVisible) {
    ctx.moveTo(crisp(xb), 0);
    ctx.lineTo(crisp(xb), height);
  }
  ctx.stroke();
  if (aVisible) {
    ctx.textAlign = 'left';
    ctx.fillText('A', crisp(xa) + 3, RULER_HEIGHT + 2);
  }
  if (bVisible) {
    ctx.textAlign = 'right';
    ctx.fillText('B', crisp(xb) - 3, RULER_HEIGHT + 2);
  }
}

/** One lane's waveform in [top, top + height). */
function drawWave(ctx: CanvasRenderingContext2D, { pyramid, color }: WaveformLane, scene: WaveformScene, width: number, top: number, height: number): void {
  const vp = scene.viewport;
  const spp = vp.secondsPerPixel * scene.sampleRate;
  const mid = top + height / 2;
  const amp = (height / 2) * 0.95;
  const columns = Math.ceil(width);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.beginPath();
  if (spp >= 1) {
    ensureBuffers(columns);
    pyramid.query(vp.start * scene.sampleRate, spp, columns, minBuf, maxBuf);
    for (let i = 0; i < columns; i++) {
      const x = i + 0.5;
      const y1 = mid - Math.min(1, maxBuf[i]) * amp;
      const y2 = Math.max(mid - Math.max(-1, minBuf[i]) * amp, y1 + 1); // at least 1px tall
      ctx.moveTo(x, y1);
      ctx.lineTo(x, y2);
    }
  } else {
    // below one sample per pixel: query every sample (exact) and connect them at their true positions
    const first = Math.floor(vp.start * scene.sampleRate);
    const count = Math.ceil(columns * spp) + 2;
    ensureBuffers(count);
    pyramid.query(first, 1, count, minBuf, maxBuf);
    for (let i = 0; i < count; i++) {
      const x = vp.timeToX((first + i) / scene.sampleRate);
      const y = mid - Math.max(-1, Math.min(1, maxBuf[i])) * amp;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
  }
  ctx.stroke();
}

/** Note bars in the strip [top, top + NOTE_LANE): only notes overlapping the view, labelled when the label fits. */
function drawNotes(ctx: CanvasRenderingContext2D, vp: Viewport, notes: Note[], a4: number, colors: WaveformColors, width: number, top: number): void {
  ctx.fillStyle = colors.lane;
  ctx.fillRect(0, top, width, NOTE_LANE);
  // Notes don't overlap, so t1 is sorted too: find the first that ends after the view starts.
  let lo = 0;
  for (let hi = notes.length; lo < hi; ) {
    const mid = (lo + hi) >> 1;
    if (notes[mid].t1 <= vp.start) lo = mid + 1;
    else hi = mid;
  }
  const PAD = 4;
  const y = top + 2;
  const h = NOTE_LANE - 4;
  ctx.font = FONT;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  for (let i = lo; i < notes.length && notes[i].t0 < vp.end; i++) {
    const note = notes[i];
    let label = noteLabels.get(note);
    if (label?.a4 !== a4) {
      const { label: name, midi, cents } = hzToNote(note.hz, a4);
      let color = noteColors.get(midi);
      if (!color) noteColors.set(midi, (color = noteColor(midi)));
      const full = `${name} ${formatCents(cents)}`;
      label = { a4, ...color, full, short: name, wFull: ctx.measureText(full).width, wShort: ctx.measureText(name).width };
      noteLabels.set(note, label);
    }
    const x = vp.timeToX(note.t0) + 0.5; // 1 px gap between adjacent bars
    const w = Math.max(1, vp.timeToX(note.t1) - x - 0.5);
    ctx.fillStyle = label.fill;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, Math.min(3, w / 2));
    ctx.fill();
    // The label sits in the visible part of the bar, so a long note scrolled half out of view keeps it.
    const x1 = Math.max(x, 0);
    const room = Math.min(x + w, width) - x1 - 2 * PAD;
    const text = label.wFull <= room ? label.full : label.wShort <= room ? label.short : null;
    if (text === null) continue;
    ctx.fillStyle = label.text;
    ctx.fillText(text, x1 + PAD + room / 2, y + h / 2);
  }
}

/**
 * Chord blocks in the lane [RULER_HEIGHT, RULER_HEIGHT + CHORD_LANE): colored by the heard root (the note-bar hue of its pitch
 * class), labelled with the longest label that fits (see `chordLabelVariants`) or none; no-chord blocks are empty.
 */
function drawChords(ctx: CanvasRenderingContext2D, vp: Viewport, scene: ChordScene, colors: WaveformColors, width: number): void {
  const top = RULER_HEIGHT;
  ctx.fillStyle = colors.lane;
  ctx.fillRect(0, top, width, CHORD_LANE);
  const { chords, key, cents } = scene;
  let lo = 0; // chords are contiguous and sorted: the first that ends after the view starts
  for (let hi = chords.length; lo < hi; ) {
    const mid = (lo + hi) >> 1;
    if (chords[mid].t1 <= vp.start) lo = mid + 1;
    else hi = mid;
  }
  const PAD = 4;
  const y = top + 2;
  const h = CHORD_LANE - 4;
  const shift = transposeSemitones(cents);
  ctx.font = FONT;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  for (let i = lo; i < chords.length && chords[i].t0 < vp.end; i++) {
    const chord = chords[i];
    const x = vp.timeToX(chord.t0) + 0.5; // 1 px gap between adjacent blocks
    const w = Math.max(1, vp.timeToX(chord.t1) - x - 0.5);
    let label = chordLabels.get(chord);
    if (chord.root !== null && (label?.key !== key || label?.cents !== cents)) {
      const midi = 60 + (((chord.root + shift) % 12) + 12) % 12;
      let color = noteColors.get(midi);
      if (!color) noteColors.set(midi, (color = noteColor(midi)));
      const labels = chordLabelVariants(chord, key, cents);
      label = { key, cents, ...color, labels, widths: labels.map((l) => ctx.measureText(l).width) };
      chordLabels.set(chord, label);
    }
    ctx.fillStyle = label && chord.root !== null ? label.fill : colors.noChord;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, Math.min(3, w / 2));
    ctx.fill();
    if (!label || chord.root === null) continue;
    const x1 = Math.max(x, 0);
    const room = Math.min(x + w, width) - x1 - 2 * PAD;
    const fit = label.widths.findIndex((wl) => wl <= room);
    if (fit < 0) continue;
    ctx.fillStyle = label.text;
    ctx.fillText(label.labels[fit], x1 + PAD + room / 2, y + h / 2);
  }
}

/** Draws one frame. The caller sizes the canvas and applies devicePixelRatio scaling to ctx. */
export function drawWaveform(
  ctx: CanvasRenderingContext2D,
  scene: WaveformScene,
  colors: WaveformColors,
  width: number,
  height: number,
): void {
  const vp = scene.viewport;
  const boxes = layoutLanes(height, scene.lanes, !!scene.chords);
  ctx.fillStyle = colors.background;
  ctx.fillRect(0, 0, width, height);

  // Chord lane and note strips first: the grid and the loop fill are clipped out of them (the markers, playhead and cursor cross them).
  let strips = 0;
  if (scene.chords) drawChords(ctx, vp, scene.chords, colors, width);
  scene.lanes.forEach((lane, i) => {
    if (!lane.notes) return;
    strips++;
    ctx.globalAlpha = lane.dim ? DIM_ALPHA : 1;
    drawNotes(ctx, vp, lane.notes, scene.a4, colors, width, boxes[i].strip!);
  });
  ctx.globalAlpha = 1;
  ctx.save();
  if (strips || scene.chords) {
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    if (scene.chords) ctx.rect(0, RULER_HEIGHT, width, CHORD_LANE);
    for (const { strip } of boxes) if (strip !== null) ctx.rect(0, strip, width, NOTE_LANE);
    ctx.clip('evenodd');
  }
  if (scene.grid) drawGrid(ctx, vp, scene.grid, colors, height);
  if (scene.loop) drawLoopFill(ctx, vp, scene.loop, colors, width, height);
  ctx.restore();
  if (scene.loop) drawLoopMarkers(ctx, vp, scene.loop, colors, width, height);
  const ruler = drawRuler(ctx, vp, colors.marker);
  if (scene.grid) drawBarNumbers(ctx, vp, scene.grid, ruler, colors.bar);
  scene.lanes.forEach((lane, i) => {
    const { top, wave } = boxes[i];
    ctx.globalAlpha = 1; // the divider isn't dimmed with the lane above it
    if (i > 0) {
      ctx.fillStyle = colors.divider;
      ctx.fillRect(0, Math.round(top), width, 1);
    }
    ctx.globalAlpha = lane.dim ? DIM_ALPHA : 1;
    drawWave(ctx, lane, scene, width, top, wave);
  });
  ctx.globalAlpha = 1;

  if (scene.grain) {
    const x1 = vp.timeToX(scene.grain.start);
    const x2 = vp.timeToX(scene.grain.end);
    ctx.fillStyle = colors.grain;
    ctx.fillRect(x1, 0, Math.max(1, x2 - x1), height);
  }

  ctx.lineWidth = 1;
  const lines = [
    [scene.cursor, colors.cursor],
    [scene.playhead, colors.playhead],
  ] as const;
  for (const [time, color] of lines) {
    if (time === null) continue;
    const x = vp.timeToX(time);
    if (x < 0 || x > width) continue;
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(crisp(x), 0);
    ctx.lineTo(crisp(x), height);
    ctx.stroke();
  }
}
