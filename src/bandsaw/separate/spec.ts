/**
 * Demucs STFT/iSTFT for the 4-stem `spectrogram` graph (demucs `HTDemucs._spec` / `_ispec`). One segment is
 * 343980 samples; the spectrogram is 4 planes `[re_L, im_L, re_R, im_R]` of BINS × FRAMES, indexed
 * `plane * BINS * FRAMES + bin * FRAMES + frame`. L and R share each complex FFT (as real and imaginary parts).
 */
import { FFT } from '../dsp/fft.ts';
import { SEGMENT } from './chunks.ts';

export const N_FFT = 4096;
export const HOP = 1024;
export const BINS = N_FFT / 2; // the Nyquist bin is dropped
export const FRAMES = Math.ceil(SEGMENT / HOP); // 336
export const PLANE = BINS * FRAMES;

const PAD = (HOP / 2) * 3; // 1536
const CENTER = N_FFT / 2; // torch.stft `center` padding
const PADDED = FRAMES * HOP + 2 * PAD; // 347136: length of the iSTFT output before slicing
const EDGE_FRAMES = 2; // zero frames the model's `_ispec` adds each side (340 in total)
const SCALE = Math.sqrt(N_FFT); // torch `normalized=True`

const fft = new FFT(N_FFT);
const window = Float32Array.from({ length: N_FFT }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N_FFT)); // periodic Hann
const envelope = new Float32Array(PADDED + 2 * CENTER); // sum of squared windows over all frames of the iSTFT
for (let t = 0; t < FRAMES + 2 * EDGE_FRAMES; t++) for (let i = 0; i < N_FFT; i++) envelope[t * HOP + i] += window[i] * window[i];

/** torch 'reflect' padding: mirrors around the edge sample without repeating it. */
function reflect(i: number, n: number): number {
  if (i < 0) return -i;
  return i >= n ? 2 * (n - 1) - i : i;
}

/** STFT of a stereo segment (`wave` = L then R, 2 × SEGMENT) → 4 × BINS × FRAMES. */
export function spectrogram(wave: Float32Array): Float32Array {
  const out = new Float32Array(4 * PLANE);
  const re = new Float32Array(N_FFT);
  const im = new Float32Array(N_FFT);
  for (let f = 0; f < FRAMES; f++) {
    // Frame f + 2 of torch.stft covers index f * HOP … + N_FFT of the signal reflect-padded by PAD.
    for (let i = 0; i < N_FFT; i++) {
      const o = reflect(f * HOP + i - PAD, SEGMENT);
      re[i] = window[i] * wave[o];
      im[i] = window[i] * wave[SEGMENT + o];
    }
    fft.forward(re, im);
    for (let k = 0; k < BINS; k++) {
      const m = (N_FFT - k) & (N_FFT - 1);
      const at = k * FRAMES + f;
      // Split Z = FFT(L + iR) into the two real signals' spectra.
      out[at] = (re[k] + re[m]) / (2 * SCALE);
      out[PLANE + at] = (im[k] - im[m]) / (2 * SCALE);
      out[2 * PLANE + at] = (im[k] + im[m]) / (2 * SCALE);
      out[3 * PLANE + at] = (re[m] - re[k]) / (2 * SCALE);
    }
  }
  return out;
}

const accL = new Float32Array(envelope.length);
const accR = new Float32Array(envelope.length);

/**
 * Adds the iSTFT of one stem's 4 planes (`freq` from `base`) to `out` (L then R, 2 × SEGMENT; typically already
 * holding the time branch). Mirrors `_ispec`: zero Nyquist bin, 2 zero frames each side, normalized torch.istft.
 */
export function addInverse(freq: Float32Array, base: number, out: Float32Array): void {
  const re = new Float32Array(N_FFT);
  const im = new Float32Array(N_FFT);
  accL.fill(0);
  accR.fill(0);
  const gain = SCALE;
  for (let f = 0; f < FRAMES; f++) {
    re.fill(0);
    im.fill(0);
    for (let k = 0; k < BINS; k++) {
      const at = base + k * FRAMES + f;
      const lr = freq[at];
      const li = k === 0 ? 0 : freq[at + PLANE];
      const rr = freq[at + 2 * PLANE];
      const ri = k === 0 ? 0 : freq[at + 3 * PLANE];
      // Z = X_L + i X_R, with the Hermitian mirror of each spectrum.
      re[k] = lr - ri;
      im[k] = li + rr;
      if (k > 0) {
        re[N_FFT - k] = lr + ri;
        im[N_FFT - k] = rr - li;
      }
    }
    fft.inverse(re, im);
    const t = (f + EDGE_FRAMES) * HOP;
    for (let i = 0; i < N_FFT; i++) {
      accL[t + i] += re[i] * window[i] * gain;
      accR[t + i] += im[i] * window[i] * gain;
    }
  }
  for (let i = 0; i < SEGMENT; i++) {
    const p = PAD + CENTER + i;
    out[i] += accL[p] / envelope[p];
    out[SEGMENT + i] += accR[p] / envelope[p];
  }
}
