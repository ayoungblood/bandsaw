/**
 * Sample-rate conversion through the browser's decoder. A source node in an OfflineAudioContext interpolates linearly
 * (aliasing, treble droop), but `decodeAudioData` resamples with a proper filter, so each channel goes through it as a WAV.
 */

/** A mono 32-bit IEEE float WAV (format tag 3) of `samples` at `sampleRate`. */
export function floatWav(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const data = samples.length * 4;
  const wav = new DataView(new ArrayBuffer(44 + data));
  const tag = (at: number, text: string) => [...text].forEach((c, i) => wav.setUint8(at + i, c.charCodeAt(0)));
  tag(0, 'RIFF');
  wav.setUint32(4, 36 + data, true);
  tag(8, 'WAVEfmt ');
  wav.setUint32(16, 16, true);
  wav.setUint16(20, 3, true); // IEEE float
  wav.setUint16(22, 1, true); // channels
  wav.setUint32(24, sampleRate, true);
  wav.setUint32(28, sampleRate * 4, true); // byte rate
  wav.setUint16(32, 4, true); // block align
  wav.setUint16(34, 32, true); // bits per sample
  tag(36, 'data');
  wav.setUint32(40, data, true);
  new Float32Array(wav.buffer, 44, samples.length).set(samples);
  return wav.buffer;
}

/** `channels` (at `from` Hz) resampled to `to` Hz and trimmed or zero-padded to exactly `length` frames. */
export async function resample(channels: Float32Array[], from: number, to: number, length: number): Promise<Float32Array[]> {
  const out: Float32Array[] = [];
  for (const channel of channels) {
    // one channel at a time, so only one WAV and one decoded copy exist at once; decodeAudioData detaches the WAV
    const decoded = from === to ? channel : (await new OfflineAudioContext(1, 1, to).decodeAudioData(floatWav(channel, from))).getChannelData(0);
    const fitted = new Float32Array(length);
    fitted.set(decoded.length > length ? decoded.subarray(0, length) : decoded);
    out.push(fitted);
  }
  return out;
}
