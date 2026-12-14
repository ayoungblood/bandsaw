import { CLARITY_THRESHOLD, type Reading } from './dsp/analysis.ts';
import { formatCents, formatHz } from './dsp/notes.ts';
import { setText } from './format.ts';

const MIN_DB = -30;

const level = (db: number) => Math.min(1, Math.max(0, 1 + db / -MIN_DB));

/**
 * Binds the pitch readout markup in `section`; returns its update function. A reading's notes are already named as heard
 * (see `heardReference`); `factor` is the transpose ratio applied to its frequencies for display.
 */
export function mountPitchPanel(section: HTMLElement): (reading: Reading | null, factor: number) => void {
  const q = (selector: string) => section.querySelector<HTMLElement>(selector)!;
  const note = q('.note');
  const cents = q('.cents');
  const hz = q('.hz');
  const meter = q('.meter');
  const fill = q('.fill');
  const value = q('.clarity .value');
  const rows = [...section.querySelectorAll<HTMLElement>('.peaks .row')].map((row) => ({
    row,
    hz: row.querySelector('.hzcol')!,
    note: row.querySelector('.notecol')!,
    cents: row.querySelector('.centscol')!,
    bar: row.querySelector<HTMLElement>('.bar span')!,
  }));
  q('.mark').style.left = `${CLARITY_THRESHOLD * 100}%`;

  return (reading, factor) => {
    const n = reading?.note ?? null;
    const clarity = Math.min(1, Math.max(0, reading?.clarity ?? 0));
    setText(note, n?.label ?? '—');
    setText(cents, n ? formatCents(n.cents) : '—');
    note.classList.toggle('dim', !n);
    cents.classList.toggle('dim', !n);
    setText(hz, reading && reading.hz > 0 ? formatHz(reading.hz * factor) : '—');
    setText(value, clarity.toFixed(2));
    meter.title = `Clarity ${clarity.toFixed(2)}`;
    fill.style.width = `${clarity * 100}%`;
    fill.classList.toggle('weak', clarity < CLARITY_THRESHOLD);
    rows.forEach((r, i) => {
      const p = reading?.peaks[i];
      r.row.classList.toggle('empty', !p);
      setText(r.hz, p ? formatHz(p.hz * factor) : '—');
      setText(r.note, p?.note.label ?? '');
      setText(r.cents, p ? formatCents(p.note.cents) : '');
      r.bar.style.width = `${p ? level(p.db) * 100 : 0}%`;
    });
  };
}
