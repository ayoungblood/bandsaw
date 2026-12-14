import type { Engine, EngineState } from './audio/engine.ts';
import { chordLabel, chordTones } from './chords/key.ts';
import { chordAt } from './chords/match.ts';
import type { Chord, Key } from './chords/types.ts';
import { watchDpr } from './dpr.ts';
import type { Analyzer, Reading } from './dsp/analysis.ts';
import { hasModifier, isTextEntry, ownsArrows } from './keys.ts';
import { transposeCents } from './dsp/transpose.ts';
import type { Note } from './notes/types.ts';
import { DB_STEP, formatDb, MAX_DB, MIN_DB } from './separate/tracks.ts';
import { gridLines, type GridLine, type SnapLimit } from './tempo/grid.ts';
import type { Grid } from './tempo/types.ts';
import type { PeakPyramid } from './waveform/peaks.ts';
import { CHORD_LANE, drawWaveform, NOTE_LANE, RULER_HEIGHT, type ChordScene, type WaveformColors, type WaveformLane } from './waveform/render.ts';
import { Viewport } from './waveform/viewport.ts';

/** One track's row. Several rows stack under one ruler, each with a header (name, M and S buttons, volume) on the left. */
export interface Lane {
  name: string;
  pyramid: PeakPyramid;
  muted: boolean;
  soloed: boolean;
  /** Volume in dB (`MIN_DB` is −∞). */
  db: number;
  /** Heard, given the mute and solo states; inaudible lanes are drawn dimmed. */
  audible: boolean;
  /** Note bars (sorted by t0) for a strip under this lane's waveform, or null for no strip. The view grows by NOTE_LANE per strip. */
  notes: Note[] | null;
}

export interface WaveformOptions {
  engine: Engine;
  state: () => EngineState;
  /** The rows to draw; the view rebuilds its headers when the array is replaced, and reads the flags and notes of its lanes every frame. */
  lanes: () => readonly Lane[];
  /** The pitch analysis of what is heard; the reading refreshes when it is replaced. */
  analyzer: () => Analyzer;
  /** The M or S button of lane `index` was pressed. */
  ontoggle: (kind: 'mute' | 'solo', index: number) => void;
  /** The volume slider of lane `index` moved to `db`. */
  onvolume: (index: number, db: number) => void;
  /** The A4 to name notes against: the heard reference, which follows transpose (`heardReference`). */
  a4: () => number;
  grid: () => Grid | null;
  /** The chord lane under the ruler (blocks sorted by time, the song's key), or null to hide it. Names follow the transpose in `state()`. */
  chords: () => { chords: Chord[]; key: Key | null } | null;
  /** Snaps a loop point to the grid within `limit` (identity without a grid). */
  snap: (t: number, limit?: SnapLimit) => number;
  onreading: (reading: Reading) => void;
  /** Per frame: the time under the cursor or finger, else the playhead. */
  ontime: (t: number) => void;
  /** Per frame: the visible range and the playhead, in seconds. */
  onview: (t0: number, t1: number, playhead: number) => void;
}

type Marker = 'a' | 'b';
type Point = { x: number; y: number };

const COLORS: WaveformColors = {
  background: '#12151b',
  wave: '#6fa8dc',
  playhead: '#f2f2f2',
  cursor: 'rgb(255 255 255 / 0.35)',
  loop: 'rgb(111 168 220 / 0.18)',
  loopDisabled: 'rgb(150 150 150 / 0.1)',
  marker: '#e5b567',
  grain: 'rgb(229 181 103 / 0.3)',
  bar: 'rgb(170 177 190 / 0.5)',
  beat: 'rgb(138 145 158 / 0.3)',
  sub: 'rgb(138 145 158 / 0.13)',
  lane: '#0b0d11',
  noChord: 'rgb(138 145 158 / 0.18)',
  divider: '#262b35',
};
const CLICK_SLOP = 4; // px of movement that turns a click into a drag
const MARKER_HIT = 6; // px
const TOUCH_SLOP = 10; // px a finger may wander before a tap or long press becomes a drag
const TOUCH_MARKER_HIT = 22; // px each side: a 44 px touch target
const LONG_PRESS_MS = 300;
const FOLLOW_PAUSE_MS = 2000; // after a manual pan/zoom, stop following the playhead
const ARROW_STEP = 1 / 20; // ←/→ move the playhead this fraction of the visible span
const KEY_ZOOM = 2; // +/− zoom factor
const MIN_LOOP = 0.001; // seconds kept between A and B while dragging a marker

