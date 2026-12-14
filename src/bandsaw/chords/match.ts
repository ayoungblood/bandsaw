import { beatPosition, beatTime } from '../tempo/grid.ts';
import type { Grid } from '../tempo/types.ts';
import { INTERVALS, QUALITIES } from './types.ts';
import type { Chord, ChordFrames, ChordQuality } from './types.ts';

const PARTIAL_WEIGHT = 0.45; // template: partial h of a chord tone counts PARTIAL_WEIGHT^(h−1), landing on its overtone pitch classes
const PARTIALS = 6;
const LEVEL_POWER = 0.5; // frames count by level^LEVEL_POWER inside a beat
const SILENCE = 0.02; // a beat below this fraction of the loud-beat level (90th percentile) is no chord
const NO_CHORD = 0.65; // similarity a chord must beat to be shown (cosine of beat chroma and template)
const BASS_WEIGHT = 0.3; // reward for the bass note sitting on the chord's root or chosen bass tone
const SLASH_COST = 0.15; // an inversion must beat root position by this much
const CHANGE_COST = 0.5; // Viterbi penalty for changing chord, off the bar line it is ×OFF_BAR
const OFF_BAR = 1.5;
/** Prior against rarer qualities, so triads win near-ties (a 7th chord's template contains its triad). */
const QUALITY_COST: Record<ChordQuality, number> = { maj: 0, min: 0, dim: 0.08, aug: 0.1, sus2: 0.06, sus4: 0.06, '7': 0.08, maj7: 0.08, m7: 0.08 };

interface State {
  root: number;
  quality: ChordQuality;
  bass: number; // pitch class
}

/** Unit-length chord templates (root 0) with the overtones of each chord tone, one row per quality. */
const TEMPLATES: Float64Array[] = QUALITIES.map((q) => {
  const t = new Float64Array(12);
  for (const tone of INTERVALS[q]) {
    for (let h = 1; h <= PARTIALS; h++) t[(tone + Math.round(12 * Math.log2(h))) % 12] += PARTIAL_WEIGHT ** (h - 1);
  }
  const norm = Math.hypot(...t);
  return t.map((v) => v / norm);
});

/** All (root, quality, bass) states: the bass is a chord tone, the root first. State `STATES.length` is no chord. */
const STATES: State[] = [];
for (let root = 0; root < 12; root++) {
  QUALITIES.forEach((quality) => {
    for (const tone of INTERVALS[quality]) STATES.push({ root, quality, bass: (root + tone) % 12 });
  });
}

/** Cosine similarity of `x` (any scale) and the template of (root, quality). */
function similarity(x: Float64Array, root: number, q: number): number {
  let dot = 0;
  let norm = 0;
  for (let k = 0; k < 12; k++) {
    dot += x[(root + k) % 12] * TEMPLATES[q][k];
    norm += x[k] * x[k];
  }
  return norm > 0 ? dot / Math.sqrt(norm) : 0;
}

/** Frame-overlap-weighted treble and bass chroma of the beat [a, b] seconds, and its median frame level. */
function beatFeatures(frames: ChordFrames, a: number, b: number): { treble: Float64Array; bass: Float64Array; level: number } {
  const { hop, treble, bass, level } = frames;
  const t = new Float64Array(12);
  const l = new Float64Array(12);
  const levels: number[] = [];
  const last = Math.floor(treble.length / 12) - 1;
  for (let f = Math.max(0, Math.floor(a / hop)); f <= Math.min(last, Math.ceil(b / hop)); f++) {
    const overlap = Math.min(b, (f + 0.5) * hop) - Math.max(a, (f - 0.5) * hop);
    if (overlap <= 0) continue;
    const w = overlap * level[f] ** LEVEL_POWER;
    for (let k = 0; k < 12; k++) {
      t[k] += w * treble[f * 12 + k];
      l[k] += w * bass[f * 12 + k];
    }
    levels.push(level[f]);
  }
  levels.sort((x, y) => x - y); // the median ignores the frames that bleed across a beat edge (the analysis window is 372 ms)
  return { treble: t, bass: l, level: levels.length ? levels[levels.length >> 1] : 0 };
}

/**
 * One chord per beat of `grid`, merged into blocks of unchanged chords. Each beat's chroma (frames weighted by overlap and
 * level) is matched against 12 roots × 9 qualities, with the bass chroma choosing the root-position or inversion state;
 * Viterbi smoothing (changes cost more off the bar line) then picks the path, and beats nothing matches well, or that are
 * silent, are no chord.
 */
