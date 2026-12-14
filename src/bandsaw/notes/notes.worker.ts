/** Web Worker: computes the pitch track in prioritized chunks and streams it back (see track-notes.ts). */
import { chunkOrder } from './order.ts';
import { createPitchTrack, HOP, PitchTracker } from './pitch-track.ts';
import type { PitchTrack } from './types.ts';

export const CHUNK_FRAMES = 200; // 2 s of audio
const AHEAD_SECONDS = 20; // audio decimated per chunk once the view is done, so the full-rate copy can go early

interface Focus {
  t0: number;
  t1: number;
  playhead: number;
}

export type NotesRequest =
  | ({ type: 'start'; mono: Float32Array; sampleRate: number; duration: number } & Focus)
  | ({ type: 'focus' } & Focus);

export type NotesResponse =
  | { type: 'progress'; from: number; to: number; hz: Float32Array; clarity: Float32Array; onset: Float32Array; level: Float32Array }
  | { type: 'done' };

let tracker: PitchTracker;
let track: PitchTrack;
let chunks = 0;
let doneChunks: Uint8Array;
let focus: Focus;

function post(message: NotesResponse, transfer: Transferable[] = []): void {
  postMessage(message, { transfer });
}

function step(): void {
  const seconds = CHUNK_FRAMES * HOP;
  const [i] = chunkOrder(chunks, seconds, (c) => doneChunks[c] === 1, focus.t0, focus.t1, focus.playhead);
  if (i === undefined) return post({ type: 'done' });
  if (i * seconds > focus.t1 || (i + 1) * seconds < focus.t0) tracker.decimateAhead(AHEAD_SECONDS); // the view is done
  const from = i * CHUNK_FRAMES;
  const to = Math.min(track.hz.length, from + CHUNK_FRAMES);
  tracker.computeFrames(track, from, to);
  doneChunks[i] = 1;
  const hz = track.hz.slice(from, to);
  const clarity = track.clarity.slice(from, to);
  const onset = track.onset.slice(from, to);
  const level = track.level.slice(from, to);
  post({ type: 'progress', from, to, hz, clarity, onset, level }, [hz.buffer, clarity.buffer, onset.buffer, level.buffer]);
  setTimeout(step, 0); // lets queued focus messages through before the next chunk
}

addEventListener('message', (e: MessageEvent<NotesRequest>) => {
  const { type, t0, t1, playhead } = e.data;
  focus = { t0, t1, playhead };
  if (type === 'focus') return;
  // Only the tracker keeps the (transferred) full-rate copy, until it is all decimated.
  tracker = new PitchTracker(e.data.mono, e.data.sampleRate);
  track = createPitchTrack(e.data.duration);
  chunks = Math.ceil(track.hz.length / CHUNK_FRAMES);
  doneChunks = new Uint8Array(chunks);
  setTimeout(step, 0);
});
