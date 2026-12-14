import { setText } from './format.ts';
import {
  DEFAULT_MODEL,
  MODELS,
  type Backend,
  type Capability,
  type Estimate,
  type SeparationProgress,
  type SeparationResult,
  type Separator,
  type StemModelId,
} from './separate/types.ts';

const MODEL_KEY = 'bandsaw.separation.model.v1';
const DESKTOP = '(hover: hover) and (pointer: fine)';

export interface SeparateHooks {
  /** Stems for the loaded file; not called after the file was replaced or the run cancelled. */
  onresult: (result: SeparationResult) => void;
  /** A user-facing failure message (not a cancel). */
  onerror: (message: string) => void;
}

export interface SeparatePanel {
  /**
   * A file finished loading (offers separation on desktop-class devices, unless `offer` is false) or was replaced (null);
   * aborts a running separation. "Separate…" is available either way.
   */
  load(buffer: AudioBuffer | null, options?: { offer?: boolean }): void;
}

/** "40 s", "2 min", "1 min 10 s": rounded to 5 s from 30 s up. */
export function formatSpan(seconds: number): string {
  const s = seconds < 30 ? Math.max(1, Math.round(seconds)) : Math.round(seconds / 5) * 5;
  const m = Math.floor(s / 60);
  return m === 0 ? `${s} s` : s % 60 === 0 ? `${m} min` : `${m} min ${s % 60} s`;
}

export const backendName = (backend: Backend, threads: number): string =>
  backend === 'webgpu' ? 'GPU' : backend === 'wasm-mt' ? `CPU (${threads} threads)` : 'CPU (1 thread)';

const megabytes = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;

/** "~1 min 10 s on GPU · 285 MB download (once)"; the download part is left out when the model is cached. */
export function estimateText(estimate: Estimate, capability: Capability): string {
  const { backend, seconds, downloadBytes } = estimate;
  const run = `~${formatSpan(seconds)} on ${backendName(backend, capability.threads)}`;
  return downloadBytes > 0 ? `${run} · ${megabytes(downloadBytes)} download (once)` : run;
}

/** The running phase as text, and a 0–1 fraction (null: unknown). */
export function progressText(p: SeparationProgress, capability: Capability): { text: string; fraction: number | null } {
  switch (p.phase) {
    case 'download': {
      const fraction = p.total > 0 ? Math.min(1, p.loaded / p.total) : null;
      return { text: fraction === null ? 'Downloading model…' : `Downloading model ${Math.floor(fraction * 100)}%`, fraction };
    }
    case 'prepare':
      return { text: `Preparing on ${backendName(p.backend, capability.threads)}…`, fraction: null };
    case 'separate': {
      const fraction = p.total > 0 ? Math.min(1, p.done / p.total) : 0;
      const eta = p.etaSeconds === null ? '' : ` · ~${formatSpan(p.etaSeconds)} left`;
      return { text: `Separating ${Math.floor(fraction * 100)}%${eta}`, fraction };
    }
    case 'finish':
      return { text: 'Finishing…', fraction: null };
  }
}

const isAbort = (err: unknown) => err instanceof DOMException && err.name === 'AbortError';

/**
 * Binds the offer bar under the header (`bar`) and the header's "Separate…" button (`open`): offers stem separation once
 * a file has loaded, shows progress with Cancel while it runs, and reports the result or an error through `hooks`.
 * "Not now" hides the bar until `open` is pressed. Touch-class devices (no fine hover pointer) never see it.
 */
