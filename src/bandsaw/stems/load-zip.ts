import { isAudioPath, MAX_TRACKS, planSession } from './session.ts';
import { readZip, type ZipEntry } from './zip.ts';

/** One track of a zip session: shown as `label`, with the model stem it stands for (null for any other name). Stereo or mono, as long as the Mix. */
export interface ZipTrack {
  label: string;
  stem: string | null;
  channels: Float32Array[];
}

export interface ZipSession {
  mix: AudioBuffer;
  /** The Mix file's name, or the zip's when the Mix is the sum of the tracks. */
  mixName: string;
  /** The Mix file itself (null when the Mix is a sum), so a re-separation can offer it for download. */
  mixFile: File | null;
  tracks: ZipTrack[];
  /** Entries that were unsupported or failed to decode. */
  skipped: string[];
}

const leaf = (path: string) => path.slice(path.lastIndexOf('/') + 1);

const bytesOf = async (entry: ZipEntry) => (await entry.read()) as Uint8Array<ArrayBuffer>;

/** The entry's bytes as an ArrayBuffer of exactly its size (decodeAudioData detaches what it is given). */
const exact = (bytes: Uint8Array<ArrayBuffer>): ArrayBuffer =>
  bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer;

/** Zero-pads `data` to `length` samples (returned as is when already that long). */
function pad(data: Float32Array, length: number): Float32Array {
  if (data.length === length) return data;
  const out = new Float32Array(length);
  out.set(data);
  return out;
}

/**
 * Opens a zip of audio files as a session: finds the Mix and the tracks (see `planSession`), decodes the entries one at a time
 * with `decode` (progress `onprogress(done, total)`) and pads everything with silence to the longest. Without a Mix file the
 * Mix is the float sum of all tracks. A zip with one audio file and no Mix returns that file (`{ single }`) to open as usual.
 * Rejects with a user-facing message when there is nothing to open.
 */
export async function loadZip(
  zip: File,
  decode: (data: ArrayBuffer) => Promise<AudioBuffer>,
  onprogress: (done: number, total: number) => void,
): Promise<ZipSession | { single: File }> {
  const entries = (await readZip(zip)).filter((e) => isAudioPath(e.name));
  if (entries.length === 0) throw new Error(`“${zip.name}” has no audio files.`);
  if (entries.length === 1) {
    const [only] = entries;
    return only.supported ? { single: new File([await bytesOf(only)], leaf(only.name)) } : fail(zip, [only.name]);
  }
  const plan = planSession(entries.map((e) => e.name));
  if (plan.tracks.length > MAX_TRACKS) {
    throw new Error(`“${zip.name}” has ${plan.tracks.length} audio tracks, but bandsaw opens at most ${MAX_TRACKS} (besides the Mix).`);
  }

  const skipped: string[] = [];
  let done = 0;
  onprogress(done, entries.length);
  /** The channels (at most 2) of an entry, or null (and noted in `skipped`) when it can't be decoded. */
  const open = async (index: number): Promise<{ channels: Float32Array[]; sampleRate: number; file: File | null } | null> => {
    const entry = entries[index];
    try {
      if (!entry.supported) throw new Error('unsupported');
      const bytes = await bytesOf(entry);
      const file = index === plan.mix ? new File([bytes], leaf(entry.name)) : null;
      const audio = await decode(file ? bytes.slice().buffer : exact(bytes));
      const channels = Array.from({ length: Math.min(audio.numberOfChannels, 2) }, (_, c) => audio.getChannelData(c).slice());
      return { channels, sampleRate: audio.sampleRate, file };
    } catch {
      skipped.push(leaf(entry.name));
      return null;
    } finally {
      onprogress(++done, entries.length);
    }
  };

  const mix = plan.mix === null ? null : await open(plan.mix);
  const decoded: ZipTrack[] = [];
  let sampleRate = mix?.sampleRate ?? 0;
  for (const { index, label, stem } of plan.tracks) {
    const track = await open(index);
    if (track) {
      decoded.push({ label, stem, channels: track.channels });
      sampleRate ||= track.sampleRate;
    }
  }
  if (!mix && decoded.length === 0) fail(zip, skipped);

  const length = Math.max(...[mix?.channels[0] ?? new Float32Array(0), ...decoded.map((t) => t.channels[0])].map((c) => c.length));
  const tracks = decoded.map((t) => ({ ...t, channels: t.channels.map((c) => pad(c, length)) }));
  const stereo = [...(mix ? [mix.channels] : []), ...tracks.map((t) => t.channels)].some((c) => c.length > 1);
  let channels = mix?.channels.map((c) => pad(c, length));
  if (!channels) {
    channels = Array.from({ length: stereo ? 2 : 1 }, () => new Float32Array(length));
    for (const t of tracks) {
      channels.forEach((out, c) => {
        const data = t.channels[Math.min(c, t.channels.length - 1)];
        for (let i = 0; i < length; i++) out[i] += data[i];
      });
    }
  }
  const audio = new AudioBuffer({ length, numberOfChannels: channels.length, sampleRate });
  channels.forEach((c, i) => audio.copyToChannel(c as Float32Array<ArrayBuffer>, i));
  return {
    mix: audio,
    mixName: mix?.file ? mix.file.name : zip.name,
    mixFile: mix?.file ?? null,
    tracks,
    skipped,
  };
}

function fail(zip: File, names: string[]): never {
  throw new Error(`Couldn’t decode any of the audio files in “${zip.name}”${names.length ? `: ${names.join(', ')}` : ''}.`);
}