/**
 * Mounts the waveform canvas into `host`; returns a function that removes it.
 * Mouse: click seeks, drag selects a loop, drag a marker to move it, hold Shift to scrub.
 * Keyboard: ←/→ move the playhead, +/− zoom around it.
 * Touch: tap seeks, drag pans, pinch zooms, drag a marker to move it, press and hold to scrub.
 * Loop points snap to the grid (Alt bypasses it during a mouse drag); seeks never snap. A snapped marker stays
 * strictly on its side of the other one, and a drag-select never snaps both ends to the same point.
 */
export function mountWaveform(host: HTMLElement, options: WaveformOptions): () => void {
  const { engine, state, lanes, analyzer, ontoggle, onvolume, a4, grid, chords, snap, onreading, ontime, onview } = options;
  const container = element('div', 'wave');
  const stage = element('div', 'stage'); // the canvas's box: the container minus the lane headers
  const canvas = document.createElement('canvas');
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'Waveform. Click to seek, drag to set a loop. Keyboard: left and right arrows move the playhead, plus and minus zoom.');
  stage.append(canvas);
  container.append(stage);
  host.append(container);

  let viewport: Viewport | null = null;
  let width = 1;
  let height = 1;
  let cursorX: number | null = null; // CSS px within the canvas (mouse hover or the touching finger)
  let shiftDown = false;
  let scrubbing = false; // touch long-press scrub
  let grainOn = false;
  let lastGrainT = NaN;
  let lastInteract = -Infinity;
  let lastReadingT = NaN;
  let lastAnalyzer: Analyzer | null = null;
  let lastReadingA4 = NaN;
  let drag: { startX: number; startT: number; marker: Marker | null; moved: boolean } | null = null;
  // Touch: live finger positions, the one-finger gesture (if any) and the pinch (if two fingers are down).
  const touches = new Map<number, Point>();
  let finger: { id: number; startX: number; lastX: number; marker: Marker | null; mode: 'pending' | 'pan' | 'marker' | 'scrub'; timer: number } | null = null;
  let pinch: { dist: number; mid: number } | null = null;
  // Grid lines for the last drawn view, recomputed only when the grid or the view changes.
  let lines: GridLine[] | null = null;
  let linesKey: [Grid | null, number, number, number] = [null, NaN, NaN, NaN];
  // Lane headers exist only with several lanes. `flagsSeen` caches each lane's flags, so the buttons update on change only.
  let rows: Lane[] = [];
  let heads: HTMLElement | null = null;
  let buttons: Array<[mute: HTMLButtonElement, solo: HTMLButtonElement]> = [];
  let sliders: HTMLInputElement[] = [];
  let drawn: WaveformLane[] = [];
  let flagsSeen: string[] = [];
  let stripsSeen = -1; // bit i: lane i has a note strip, as last applied to the layout
  let chordsSeen = false; // the chord lane, as last applied to the layout

  const clampT = (t: number) => Math.min(Math.max(t, 0), state().duration);
  const snapT = (t: number, bypass = false, limit?: SnapLimit) => (bypass ? t : clampT(snap(t, limit)));
  const timeAt = (x: number) => clampT(viewport!.xToTime(x));
  const local = (e: { clientX: number; clientY: number }): Point => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const cursorTime = () => (cursorX === null || !viewport ? null : timeAt(cursorX));
  const interacted = () => (lastInteract = performance.now());

  function markerAt(x: number, hit: number): Marker | null {
    const loop = state().loop;
    if (!loop || !viewport) return null;
    const dA = Math.abs(x - viewport.timeToX(loop.a));
    const dB = Math.abs(x - viewport.timeToX(loop.b));
    if (Math.min(dA, dB) > hit) return null;
    return dA <= dB ? 'a' : 'b';
  }

  function moveMarker(which: Marker, t: number, bypass = false) {
    const loop = state().loop;
    if (!loop) return;
    if (which === 'a') engine.setLoopPoint('a', Math.min(snapT(t, bypass, { before: loop.b }), loop.b - MIN_LOOP));
    else engine.setLoopPoint('b', Math.max(snapT(t, bypass, { after: loop.a }), loop.a + MIN_LOOP));
  }

  // Grain scrubbing runs while Shift is held over the waveform, or during a touch long-press.
  function syncGrain(t: number | null) {
    const want = (shiftDown || scrubbing) && t !== null;
    if (want && !grainOn) {
      grainOn = true;
      lastGrainT = t;
      engine.startGrain(t);
    } else if (want && grainOn) {
      if (t !== lastGrainT) {
        lastGrainT = t;
        engine.moveGrain(t);
      }
    } else if (!want && grainOn) {
      grainOn = false;
      engine.stopGrain();
    }
  }

  // Throws if the pointer is no longer active, which is harmless: events just stop following it outside the canvas.
  function capture(id: number) {
    try {
      canvas.setPointerCapture(id);
    } catch {
      /* ignore */
    }
  }

  // Mouse (and pen)

  function onKeyDown(e: KeyboardEvent) {
    if (isTextEntry(e.target)) return; // typing a capital letter doesn't scrub
    if (e.key === 'Shift') {
      if (e.repeat) return;
      shiftDown = true;
      syncGrain(cursorTime());
      return;
    }
    if (!viewport || hasModifier(e) || ownsArrows(e.target)) return;
    const at = engine.position;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const t = at + (e.key === 'ArrowLeft' ? -1 : 1) * ARROW_STEP * (viewport.end - viewport.start);
      engine.seek(t);
      viewport.ensureVisible(engine.position);
    } else if (e.key === '+' || e.key === '=' || e.key === '-') {
      const x = viewport.timeToX(at);
      viewport.zoomAt(x >= 0 && x <= width ? x : width / 2, e.key === '-' ? 1 / KEY_ZOOM : KEY_ZOOM);
    }
  }

  function onKeyUp(e: KeyboardEvent) {
    if (e.key !== 'Shift') return;
    shiftDown = false;
    syncGrain(null);
  }

  function mouseDown(e: PointerEvent) {
    if (e.button !== 0 || !viewport) return;
    const { x } = local(e);
    capture(e.pointerId);
    drag = { startX: x, startT: timeAt(x), marker: markerAt(x, MARKER_HIT), moved: false };
  }

  function mouseMove(e: PointerEvent) {
    if (!viewport) return;
    const { x } = local(e);
    cursorX = x;
    shiftDown = e.shiftKey;
    if (drag && !(e.buttons & 1)) drag = null; // the button was released where we didn't see it (e.g. a context menu)
    if (drag) {
      if (!drag.moved && Math.abs(x - drag.startX) >= CLICK_SLOP) drag.moved = true;
      if (drag.moved) {
        interacted();
        if (drag.marker) moveMarker(drag.marker, timeAt(x), e.altKey);
        else {
          const start = snapT(drag.startT, e.altKey);
          let t = snapT(timeAt(x), e.altKey);
          // Both ends on one grid point: move the dragged end one step in the drag direction.
          if (t === start && !e.altKey) t = snapT(timeAt(x), false, x > drag.startX ? { after: start } : { before: start });
          engine.setLoop(start, t);
        }
      }
    } else {
      canvas.style.cursor = markerAt(x, MARKER_HIT) ? 'ew-resize' : 'crosshair';
      canvas.title = chordTitle(local(e));
    }
    syncGrain(timeAt(x));
  }

  /** The chord under the pointer in the chord lane as "Am7/G: A C E G" (the canvas's tooltip), else ''. */
  function chordTitle({ x, y }: Point): string {
    const data = chords();
    if (!data || !viewport || y < RULER_HEIGHT || y >= RULER_HEIGHT + CHORD_LANE) return '';
    const chord = chordAt(data.chords, timeAt(x));
    if (!chord || chord.root === null) return '';
    const cents = transposeCents(state().transpose);
    return `${chordLabel(chord, data.key, cents)}: ${chordTones(chord, data.key, cents).join(' ')}`;
  }

  function mouseUp(e: PointerEvent) {
    if (!drag || !viewport) return;
    if (!drag.moved) engine.seek(timeAt(local(e).x));
    drag = null;
  }

  // Touch

  function pinchGeometry() {
    const [p, q] = [...touches.values()];
    return { dist: Math.max(1, Math.hypot(p.x - q.x, p.y - q.y)), mid: (p.x + q.x) / 2 };
  }

  function endFinger() {
    if (!finger) return;
    clearTimeout(finger.timer);
    finger = null;
    cursorX = null;
    scrubbing = false;
    syncGrain(null);
  }

  function touchDown(e: PointerEvent) {
    if (!viewport) return;
    const p = local(e);
    touches.set(e.pointerId, p);
    capture(e.pointerId);
    if (touches.size === 1) {
      cursorX = p.x;
      const timer = window.setTimeout(() => {
        if (finger?.mode !== 'pending') return;
        finger.mode = 'scrub';
        scrubbing = true;
        syncGrain(cursorTime());
      }, LONG_PRESS_MS);
      finger = { id: e.pointerId, startX: p.x, lastX: p.x, marker: markerAt(p.x, TOUCH_MARKER_HIT), mode: 'pending', timer };
    } else {
      endFinger(); // a second finger turns any one-finger gesture into a pinch
      pinch = touches.size === 2 ? pinchGeometry() : null;
    }
  }

  function touchMove(e: PointerEvent) {
    if (!viewport || !touches.has(e.pointerId)) return;
    const { x, y } = local(e);
    touches.set(e.pointerId, { x, y });
    if (pinch) {
      const next = pinchGeometry();
      viewport.zoomAt(next.mid, next.dist / pinch.dist);
      viewport.pan(pinch.mid - next.mid);
      pinch = next;
      interacted();
      return;
    }
    if (finger?.id !== e.pointerId) return; // the finger left over from a pinch does nothing
    cursorX = x;
    if (finger.mode === 'pending' && Math.abs(x - finger.startX) >= TOUCH_SLOP) {
      clearTimeout(finger.timer);
      finger.mode = finger.marker ? 'marker' : 'pan';
    }
    if (finger.mode === 'pan') {
      viewport.pan(finger.lastX - x);
      interacted();
    } else if (finger.mode === 'marker') {
      interacted();
      moveMarker(finger.marker!, timeAt(x));
    } else if (finger.mode === 'scrub') {
      syncGrain(timeAt(x));
    }
    finger.lastX = x;
  }

  function touchEnd(e: PointerEvent, cancelled: boolean) {
    if (!touches.delete(e.pointerId)) return;
    if (touches.size < 2) pinch = null;
    if (finger?.id !== e.pointerId) return;
    if (!cancelled && finger.mode === 'pending' && viewport) engine.seek(timeAt(local(e).x));
    endFinger();
  }

  const isTouch = (e: PointerEvent) => e.pointerType === 'touch';
  canvas.addEventListener('pointerdown', (e) => (isTouch(e) ? touchDown(e) : mouseDown(e)));
  canvas.addEventListener('pointermove', (e) => (isTouch(e) ? touchMove(e) : mouseMove(e)));
  canvas.addEventListener('pointerup', (e) => (isTouch(e) ? touchEnd(e, false) : mouseUp(e)));
  canvas.addEventListener('pointercancel', (e) => (isTouch(e) ? touchEnd(e, true) : (drag = null)));
  canvas.addEventListener('pointerleave', (e) => {
    if (isTouch(e)) return; // handled by pointerup/pointercancel
    cursorX = null;
    canvas.title = '';
    syncGrain(null);
  });
  canvas.addEventListener('contextmenu', (e) => touches.size && e.preventDefault()); // Android long-press

  const lineScale = (e: WheelEvent) => (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);

  function onWheel(e: WheelEvent) {
    if (!viewport) return;
    e.preventDefault();
    interacted();
    const dy = e.deltaY * lineScale(e);
    if (e.ctrlKey) {
      // Pinch gestures arrive as ctrl+wheel with small deltas; clamp so one mouse notch isn't a huge jump.
      viewport.zoomAt(local(e).x, Math.exp(-Math.max(-60, Math.min(60, dy)) * 0.01));
    } else {
      const dx = e.deltaX * lineScale(e);
      viewport.pan(Math.abs(dx) > Math.abs(dy) ? dx : dy);
    }
  }

  // Safari reports trackpad pinch as gesture events rather than ctrl+wheel. iOS Safari also sends them
  // for touch pinches, which the pointer handlers already zoom, so ignore them while fingers are down.
  type GestureEvent = Event & { scale: number; clientX: number; clientY: number };
  let lastScale = 1;
  const onGestureStart = (e: Event) => {
    e.preventDefault();
    lastScale = 1;
  };
  function onGestureChange(e: Event) {
    const g = e as GestureEvent;
    e.preventDefault();
    if (!viewport || touches.size) return;
    interacted();
    viewport.zoomAt(local(g).x, g.scale / lastScale);
    lastScale = g.scale;
  }

  function onBlur() {
    shiftDown = false;
    drag = null;
    touches.clear();
    pinch = null;
    endFinger();
    syncGrain(null);
  }

  function pressable(label: string, text: string, kind: 'mute' | 'solo', index: number): HTMLButtonElement {
    const b = element('button', kind);
    b.type = 'button';
    b.textContent = text;
    b.setAttribute('aria-label', `${kind === 'mute' ? 'Mute' : 'Solo'} ${label}`);
    b.setAttribute('aria-pressed', 'false');
    b.addEventListener('click', () => ontoggle(kind, index));
    return b;
  }

  function slider(label: string, index: number): HTMLInputElement {
    const input = element('input', 'vol');
    input.type = 'range';
    Object.assign(input, { min: String(MIN_DB), max: String(MAX_DB), step: String(DB_STEP), value: '0' });
    input.setAttribute('aria-label', `Volume ${label}`);
    showDb(input);
    input.addEventListener('input', () => {
      showDb(input);
      onvolume(index, input.valueAsNumber);
    });
    input.addEventListener('dblclick', () => {
      input.value = '0';
      input.dispatchEvent(new Event('input'));
    });
    return input;
  }

  function showDb(input: HTMLInputElement) {
    input.title = formatDb(input.valueAsNumber);
    input.setAttribute('aria-valuetext', input.title);
  }

  function setLanes(next: readonly Lane[]) {
    rows = [...next];
    heads?.remove();
    heads = null;
    buttons = [];
    sliders = [];
    flagsSeen = [];
    stripsSeen = -1;
    chordsSeen = false;
    const css = getComputedStyle(container);
    drawn = rows.map((l) => ({ pyramid: l.pyramid, color: css.getPropertyValue(`--stem-${l.name.toLowerCase()}`).trim() || COLORS.wave, dim: false, notes: null }));
    host.classList.toggle('multi', rows.length > 1);
    host.style.setProperty('--n', String(rows.length));
    if (rows.length < 2) return;
    heads = element('div', 'heads');
    rows.forEach((l, i) => {
      const head = element('div', 'head');
      const swatch = element('span', 'swatch');
      swatch.style.background = drawn[i].color;
      const name = element('span', 'name');
      name.textContent = l.name;
      const pair: [HTMLButtonElement, HTMLButtonElement] = [pressable(l.name, 'M', 'mute', i), pressable(l.name, 'S', 'solo', i)];
      buttons.push(pair);
      sliders.push(slider(l.name, i));
      head.append(swatch, name, ...pair, sliders[i]);
      heads!.append(head);
    });
    container.prepend(heads);
  }

  function syncLanes() {
    const next = lanes();
    if (!(next.length === rows.length && next.every((l, i) => l === rows[i]))) setLanes(next);
    let strips = 0;
    rows.forEach((l, i) => {
      drawn[i].dim = !l.audible;
      drawn[i].notes = l.notes;
      if (l.notes) strips |= 1 << i;
      const flags = `${l.muted}${l.soloed}${l.db}`;
      if (!buttons[i] || flagsSeen[i] === flags) return;
      flagsSeen[i] = flags;
      if (sliders[i].valueAsNumber !== l.db) {
        sliders[i].value = String(l.db);
        showDb(sliders[i]);
      }
      [l.muted, l.soloed].forEach((on, k) => {
        buttons[i][k].classList.toggle('on', on);
        buttons[i][k].setAttribute('aria-pressed', String(on));
      });
    });
    const chordLane = chords() !== null;
    if (strips !== stripsSeen || chordLane !== chordsSeen) applyLayout((stripsSeen = strips), (chordsSeen = chordLane));
  }

  // Strips and the chord lane add their height to the view's minimum (--lane, page.css); a strip also to its lane's header,
  // and the chord lane to the headers' top padding (`.chords`), so they stay aligned.
  function applyLayout(strips: number, chordLane: boolean) {
    const count = rows.filter((_, i) => strips & (1 << i)).length;
    host.classList.toggle('notes', count > 0);
    host.classList.toggle('chords', chordLane);
    host.style.setProperty('--lane', `${count * NOTE_LANE + (chordLane ? CHORD_LANE : 0)}px`);
    heads?.childNodes.forEach((head, i) => (head as HTMLElement).classList.toggle('noted', !!(strips & (1 << i))));
  }

  const ctx = canvas.getContext('2d')!;
  let dpr = window.devicePixelRatio || 1;

  function resize() {
    const r = stage.getBoundingClientRect();
    width = Math.max(1, Math.floor(r.width));
    height = Math.max(1, Math.floor(r.height));
    dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const duration = state().duration;
    if (!viewport) {
      viewport = new Viewport(duration, width);
      viewport.fit();
    } else {
      const whole = viewport.start === 0 && viewport.end >= duration - 1e-6;
      viewport.setWidth(width);
      if (whole) viewport.fit();
    }
  }

  function frame(now: number) {
    raf = requestAnimationFrame(frame); // reschedule first so a thrown error doesn't kill the loop
    if (!viewport) return;
    syncLanes();
    const es = state();
    if (es.playing && !drag && !touches.size && now - lastInteract > FOLLOW_PAUSE_MS) viewport.ensureVisible(engine.position);

    const cursorT = cursorTime();
    if (grainOn) syncGrain(cursorT); // the view may have panned under a stationary pointer

    const g = grid();
    const spp = viewport.secondsPerPixel; // changes on resize even when the view's range doesn't
    if (g !== linesKey[0] || viewport.start !== linesKey[1] || viewport.end !== linesKey[2] || spp !== linesKey[3]) {
      linesKey = [g, viewport.start, viewport.end, spp];
      lines = g && gridLines(g, viewport.start, viewport.end, spp);
    }

    onview(viewport.start, viewport.end, engine.position);
    const chordData = chords();
    const chordScene: ChordScene | null = chordData && { ...chordData, cents: transposeCents(es.transpose) };

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawWaveform(
      ctx,
      {
        lanes: drawn,
        viewport,
        sampleRate: es.sampleRate,
        playhead: engine.position,
        cursor: cursorT,
        loop: es.loop,
        grain: es.grainActive ? scrubSpan(es) : null,
        grid: lines,
        chords: chordScene,
        a4: a4(),
      },
      COLORS,
      width,
      height,
    );

    ontime(cursorT ?? engine.position);
    const t = es.grainActive ? es.grainCenter : (cursorT ?? engine.position);
    const heard = analyzer();
    if (!(Math.abs(t - lastReadingT) < 0.001) || a4() !== lastReadingA4 || heard !== lastAnalyzer) {
      lastReadingT = t;
      lastReadingA4 = a4();
      lastAnalyzer = heard;
      onreading(heard.analyze(t, lastReadingA4));
    }
  }

  syncLanes();
  resize();
  let raf = requestAnimationFrame(frame);
  const observer = new ResizeObserver(resize);
  observer.observe(stage);
  const stopDpr = watchDpr(resize);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('gesturestart', onGestureStart);
  canvas.addEventListener('gesturechange', onGestureChange);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);

  return () => {
    cancelAnimationFrame(raf);
    observer.disconnect();
    stopDpr();
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onBlur);
    onBlur();
    container.remove();
    host.classList.remove('multi', 'notes', 'chords');
    host.style.removeProperty('--n');
    host.style.removeProperty('--lane');
  };
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.className = className;
  return el;
}

/** The scrubbed span: the looped cycle, or the grain (in Grain mode or when Cycle mode falls back). */
function scrubSpan({ grainCycle: c, grainCenter, grainMs }: EngineState): { start: number; end: number } {
  return c ? { start: c.start, end: c.start + c.period } : { start: grainCenter - grainMs / 2000, end: grainCenter + grainMs / 2000 };
}
