import { beatPosition, beatTime } from '../tempo/grid.ts';
import type { Grid } from '../tempo/types.ts';
import type { Note, PitchTrack } from './types.ts';

// Tuned on Demucs stems of four real songs (CONTINUITY.md): looser than the synthetic-only 35¢ / 0.8 / 0.9.
const TOLERANCE = 40; // cents: a frame agrees with a pitch within this
const STEADY = 0.75; // fraction of a set's computed frames that must agree
const CLARITY = 0.8; // minimum median clarity of a set; also what counts as a pitched frame for an entry
const FLOOR = -40; // dB re the file's sample peak: quieter notes are dropped (mostly bleed in stems)
const LEGATO = 70; // cents: a pitch change across a boundary that starts a note without an onset
const GUARD = 0.045; // seconds: half the 85–93 ms pitch window; frames this close to a pitch change mix both sides
const INSIDE = 0.75; // fraction of a cell's nominal frames that must lie in the track (cells at its ends)
const ONSET_TOLERANCE = 0.025; // seconds, or ⅛ cell when longer

// Scratch, grown as needed and reused across calls: cents per frame (NaN when unvoiced), and sort buffers.
let cents = new Float32Array(0);
let vals = new Float32Array(0);
let clar = new Float32Array(0);

/** Median of buf[0, n), n ≥ 1; reorders buf. */
function median(buf: Float32Array, n: number): number {
  if (n > 32) buf.subarray(0, n).sort();
  else {
    for (let i = 1; i < n; i++) {
      const v = buf[i];
      let j = i - 1;
      for (; j >= 0 && buf[j] > v; j--) buf[j + 1] = buf[j];
      buf[j + 1] = v;
    }
  }
  return n & 1 ? buf[n >> 1] : 0.5 * (buf[n / 2 - 1] + buf[n / 2]);
}

/**
 * Whether computed frames [i0, i1) are steady: median clarity ≥ CLARITY and ≥ STEADY of them voiced within
 * ±TOLERANCE of `ref` (their own median cents when NaN). Returns that pitch in cents from A4 = 440 Hz, or NaN.
 */
function steadyAt(track: PitchTrack, i0: number, i1: number, ref = NaN): number {
  let n = 0;
  let v = 0;
  for (let i = i0; i < i1; i++) {
    if (!track.computed[i]) continue;
    clar[n++] = track.clarity[i];
    const c = cents[i];
    if (c === c) vals[v++] = c;
  }
  if (n === 0 || v < STEADY * n || median(clar, n) < CLARITY) return NaN;
  const m = ref === ref ? ref : median(vals, v);
  let ok = 0;
  for (let j = 0; j < v; j++) if (Math.abs(vals[j] - m) <= TOLERANCE) ok++;
  return ok >= STEADY * n ? m : NaN;
}

/**
 * Notes on the grid's sixteenth-note cells (16 / unit cells per beat, interpolated between beats so drifting grids
 * work), sorted by t0. A cell's frames are those centred in it. A cell is pending until its frames and the onset
 * window at its start are all computed, and usable once it isn't pending and ≥ 75% of its nominal frames lie in the
 * track. So a partial track yields notes only where it is computed, and a run that stops at a pending cell is
 * skipped (the note may go on).
 * A cell is steady when its frames are (see `steadyAt`). Notes are clamped to the track.
 *
 * A note is a run of ≥ 2 cells where:
 * - every cell but the first and last is steady, and steady cells lie within ±35¢ of the run's running mean;
 * - the run's core (its frames ≥ GUARD from its outer boundaries) is steady; its median is the note's pitch M;
 * - each edge cell is steady within ±35¢ of M, or else it inherits M: frames within GUARD of a pitch change mix
 *   both pitches (low notes and fast tempos make whole edge cells unsteady), so the edge passes when its frames
 *   ≥ GUARD inside the note are steady around M and its frames within GUARD of the note boundary are voiced (a
 *   silent guard means the note ended earlier: the frames after a note end read as the note for half a window);
 * - no interior boundary has an onset (a repeated note splits there);
 * - its core's median level is at least FLOOR;
 * - its first boundary has an onset within ±max(25 ms, ⅛ cell), or the previous cell's core part (its frames
 *   ≥ GUARD before the boundary) is a pitch change into M: steady at a pitch ≥ 70¢ from M (legato), or, when not
 *   steady, mostly unpitched (an entry from silence, breath or a consonant; clarity < CLARITY) or with its pitched
 *   frames' median ≥ 70¢ from M (a scoop).
 * Runs are built greedily left to right: from a start cell through consistent steady cells, then trying one more
 * cell as the end edge. Note pitch is the run core's median; `hz` is relative to 440 Hz (A4 only relabels).
 */
