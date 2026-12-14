/** The subset of AudioBuffer used here, so tests can pass plain objects. */
export interface ChannelSource {
  numberOfChannels: number;
  length: number;
  getChannelData(channel: number): Float32Array;
}

/** Averages all channels into a new mono buffer. */
export function mixToMono(source: ChannelSource): Float32Array {
  const { numberOfChannels: channels, length } = source;
  const mono = new Float32Array(length);
  for (let c = 0; c < channels; c++) {
    const data = source.getChannelData(c);
    for (let i = 0; i < length; i++) mono[i] += data[i];
  }
  if (channels > 1) for (let i = 0; i < length; i++) mono[i] /= channels;
  return mono;
}

/** Copies out.length samples centered on centerSample into out, zero-padding past either end. */
export function extractWindow(source: Float32Array, centerSample: number, out: Float32Array): void {
  const start = Math.floor(centerSample) - (out.length >> 1);
  const from = Math.max(start, 0);
  const to = Math.min(start + out.length, source.length);
  out.fill(0);
  if (to > from) out.set(source.subarray(from, to), from - start);
}
