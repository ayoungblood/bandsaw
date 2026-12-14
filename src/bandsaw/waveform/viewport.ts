/** Deepest zoom, in seconds per CSS pixel (0.125 ms/px: ~5.5 samples/px at 44.1 kHz). */
export const MIN_SECONDS_PER_PIXEL = 0.000125;

/** Where ensureVisible puts a time that went off-screen, as a fraction of the width from the left. */
const PAGE_MARGIN = 0.1;

/**
 * Visible time range of the waveform. Mutable; all setters clamp so the view stays inside
 * [0, duration] and never zooms out past "whole track fits the width".
 */
export class Viewport {
  duration: number;
  width: number;
  /** Time at the left edge, seconds. */
  start = 0;
  secondsPerPixel = 1;

  constructor(duration: number, width: number) {
    this.duration = duration;
    this.width = width;
    this.fit();
  }

  get end(): number {
    return this.start + this.width * this.secondsPerPixel;
  }

  /** Zoomed-out limit: the whole track fits the width. */
  private get maxSecondsPerPixel(): number {
    return Math.max(this.width > 0 ? this.duration / this.width : 0, MIN_SECONDS_PER_PIXEL);
  }

  private clamp(): void {
    this.secondsPerPixel = Math.min(Math.max(this.secondsPerPixel, MIN_SECONDS_PER_PIXEL), this.maxSecondsPerPixel);
    const maxStart = Math.max(0, this.duration - this.width * this.secondsPerPixel);
    this.start = Math.min(Math.max(this.start, 0), maxStart);
  }

  /** Resizes, keeping the left edge and zoom where possible (a fitted view stays fitted). */
  setWidth(width: number): void {
    const fitted = this.secondsPerPixel >= this.maxSecondsPerPixel;
    this.width = width;
    if (fitted) this.fit();
    else this.clamp();
  }

  /** Shows the whole track. */
  fit(): void {
    this.start = 0;
    this.secondsPerPixel = this.maxSecondsPerPixel;
  }

  timeToX(seconds: number): number {
    return (seconds - this.start) / this.secondsPerPixel;
  }

  xToTime(x: number): number {
    return this.start + x * this.secondsPerPixel;
  }

  /** factor > 1 zooms in. Keeps the time under x fixed. */
  zoomAt(x: number, factor: number): void {
    if (!(factor > 0) || !Number.isFinite(factor)) return;
    const t = this.xToTime(x);
    this.secondsPerPixel /= factor;
    this.clamp(); // limit spp first so the anchor is computed with the final zoom
    this.start = t - x * this.secondsPerPixel;
    this.clamp();
  }

  /** Positive dx moves the view later in time. */
  pan(dxPixels: number): void {
    this.start += dxPixels * this.secondsPerPixel;
    this.clamp();
  }

  /** If seconds is off-screen, pages the view so it is visible (used to follow the playhead). */
  ensureVisible(seconds: number): void {
    if (seconds >= this.start && seconds <= this.end) return;
    this.start = seconds - PAGE_MARGIN * this.width * this.secondsPerPixel;
    this.clamp();
  }
}