export function chordsFromFrames(frames: ChordFrames, grid: Grid): Chord[] {
  const first = Math.floor(beatPosition(grid, 0));
  const last = Math.ceil(beatPosition(grid, frames.duration));
  const beats = Math.max(0, last - first);
  if (beats === 0) return [];
  const none = STATES.length;
  const features = Array.from({ length: beats }, (_, i) => beatFeatures(frames, beatTime(grid, first + i), beatTime(grid, first + i + 1)));
  const sorted = features.map((f) => f.level).sort((x, y) => x - y);
  const loud = sorted[Math.floor(0.9 * (beats - 1))];

  // Emission: similarity-based score per state and beat.
  const score = new Float64Array(beats * (none + 1));
  const sims = new Float64Array(beats * 12 * QUALITIES.length);
  features.forEach((f, i) => {
    const row = i * (none + 1);
    const silent = f.level <= SILENCE * loud || f.level < 1e-6;
    let bassSum = 0;
    for (let k = 0; k < 12; k++) bassSum += f.bass[k];
    for (let r = 0; r < 12; r++) QUALITIES.forEach((_, q) => (sims[(i * 12 + r) * QUALITIES.length + q] = similarity(f.treble, r, q)));
    STATES.forEach((s, n) => {
      const sim = sims[(i * 12 + s.root) * QUALITIES.length + QUALITIES.indexOf(s.quality)];
      const bass = bassSum > 0 ? BASS_WEIGHT * (f.bass[s.bass] / bassSum) : 0;
      score[row + n] = silent ? -Infinity : sim - QUALITY_COST[s.quality] + bass - (s.bass === s.root ? 0 : SLASH_COST);
    });
    score[row + none] = silent ? 1e3 : NO_CHORD;
  });

  // Viterbi: staying is free, any change costs CHANGE_COST (more off the bar line).
  const states = none + 1;
  const back = new Int32Array(beats * states); // previous state, or −1 when staying
  let prev = score.slice(0, states);
  for (let i = 1; i < beats; i++) {
    let best = 0;
    for (let s = 1; s < states; s++) if (prev[s] > prev[best]) best = s;
    const onBar = (((first + i - grid.downbeat) % grid.beatsPerBar) + grid.beatsPerBar) % grid.beatsPerBar === 0;
    const cost = CHANGE_COST * (onBar ? 1 : OFF_BAR);
    const next = new Float64Array(states);
    for (let s = 0; s < states; s++) {
      const change = prev[best] - cost;
      const stay = prev[s] >= change;
      next[s] = score[i * states + s] + (stay ? prev[s] : change);
      back[i * states + s] = stay ? -1 : best;
    }
    prev = next;
  }
  const path = new Int32Array(beats);
  for (let s = 1; s < states; s++) if (prev[s] > prev[path[beats - 1]]) path[beats - 1] = s;
  for (let i = beats - 1; i > 0; i--) path[i - 1] = back[i * states + path[i]] === -1 ? path[i] : back[i * states + path[i]];

  // Merge runs into blocks; confidence is the mean template similarity.
  const chords: Chord[] = [];
  for (let i = 0; i < beats; ) {
    const s = path[i];
    let j = i;
    let conf = 0;
    while (j < beats && path[j] === s) {
      if (s !== none) conf += sims[(j * 12 + STATES[s].root) * QUALITIES.length + QUALITIES.indexOf(STATES[s].quality)];
      j++;
    }
    const st = s === none ? null : STATES[s];
    chords.push({
      t0: Math.max(0, beatTime(grid, first + i)),
      t1: Math.min(frames.duration, beatTime(grid, first + j)),
      startBeat: first + i,
      endBeat: first + j,
      root: st && st.root,
      quality: st && st.quality,
      bass: st && st.bass !== st.root ? st.bass : null,
      confidence: st ? conf / (j - i) : 0,
    });
    i = j;
  }
  return chords;
}

/** The chord block at time `t` (blocks are contiguous and sorted), or null outside them. */
export function chordAt(chords: readonly Chord[], t: number): Chord | null {
  let lo = 0;
  for (let hi = chords.length; lo < hi; ) {
    const mid = (lo + hi) >> 1;
    if (chords[mid].t1 <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo < chords.length && chords[lo].t0 <= t ? chords[lo] : null;
}
