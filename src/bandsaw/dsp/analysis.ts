import { extractWindow } from './buffer.ts';
import { nextPow2 } from './fft.ts';
import { PitchDetector } from './mpm.ts';
import { hzToNote, type NoteInfo } from './notes.ts';
import { PeakFinder, type SpectralPeak } from './spectrum.ts';

export const CLARITY_THRESHOLD = 0.8;

export interface PeakReading extends SpectralPeak {
  note: NoteInfo;
}

export interface Reading {
  /** MPM fundamental, 0 when none. */
  hz: number;
  clarity: number;
  /** Null when no pitch or clarity is below CLARITY_THRESHOLD. */
  note: NoteInfo | null;
  peaks: PeakReading[];
  /** Position analyzed, seconds. */
  time: number;
  /** Magnitude spectrum of the peak FFT (bins 0…N/2, `binHz` apart), dB re a full-scale sine. Shared and overwritten by the next `analyze()`; read-only. */
  spectrum: Float32Array;
  binHz: number;
}

/**
 * Pitch + strongest-peaks analysis on the original mono audio at a point in time.
 * Pitch window: next power of two >= 80 ms. Peak FFT: next power of two >= 180 ms.
 */
export class Analyzer {
  private readonly mono: Float32Array;
  private readonly sampleRate: number;
  private readonly pitchWindow: Float32Array;
  private readonly peakWindow: Float32Array;
  private readonly detector: PitchDetector;
  private readonly finder: PeakFinder;

  constructor(mono: Float32Array, sampleRate: number) {
    this.mono = mono;
    this.sampleRate = sampleRate;
    this.pitchWindow = new Float32Array(nextPow2(Math.ceil(0.08 * sampleRate)));
    this.peakWindow = new Float32Array(nextPow2(Math.ceil(0.18 * sampleRate)));
    this.detector = new PitchDetector(this.pitchWindow.length, sampleRate);
    this.finder = new PeakFinder(this.peakWindow.length, sampleRate);
  }

  analyze(seconds: number, a4 = 440): Reading {
    const center = seconds * this.sampleRate;
    extractWindow(this.mono, center, this.pitchWindow);
    extractWindow(this.mono, center, this.peakWindow);
    const { hz, clarity } = this.detector.detect(this.pitchWindow);
    const note = hz > 0 && clarity >= CLARITY_THRESHOLD ? hzToNote(hz, a4) : null;
    const peaks = this.finder
      .find(this.peakWindow)
      .map((p) => ({ ...p, note: hzToNote(p.hz, a4) }));
    return { hz, clarity, note, peaks, time: seconds, spectrum: this.finder.spectrum, binHz: this.finder.binHz };
  }
}
