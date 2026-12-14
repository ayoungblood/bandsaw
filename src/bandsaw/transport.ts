import { MAX_GRAIN_MS, MAX_RATE, MIN_GRAIN_MS, MIN_RATE, RATE_STEP, type Engine, type EngineState, type ScrubMode } from './audio/engine.ts';
import { CENTS_STEP, HZ_STEP, MAX_A4, MIN_A4, alignBounds, centsToReference, hzToReference, referenceCents, stepCents, stepHz } from './a4.ts';
import { MAX_REFERENCE_CENTS } from './dsp/notes.ts';
import { MAX_CENTS, MAX_SEMITONES, NO_TRANSPOSE, tuneTo440 } from './dsp/transpose.ts';
import { formatTime, setText } from './format.ts';

/**
 * Binds the transport bar markup in `el`; returns its update function. The A4 fields work without a file. Transpose edits
 * the engine's shift (semitones and fine cents apply as they change); Tune to 440 shows while A4 isn't 440 Hz.
 * Set A/B pass the playhead through `snap` (see `snapPoint` in client.ts).
 */
export function mountTransport(
  el: HTMLElement,
  engine: () => Engine | null,
  a4: { get(): number; set(hz: number): void },
  snap: (which: 'a' | 'b', t: number) => number,
): (es: EngineState) => void {
  const q = <T extends HTMLElement = HTMLElement>(selector: string) => el.querySelector<T>(selector)!;
  const play = q<HTMLButtonElement>('[data-play]');
  const position = q('[data-position]');
  const duration = q('[data-duration]');
  const rate = q<HTMLInputElement>('[data-rate]');
  const rateReadout = q('[data-rate-readout]');
  const loop = q<HTMLButtonElement>('[data-loop]');
  const loopRange = q('.loop-range');
  const clear = q<HTMLButtonElement>('[data-clear]');
  const setA = q<HTMLButtonElement>('[data-set="a"]');
  const setB = q<HTMLButtonElement>('[data-set="b"]');
  const grain = q<HTMLInputElement>('[data-grain]');
  const grainReadout = q('[data-grain-readout]');
  const modes = [...el.querySelectorAll<HTMLButtonElement>('[data-scrub-mode]')];
  const hz = q<HTMLInputElement>('[data-a4]');
  const cents = q<HTMLInputElement>('[data-a4-cents]');
  const semis = q<HTMLInputElement>('[data-transpose-semitones]');
  const fine = q<HTMLInputElement>('[data-transpose-cents]');
  const tune = q<HTMLButtonElement>('[data-tune]');

  Object.assign(rate, { min: String(MIN_RATE), max: String(MAX_RATE), step: String(RATE_STEP) });
  Object.assign(grain, { min: String(MIN_GRAIN_MS), max: String(MAX_GRAIN_MS), step: '1' });
  Object.assign(hz, { step: String(HZ_STEP) });
  Object.assign(cents, { step: String(CENTS_STEP) });
  Object.assign(semis, { min: String(-MAX_SEMITONES), max: String(MAX_SEMITONES), step: '1' });
  Object.assign(fine, { min: String(-MAX_CENTS), max: String(MAX_CENTS), step: '1' });
  let transpose = NO_TRANSPOSE; // the engine's, as last given to the update function

  // Keep Space from re-activating a clicked button.
  for (const button of el.querySelectorAll('button')) button.addEventListener('mousedown', (e) => e.preventDefault());
  play.addEventListener('click', () => engine()?.togglePlay());
  loop.addEventListener('click', () => engine()?.toggleLoop());
  clear.addEventListener('click', () => engine()?.clearLoop());
  for (const button of [setA, setB]) {
    button.addEventListener('click', () => {
      const e = engine();
      const which = button === setA ? 'a' : 'b';
      e?.setLoopPoint(which, snap(which, e.position));
    });
  }
  // A valid number applies at once (a half-typed "-" doesn't); the fields are rewritten from the engine's clamped value on change.
  const shift = () => {
    const [s, c] = [semis.valueAsNumber, fine.valueAsNumber];
    engine()?.setTranspose({ semitones: Number.isFinite(s) ? s : transpose.semitones, cents: Number.isFinite(c) ? c : transpose.cents });
  };
  for (const input of [semis, fine]) {
    input.addEventListener('input', shift);
    input.addEventListener('change', () => {
      shift();
      showTranspose(engine()?.state.transpose ?? transpose, true);
    });
    input.addEventListener('keydown', (e) => e.key === 'Enter' && input.blur());
  }
  tune.addEventListener('click', () => {
    engine()?.setTranspose(tuneTo440(transpose, a4.get()));
    a4.set(440);
    showA4();
  });
  rate.addEventListener('input', () => engine()?.setRate(rate.valueAsNumber));
  grain.addEventListener('input', () => engine()?.setGrainMs(grain.valueAsNumber));
  for (const button of modes) button.addEventListener('click', () => engine()?.setScrubMode(button.dataset.scrubMode as ScrubMode));

  // The Hz and cents fields edit the same reference (Hz to 0.01, cents to 0.1). Arrows step exactly from the
  // current value; the native spinner can't (it steps from `min`), so each field's min/max are re-aligned to its
  // value whenever it changes, which also keeps off-step values from being :invalid.
  const fields = [
    { input: hz, step: HZ_STEP, min: MIN_A4, max: MAX_A4, decimals: 2, commit: hzToReference, stepped: stepHz },
    { input: cents, step: CENTS_STEP, min: -MAX_REFERENCE_CENTS, max: MAX_REFERENCE_CENTS, decimals: 1, commit: centsToReference, stepped: stepCents },
  ];
  const align = ({ input, step, min, max, decimals }: (typeof fields)[number]) => {
    const v = input.valueAsNumber;
    if (Number.isFinite(v)) Object.assign(input, alignBounds(v, step, min, max, decimals));
  };
  const showA4 = () => {
    hz.value = a4.get().toFixed(2);
    cents.value = referenceCents(a4.get()).toFixed(1);
    fields.forEach(align);
    tune.hidden = a4.get() === 440;
  };
  const showTranspose = (t: typeof transpose, force = false) => {
    for (const [input, value] of [[semis, t.semitones], [fine, t.cents]] as const) {
      if ((force || document.activeElement !== input || input.valueAsNumber !== value) && input.value !== String(value)) input.value = String(value);
    }
  };
  for (const field of fields) {
    const { input } = field;
    input.addEventListener('input', (e) => {
      // Aligned bounds sit just outside the range, so a spinner step (an input event with no `inputType`, or
      // Firefox's `insertReplacementText`) can land beyond it; clamp at once. Typed digits are left alone.
      const v = input.valueAsNumber;
      const { inputType } = e as InputEvent;
      if ((!inputType || inputType === 'insertReplacementText') && (v > field.max || v < field.min)) input.value = Math.min(Math.max(v, field.min), field.max).toFixed(field.decimals);
      align(field);
    });
    input.addEventListener('change', () => {
      const v = input.valueAsNumber;
      a4.set(Number.isFinite(v) ? field.commit(v) : 440);
      showA4();
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') input.blur();
      else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        const v = input.valueAsNumber;
        a4.set(field.stepped(Number.isFinite(v) ? v : input === hz ? a4.get() : referenceCents(a4.get()), e.key === 'ArrowUp' ? 1 : -1));
        showA4();
      }
    });
  }
  showA4();

  // Position changes aren't pushed by the engine, so poll per frame.
  requestAnimationFrame(function tick() {
    setText(position, formatTime(engine()?.position ?? 0));
    requestAnimationFrame(tick);
  });

  return (es) => {
    transpose = es.transpose;
    const off = !es.loaded;
    showTranspose(es.transpose);
    setText(play, es.playing ? 'Pause' : 'Play');
    setText(duration, formatTime(es.duration));
    setText(rateReadout, `${es.rate.toFixed(2)}×`);
    setText(grainReadout, `${Math.round(es.grainMs)} ms`);
    setText(loopRange, es.loop ? `A ${formatTime(es.loop.a)} – B ${formatTime(es.loop.b)}` : 'no region');
    if (rate.valueAsNumber !== es.rate) rate.value = String(es.rate);
    if (grain.valueAsNumber !== es.grainMs) grain.value = String(es.grainMs);
    loop.classList.toggle('on', !!es.loop?.enabled);
    for (const button of modes) {
      const on = button.dataset.scrubMode === es.scrubMode;
      button.classList.toggle('on', on);
      button.setAttribute('aria-pressed', String(on));
    }
    for (const control of [play, rate, grain, setA, setB, semis, fine, tune, ...modes]) control.disabled = off;
    loop.disabled = clear.disabled = off || !es.loop;
  };
}
