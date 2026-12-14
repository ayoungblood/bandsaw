import { watchDpr } from './dpr.ts';
import type { Reading } from './dsp/analysis.ts';
import { cMarks, hzToX, pool, poolPlan, type AxisMark, type PoolPlan } from './spectrum/axis.ts';
import { FLOOR_DB, HEAT, HOP, SPAN, Spectrogram } from './spectrum/spectrogram.ts';

type View = 'spectrum' | 'spectrogram';

const LABELS = 14; // CSS px under the spectrum for the C labels
const DB_LINES = [-20, -40, -60];
const DB_LABELS = DB_LINES.map((db) => `−${-db}`);
const BUDGET_MS = 4; // spectrogram columns computed per frame
const HEAT32 = new Uint32Array(HEAT.buffer); // native-endian RGBA, as ImageData stores it

export interface SpectrumPanel {
  /** The loaded file's mono audio (a new file clears the spectrogram cache). */
  load(mono: Float32Array, sampleRate: number): void;
  /** Redraws for a reading at the cursor or playhead; null draws an empty frame. */
  show(reading: Reading | null): void;
}

/**
 * Binds the spectrum panel markup in `section`: a Spectrum (dB curve) or Spectrogram (±1 s heat map) view on a log
 * axis, toggled for the session. Drawing happens in the next animation frame after `show()`, and repeats while
 * spectrogram columns are still missing.
 */