export function segmentNotes(track: PitchTrack, grid: Grid): Note[] {
  const { hop, hz, onset, computed } = track;
  const n = hz.length;
  if (cents.length < n) {
    cents = new Float32Array(n);
    vals = new Float32Array(n);
    clar = new Float32Array(n);
  }
  for (let i = 0; i < n; i++) cents[i] = computed[i] && hz[i] > 0 ? 1200 * Math.log2(hz[i] / 440) : NaN;

  const perBeat = 16 / grid.unit;
  const c0 = Math.floor(beatPosition(grid, 0) * perBeat);
  const cells = Math.max(0, Math.ceil(beatPosition(grid, (n - 1) * hop) * perBeat) - c0);
  const nominal = (t: number) => Math.ceil(t / hop - 1e-6); // first frame at or after t, unclamped
  const frameAt = (t: number) => Math.min(n, Math.max(0, nominal(t)));
  const b = new Float64Array(cells + 1); // cell boundary times
  const f = new Int32Array(cells + 1); // first frame of each cell
  for (let j = 0; j <= cells; j++) {
    b[j] = beatTime(grid, (c0 + j) / perBeat);
    f[j] = frameAt(b[j]);
  }
  // Onset at boundary j: 1 when one lies within ±max(25 ms, ⅛ cell), 0 when none, -1 when not all computed yet.
  const on = new Int8Array(cells + 1);
  for (let j = 0; j <= cells; j++) {
    const tol = Math.max(ONSET_TOLERANCE, (j < cells ? b[j + 1] - b[j] : b[j] - b[j - 1]) / 8);
    const last = Math.min(n - 1, Math.floor((b[j] + tol) / hop));
    for (let i = Math.max(0, Math.ceil((b[j] - tol) / hop)); i <= last; i++) {
      if (!computed[i]) {
        on[j] = -1;
        break;
      }
      if (onset[i] >= 1) on[j] = 1;
    }
  }
  const onsetNear = (j: number): boolean => on[j] === 1;
  const usable = new Uint8Array(cells);
  const pending = new Uint8Array(cells);
  const med = new Float32Array(cells); // a steady cell's median cents, else NaN
  for (let j = 0; j < cells; j++) {
    let count = 0;
    for (let i = f[j]; i < f[j + 1]; i++) count += computed[i];
    pending[j] = count < f[j + 1] - f[j] || on[j] < 0 ? 1 : 0;
    usable[j] = !pending[j] && count >= 2 && count >= INSIDE * (nominal(b[j + 1]) - nominal(b[j])) ? 1 : 0;
    med[j] = usable[j] ? steadyAt(track, f[j], f[j + 1]) : NaN;
  }

  // Median level of computed frames [i0, i1).
  const levelOf = (i0: number, i1: number): number => {
    let v = 0;
    for (let i = i0; i < i1; i++) if (computed[i]) vals[v++] = track.level[i];
    return v ? median(vals, v) : -Infinity;
  };
  // Whether computed frames [i0, i1) change pitch into m without being steady (see segmentNotes).
  const entry = (i0: number, i1: number, m: number): boolean => {
    let all = 0;
    let v = 0;
    for (let i = i0; i < i1; i++) {
      if (!computed[i]) continue;
      all++;
      if (cents[i] === cents[i] && track.clarity[i] >= CLARITY) vals[v++] = cents[i];
    }
    return v < 0.5 * all || Math.abs(median(vals, v) - m) >= LEGATO;
  };
  const voiced = (i0: number, i1: number): boolean => {
    let all = 0;
    let v = 0;
    for (let i = i0; i < i1; i++) {
      if (!computed[i]) continue;
      all++;
      if (hz[i] > 0) v++;
    }
    return v >= STEADY * all;
  };
  // Edge cell j agrees with pitch m if it is steady near m, or if its core part [i0, i1) is steady around m and its
  // guard part [g0, g1) is voiced (a pitch change; the silence after a note reads as the note for half a window).
  const edgeOk = (j: number, i0: number, i1: number, g0: number, g1: number, m: number): boolean =>
    Math.abs(med[j] - m) <= TOLERANCE || (steadyAt(track, i0, i1, m) === m && voiced(g0, g1));
  // Pitch of run [s, e) in cents, or NaN when it isn't a note.
  const tryRun = (s: number, e: number): number => {
    if (e - s < 2) return NaN;
    const g0 = frameAt(b[s] + GUARD);
    const g1 = frameAt(b[e] - GUARD);
    const m = steadyAt(track, g0, g1);
    if (m !== m) return NaN;
    for (let j = s + 1; j < e - 1; j++) if (!(Math.abs(med[j] - m) <= TOLERANCE)) return NaN;
    if (!edgeOk(s, g0, f[s + 1], f[s], g0, m) || !edgeOk(e - 1, f[e - 1], g1, g1, f[e], m)) return NaN;
    if (!(levelOf(g0, g1) >= FLOOR)) return NaN;
    if (onsetNear(s)) return m;
    if (s === 0 || !usable[s - 1]) return NaN;
    const p1 = frameAt(b[s] - GUARD);
    const prev = steadyAt(track, f[s - 1], p1);
    return Math.abs(prev - m) >= LEGATO || (prev !== prev && entry(f[s - 1], p1, m)) ? m : NaN;
  };

  const notes: Note[] = [];
  for (let s = 0; s < cells - 1; ) {
    if (!usable[s]) {
      s++;
      continue;
    }
    let e = s + 1;
    let count = med[s] === med[s] ? 1 : 0;
    let sum = count ? med[s] : 0;
    while (e < cells && usable[e] && med[e] === med[e] && !onsetNear(e)) {
      if (count && Math.abs(med[e] - sum / count) > TOLERANCE) break;
      sum += med[e++];
      count++;
    }
    if (e < cells && pending[e]) {
      s = e; // the note may go on into cells not computed yet (any later start would stop there too)
      continue;
    }
    let end = e;
    let m = NaN;
    if (e < cells && usable[e] && !onsetNear(e)) m = tryRun(s, (end = e + 1));
    if (m !== m) m = tryRun(s, (end = e));
    if (m === m) {
      notes.push({
        t0: Math.max(0, b[s]),
        t1: Math.min(b[end], (n - 1) * hop),
        startCell: c0 + s,
        endCell: c0 + end,
        hz: 440 * 2 ** (m / 1200),
      });
      s = end;
    } else s = med[s] === med[s] ? e : s + 1; // a failed run from a steady cell fails from its later cells too
  }
  return notes;
}
