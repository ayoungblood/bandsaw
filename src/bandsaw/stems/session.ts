/** Planning a multi-track session from a zip's audio file names (pure), and the names of a stem download. */

/** Most tracks a session holds besides the Mix (the playback worklet and its splitter are limited to 32 channels). */
export const MAX_TRACKS = 15;

/** Model stem names in track order; a track labeled with one of them gets that stem's role. */
const STEM_ROLES = ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'];
const AUDIO_EXT = /\.(flac|wav|mp3|m4a|aac|ogg|opus|aif|aiff|caf|webm)$/i;
const SEPARATOR = /[_\- .]/;

const fileOf = (path: string): string => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);

/** Whether a zip entry is an audio file: audio extension, not in `__MACOSX/` and not a dotfile. */
export function isAudioPath(path: string): boolean {
  const parts = path.split(/[/\\]/);
  return !parts.includes('__MACOSX') && !fileOf(path).startsWith('.') && AUDIO_EXT.test(path);
}

/** File name without folders, last extension and characters unsafe in a download name (`/`, `\`, controls → `_`). */
export function baseName(fileName: string): string {
  const file = fileOf(fileName);
  const dot = file.lastIndexOf('.');
  // eslint-disable-next-line no-control-regex
  return (dot > 0 ? file.slice(0, dot) : file).replace(/[/\\\u0000-\u001f\u007f]/g, '_');
}

export const zipName = (base: string): string => `${base}_stems.zip`;
export const stemFileName = (base: string, stem: string): string => `${base}_${stem}.flac`;

export interface SessionTrack {
  index: number; // into the paths given
  label: string;
  stem: string | null; // model stem name when the label names one
}

/** Strips the prefix shared by `bases` (compared case-insensitively), cut after its last separator. */
function labels(bases: readonly string[]): string[] {
  const lower = bases.map((b) => b.toLowerCase());
  let shared = lower[0] ?? '';
  for (const b of lower) while (!b.startsWith(shared)) shared = shared.slice(0, -1);
  let cut = shared.length;
  while (cut > 0 && !SEPARATOR.test(shared[cut - 1]!)) cut--;
  return bases.map((b) => (b.length > cut ? b.slice(cut) : b));
}

/**
 * Finds the Mix and the tracks among audio file `paths`: the Mix is the file whose name plus a separator prefixes every
 * other name, else the one labeled "mix", else none. Track labels are the names minus their shared prefix; labels naming
 * a model stem (first of each only) get its role and a capitalized label. Roles come first, in model order, then the
 * rest in numeric-aware name order.
 */
export function planSession(paths: readonly string[]): { mix: number | null; tracks: SessionTrack[] } {
  const bases = paths.map(baseName);
  const lower = bases.map((b) => b.toLowerCase());
  let mix = lower.findIndex(
    (b, i) => lower.length > 1 && lower.every((o, j) => j === i || (o.startsWith(b) && SEPARATOR.test(o[b.length] ?? ''))),
  );
  if (mix < 0 && bases.length > 1) mix = labels(bases).findIndex((l) => l.toLowerCase() === 'mix');
  const rest = bases.map((_, i) => i).filter((i) => i !== mix);
  const names = labels(rest.map((i) => bases[i]!));
  const seen = new Set<string>();
  const tracks = rest.map((index, k): SessionTrack => {
    const role = names[k]!.toLowerCase();
    if (!STEM_ROLES.includes(role) || seen.has(role)) return { index, label: names[k]!, stem: null };
    seen.add(role);
    return { index, label: role[0]!.toUpperCase() + role.slice(1), stem: role };
  });
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const rank = (t: SessionTrack) => (t.stem ? STEM_ROLES.indexOf(t.stem) : STEM_ROLES.length);
  tracks.sort((a, b) => rank(a) - rank(b) || collator.compare(a.label, b.label));
  return { mix: mix < 0 ? null : mix, tracks };
}