export function mountSpectrumPanel(section: HTMLElement, a4: () => number): SpectrumPanel {
  const plot = section.querySelector<HTMLElement>('.plot')!;
  const canvas = plot.querySelector('canvas')!;
  const ctx = canvas.getContext('2d')!;
  const buttons = [...section.querySelectorAll<HTMLButtonElement>('[data-spectrum-view]')];
  const css = getComputedStyle(section);
  const color = (name: string) => css.getPropertyValue(name).trim();
  const colors = { bg: color('--bg'), grid: color('--border'), label: color('--muted'), text: color('--text'), accent: color('--accent') };

  let view: View = 'spectrum';
  let reading: Reading | null = null;
  let gram: Spectrogram | null = null;
  let width = 1; // device px
  let height = 1;
  let dpr = 1;
  let font = '';
  let plan: PoolPlan | null = null;
  let values = new Float32Array(1); // dB per device column
  let image: ImageData | null = null;
  let pixels = new Uint32Array(0);
  let columns: (Uint8Array | undefined)[] = [];
  let marks: AxisMark[] = [];
  let marksA4 = NaN;
  let raf = 0;

  const schedule = () => (raf ||= requestAnimationFrame(draw));

  function resize() {
    const r = plot.getBoundingClientRect();
    dpr = window.devicePixelRatio || 1;
    width = Math.max(1, Math.round(r.width * dpr));
    height = Math.max(1, Math.round(r.height * dpr));
    canvas.width = width;
    canvas.height = height;
    font = `${Math.round(10 * dpr)}px system-ui, sans-serif`;
    values = new Float32Array(width);
    plan = null;
    image = null;
    gram?.setRows(height);
    schedule();
  }

  function setView(next: View) {
    view = next;
    for (const b of buttons) {
      const on = b.dataset.spectrumView === view;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    }
    schedule();
  }

  let h = 1; // Spectrum view: plot height above the labels, device px
  const y = (db: number) => Math.min(h, Math.max(0, (db / FLOOR_DB) * h));
  const xOf = (hz: number) => Math.round(hzToX(hz, width)) + 0.5;
  const yOf = (hz: number) => height - hzToX(hz, height); // Spectrogram rows

  function line(x0: number, y0: number, x1: number, y1: number) {
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
  }

  function drawSpectrum() {
    h = height - Math.round(LABELS * dpr);
    ctx.strokeStyle = colors.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const db of DB_LINES) line(0, Math.round(y(db)) + 0.5, width, Math.round(y(db)) + 0.5);
    for (const m of marks) line(xOf(m.hz), 0, xOf(m.hz), h);
    ctx.stroke();
    ctx.fillStyle = colors.label;
    ctx.textBaseline = 'top';
    let edge = 0; // right end of the last label drawn
    for (const m of marks) {
      const left = xOf(m.hz) + 20 * dpr > width; // no room right of the line
      const x = xOf(m.hz) + (left ? -3 : 3) * dpr;
      const w = ctx.measureText(m.label).width;
      const x0 = left ? x - w : x;
      if (x0 < edge + 2 * dpr) continue; // would touch the previous label
      ctx.textAlign = left ? 'right' : 'left';
      ctx.fillText(m.label, x, h + 2 * dpr);
      edge = x0 + w;
    }
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    DB_LINES.forEach((db, i) => ctx.fillText(DB_LABELS[i], width - 3 * dpr, y(db) - dpr));
    if (!reading) return;

    const { spectrum, binHz } = reading;
    if (!plan) plan = poolPlan(width, binHz, spectrum.length);
    pool(plan, spectrum, values);
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (let p = 0; p < width; p++) ctx.lineTo(p + 0.5, y(values[p]));
    ctx.lineTo(width, h);
    ctx.closePath();
    ctx.globalAlpha = 0.35;
    ctx.fillStyle = colors.accent;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.beginPath();
    for (let p = 0; p < width; p++) ctx.lineTo(p + 0.5, y(values[p]));
    ctx.strokeStyle = colors.accent;
    ctx.lineWidth = dpr;
    ctx.stroke();

    ctx.beginPath();
    for (const peak of reading.peaks) line(xOf(peak.hz), 0, xOf(peak.hz), h);
    ctx.globalAlpha = 0.35;
    ctx.strokeStyle = colors.text;
    ctx.stroke();
    ctx.globalAlpha = 1;
    if (reading.note) {
      ctx.beginPath();
      line(xOf(reading.hz), 0, xOf(reading.hz), h);
      ctx.strokeStyle = colors.accent;
      ctx.lineWidth = 1.5 * dpr;
      ctx.stroke();
    }
  }

  /** Returns true while columns in view are still missing. */
  function drawSpectrogram(): boolean {
    let missing = 0;
    if (gram && reading) {
      missing = gram.fill(reading.time, BUDGET_MS);
      if (!image) {
        image = ctx.createImageData(width, height);
        pixels = new Uint32Array(image.data.buffer);
        columns = new Array(width);
      }
      const t0 = reading.time - SPAN;
      for (let x = 0; x < width; x++) columns[x] = gram.column(Math.round((t0 + ((x + 0.5) / width) * 2 * SPAN) / HOP));
      const empty = HEAT32[0];
      for (let y = 0, i = 0; y < height; y++) {
        for (let x = 0; x < width; x++, i++) {
          const c = columns[x];
          pixels[i] = c ? HEAT32[c[y]] : empty;
        }
      }
      ctx.putImageData(image, 0, 0);
    }
    ctx.beginPath();
    for (const m of marks) line(0, Math.round(yOf(m.hz)) + 0.5, width, Math.round(yOf(m.hz)) + 0.5);
    ctx.globalAlpha = 0.25;
    ctx.strokeStyle = colors.text;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.fillStyle = colors.label;
    ctx.textAlign = 'left';
    let ceiling = height; // top of the last label drawn (marks run bottom to top)
    for (const m of marks) {
      const my = yOf(m.hz);
      const top = my < 12 * dpr; // no room above the line
      const edge = top ? my + 11 * dpr : my - dpr; // the label's bottom
      if (edge > ceiling) continue; // would overlap the previous label
      ctx.textBaseline = top ? 'top' : 'bottom';
      ctx.fillText(m.label, 3 * dpr, top ? my + dpr : edge);
      ceiling = edge - 10 * dpr;
    }
    if (!reading) return false;

    const mid = Math.round(width / 2) + 0.5;
    ctx.beginPath();
    line(mid, 0, mid, height);
    for (const peak of reading.peaks) line(mid - 6 * dpr, yOf(peak.hz), mid + 6 * dpr, yOf(peak.hz));
    ctx.strokeStyle = colors.text;
    ctx.lineWidth = dpr;
    ctx.stroke();
    if (reading.note) {
      ctx.beginPath();
      line(mid - 12 * dpr, yOf(reading.hz), mid + 12 * dpr, yOf(reading.hz));
      ctx.strokeStyle = colors.accent;
      ctx.lineWidth = 2 * dpr;
      ctx.stroke();
    }
    return missing > 0;
  }

  function draw() {
    raf = 0;
    if (a4() !== marksA4) {
      marksA4 = a4();
      marks = cMarks(marksA4);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = colors.bg;
    ctx.fillRect(0, 0, width, height);
    ctx.font = font;
    if (view === 'spectrum') drawSpectrum();
    else if (drawSpectrogram()) schedule();
  }

  for (const b of buttons) b.addEventListener('click', () => setView(b.dataset.spectrumView as View));
  new ResizeObserver(resize).observe(plot);
  watchDpr(resize);
  resize();

  return {
    load(mono, sampleRate) {
      gram = new Spectrogram(mono, sampleRate);
      gram.setRows(height);
      plan = null;
    },
    show(next) {
      reading = next;
      schedule();
    },
  };
}