export function mountSeparatePanel(bar: HTMLElement, open: HTMLButtonElement, separator: Promise<Separator>, hooks: SeparateHooks): SeparatePanel {
  const q = <T extends HTMLElement>(selector: string) => bar.querySelector<T>(selector)!;
  const choice = q('[data-sep-choice]');
  const select = q<HTMLSelectElement>('[data-sep-model]');
  const estimateLabel = q('[data-sep-estimate]');
  const start = q<HTMLButtonElement>('[data-sep-start]');
  const dismiss = q<HTMLButtonElement>('[data-sep-dismiss]');
  const phase = q('[data-sep-phase]');
  const progress = q<HTMLProgressElement>('[data-sep-progress]');
  const cancel = q<HTMLButtonElement>('[data-sep-cancel]');
  const desktop = matchMedia(DESKTOP).matches;
  open.hidden = !desktop;

  let buffer: AudioBuffer | null = null;
  let capability: Promise<Capability> | null = null;
  let mode: 'off' | 'offer' | 'running' = 'off';
  let run: AbortController | null = null;
  let estimateId = 0;

  select.replaceChildren(...Object.values(MODELS).map((m) => new Option(`${m.label} (${megabytes(m.bytes)})`, m.id)));
  try {
    const saved = localStorage.getItem(MODEL_KEY);
    select.value = saved && saved in MODELS ? saved : DEFAULT_MODEL;
  } catch {
    select.value = DEFAULT_MODEL;
  }

  const detect = () =>
    (capability ??= separator
      .then((s) => s.detect())
      .catch((): Capability => ({ backends: [], threads: 0, note: 'Stem separation is unavailable on this device.' })));

  function render() {
    const running = mode === 'running';
    bar.hidden = mode === 'off';
    open.disabled = !buffer || running;
    for (const el of [choice, estimateLabel, start, dismiss]) el.hidden = running;
    for (const el of [phase, progress, cancel]) el.hidden = !running;
  }

  async function offer() {
    mode = 'offer';
    const id = ++estimateId;
    start.disabled = true;
    setText(estimateLabel, '…');
    render();
    const cap = await detect();
    const usable = cap.backends.length > 0;
    choice.hidden = !usable;
    start.hidden = !usable;
    let text = cap.note ?? 'Stem separation is not available on this device.';
    if (usable) {
      try {
        const estimate = await (await separator).estimate(select.value as StemModelId, buffer?.duration ?? 0, cap);
        text = estimateText(estimate, cap) + (cap.note ? ` · ${cap.note}` : '');
      } catch {
        text = 'Estimate unavailable';
      }
    }
    if (id !== estimateId) return;
    setText(estimateLabel, text);
    start.disabled = false;
  }

  async function separate() {
    if (!buffer || mode !== 'offer') return;
    const file = buffer;
    const mine = (run = new AbortController());
    mode = 'running';
    setText(phase, 'Preparing…');
    progress.removeAttribute('value');
    render();
    const cap = await detect();
    const show = (p: SeparationProgress) => {
      if (run !== mine) return;
      const { text, fraction } = progressText(p, cap);
      setText(phase, text);
      if (fraction === null) progress.removeAttribute('value');
      else progress.value = fraction;
    };
    try {
      const result = await (await separator).separate(file, select.value as StemModelId, cap, show, mine.signal);
      if (run !== mine) return;
      run = null;
      mode = 'off';
      render();
      hooks.onresult(result);
    } catch (err) {
      if (run !== mine) return; // the file was replaced
      run = null;
      if (!isAbort(err)) hooks.onerror(err instanceof Error ? err.message : String(err));
      void offer();
    }
  }

  start.addEventListener('click', () => void separate());
  cancel.addEventListener('click', () => run?.abort());
  dismiss.addEventListener('click', () => {
    mode = 'off';
    render();
  });
  open.addEventListener('click', () => void offer());
  select.addEventListener('change', () => {
    try {
      localStorage.setItem(MODEL_KEY, select.value);
    } catch {
      /* private mode: the choice just isn't remembered */
    }
    void offer();
  });

  render();
  return {
    load(next, { offer: offered = true } = {}) {
      run?.abort();
      run = null;
      estimateId++;
      buffer = next;
      if (next && desktop && offered) void offer();
      else {
        mode = 'off';
        render();
      }
    },
  };
}
