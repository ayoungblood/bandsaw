import type { Engine } from './audio/engine.ts';
import { setText } from './format.ts';
import { barBeatAt, formatBarBeat } from './tempo/grid.ts';
import type { SnapResolution } from './tempo/types.ts';
import { averageBpm, bpmRange, type TempoMode, type TempoStore } from './tempo-state.ts';

/**
 * Binds the tempo row markup in `el` to `store`, and the bar.beat readout `barbeat`. Returns the readout's
 * per-frame update, given the time under the cursor or playhead.
 */
export function mountTempoPanel(el: HTMLElement, store: TempoStore, engine: () => Engine | null, barbeat: HTMLElement): (t: number) => void {
  const q = <T extends HTMLElement = HTMLElement>(selector: string) => el.querySelector<T>(selector)!;
  const mode = q<HTMLSelectElement>('[data-tempo-mode]');
  const num = q<HTMLInputElement>('[data-sig-num]');
  const unit = q<HTMLSelectElement>('[data-sig-unit]');
  const bpm = q<HTMLInputElement>('[data-bpm]');
  const offset = q<HTMLInputElement>('[data-offset]');
  const tap = q<HTMLButtonElement>('[data-tap]');
  const status = q('[data-tempo-status]');
  const low = q('[data-low-confidence]');
  const retry = q<HTMLButtonElement>('[data-retry]');
  const snap = q<HTMLSelectElement>('[data-snap]');
  const click = q<HTMLButtonElement>('[data-click]');
  const level = q<HTMLInputElement>('[data-click-level]');
  const notes = q<HTMLButtonElement>('[data-notes]');
  const chords = q<HTMLButtonElement>('[data-chords]');
  const controls = [...el.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLSelectElement>('button, input, select')];
  const fixes = [...el.querySelectorAll<HTMLButtonElement>('[data-double], [data-half], [data-shift], [data-edit-manual]')];
  const groups = [...el.querySelectorAll<HTMLElement>('[data-show]')];

  bpm.step = '0.01';
  const position = () => engine()?.position ?? 0;

  // Keep Space from re-activating a clicked button. That also keeps focus in a number field, so client.ts commits a
  // pending edit on pointerdown (capture, before the Tap handler), or its later blur would undo the button's change.
  const fields = [num, bpm, offset];
  for (const button of el.querySelectorAll('button')) button.addEventListener('mousedown', (e) => e.preventDefault());
  mode.addEventListener('change', () => store.setMode(mode.value as TempoMode));
  unit.addEventListener('change', () => store.setSig({ unit: Number(unit.value) }));
  snap.addEventListener('change', () => store.setSnap(snap.value as SnapResolution));
  // Number fields commit on change; invalid entries fall back to the stored value.
  const commit = (field: HTMLInputElement, apply: (v: number) => void) =>
    field.addEventListener('change', () => {
      apply(field.valueAsNumber);
      render(true);
    });
  commit(num, (v) => store.setSig({ beatsPerBar: v }));
  commit(bpm, (v) => store.setManual({ bpm: v }));
  commit(offset, (v) => store.setManual({ offset: v }));
  for (const field of fields) {
    field.addEventListener('keydown', (e) => e.key === 'Enter' && field.blur());
    field.addEventListener('blur', () => render(true)); // show store changes made while it was focused
  }
  for (const button of el.querySelectorAll<HTMLButtonElement>('[data-nudge]')) {
    button.addEventListener('click', () => store.setManual({ offset: store.state.manual.offset + Number(button.dataset.nudge) / 1000 }));
  }
  q('[data-set-downbeat]').addEventListener('click', () => store.setManual({ offset: position() }));
  // Time taps on press, not release; keyboard activation (detail 0) only fires click.
  tap.addEventListener('pointerdown', () => store.tap(position(), performance.now()));
  tap.addEventListener('click', (e) => e.detail === 0 && store.tap(position(), performance.now()));
  q('[data-double]').addEventListener('click', () => store.correct('double'));
  q('[data-half]').addEventListener('click', () => store.correct('half'));
  for (const button of el.querySelectorAll<HTMLButtonElement>('[data-shift]')) {
    button.addEventListener('click', () => store.correct(button.dataset.shift === '1' ? 1 : -1));
  }
  q('[data-edit-manual]').addEventListener('click', () => store.editInManual());
  retry.addEventListener('click', () => store.retry());
  click.addEventListener('click', () => store.setClick({ on: !store.state.click.on }));
  level.addEventListener('input', () => store.setClick({ level: level.valueAsNumber }));
  notes.addEventListener('click', () => store.setNotes(!store.state.notes));
  chords.addEventListener('click', () => store.setChords(!store.state.chords));

  // Store changes don't overwrite a field being edited, unless it was just committed.
  const show = (field: HTMLInputElement | HTMLSelectElement, text: string, force: boolean) => {
    if ((force || document.activeElement !== field) && field.value !== text) field.value = text;
  };

  function render(force = false) {
    const s = store.state;
    const grid = s.auto.grid;
    show(mode, s.mode, force);
    for (const group of groups) group.hidden = !group.dataset.show!.split(' ').includes(s.mode);
    show(num, String(s.sig.beatsPerBar), force);
    show(unit, String(s.sig.unit), force);
    [bpm.min, bpm.max] = bpmRange(s.sig).map(String);
    show(bpm, String(Math.round(s.manual.bpm * 100) / 100), force);
    show(offset, s.manual.offset.toFixed(3), force);
    show(snap, s.snap, force);
    show(level, String(s.click.level), force);
    setText(
      status,
      s.auto.status === 'analyzing'
        ? 'Analyzing…'
        : s.auto.status === 'error'
          ? 'Analysis failed'
          : grid
            ? `${averageBpm(grid).toFixed(1)} BPM`
            : s.auto.status === 'done'
              ? 'No beats found'
              : '—',
    );
    low.hidden = !(grid && s.auto.result?.lowConfidence);
    retry.hidden = s.auto.status !== 'error';
    click.classList.toggle('on', s.click.on);
    click.setAttribute('aria-pressed', String(s.click.on));
    notes.classList.toggle('on', s.notes);
    notes.setAttribute('aria-pressed', String(s.notes));
    chords.classList.toggle('on', s.chords);
    chords.setAttribute('aria-pressed', String(s.chords));
    for (const control of controls) control.disabled = !store.loaded;
    for (const button of fixes) button.disabled = !store.loaded || !grid;
    if (!store.grid) barbeat.hidden = true;
  }

  store.subscribe(() => render());
  render();

  return (t) => {
    const grid = store.grid;
    if (barbeat.hidden !== !grid) barbeat.hidden = !grid;
    if (grid) setText(barbeat, formatBarBeat(barBeatAt(grid, t)));
  };
}
