/**
 * Order in which to compute the not-yet-computed chunks: those overlapping the view [t0, t1] first (left to right),
 * then alternating outward from the playhead's chunk (right side first). `chunkSeconds` is the chunk length.
 */
export function chunkOrder(
  chunks: number,
  chunkSeconds: number,
  computed: (i: number) => boolean,
  t0: number,
  t1: number,
  playhead: number,
): number[] {
  const clamp = (i: number) => Math.min(chunks - 1, Math.max(0, i));
  const out: number[] = [];
  const seen = new Set<number>();
  const add = (i: number) => {
    if (i < 0 || i >= chunks || seen.has(i)) return;
    seen.add(i);
    if (!computed(i)) out.push(i);
  };
  for (let i = clamp(Math.floor(t0 / chunkSeconds)), last = clamp(Math.floor(t1 / chunkSeconds)); i <= last; i++) add(i);
  const c = clamp(Math.floor(playhead / chunkSeconds));
  add(c);
  for (let d = 1; d < chunks; d++) {
    add(c + d);
    add(c - d);
  }
  return out;
}
