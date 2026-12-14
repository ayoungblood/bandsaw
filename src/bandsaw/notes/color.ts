/** Note-bar colors: hue by pitch class, lightness by octave, in OKLCH. */

const C_HUE = 29; // OKLCH hue of sRGB red, so C is a clear red
const CHROMA = 0.13; // reduced per color to stay inside sRGB, so the contrast below is what is shown
const L_MIN = 0.55; // octave 1 and below
const L_MAX = 0.8; // octave 6 and above
const DARK = '#000';
const LIGHT = '#fff';

/** Linear sRGB of an OKLCH color (unclipped). */
export function oklchToLinear(l: number, c: number, hue: number): [number, number, number] {
  const a = c * Math.cos((hue * Math.PI) / 180);
  const b = c * Math.sin((hue * Math.PI) / 180);
  const lc = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const mc = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const sc = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * lc - 3.3077115913 * mc + 0.2309699292 * sc,
    -1.2684380046 * lc + 2.6097574011 * mc - 0.3413193965 * sc,
    -0.0041960863 * lc - 0.7034186147 * mc + 1.707614701 * sc,
  ];
}

/** WCAG relative luminance of linear sRGB. */
export function luminance([r, g, b]: [number, number, number]): number {
  const clip = (v: number) => Math.min(1, Math.max(0, v));
  return 0.2126 * clip(r) + 0.7152 * clip(g) + 0.0722 * clip(b);
}

/** WCAG contrast ratio of two relative luminances. */
export function contrast(y1: number, y2: number): number {
  return (Math.max(y1, y2) + 0.05) / (Math.min(y1, y2) + 0.05);
}

/** OKLCH parameters of a note's fill: hue 30° per pitch class, lightness stepping by octave (C4 = MIDI 60). */
export function noteOklch(midi: number): { l: number; c: number; h: number } {
  const pc = ((Math.round(midi) % 12) + 12) % 12;
  const octave = Math.min(6, Math.max(1, Math.floor(Math.round(midi) / 12) - 1));
  const l = L_MIN + ((L_MAX - L_MIN) * (octave - 1)) / 5;
  const h = (C_HUE + 30 * pc) % 360;
  const inGamut = (c: number) => oklchToLinear(l, c, h).every((v) => v >= -1e-4 && v <= 1 + 1e-4);
  let c = CHROMA;
  if (!inGamut(c)) {
    let lo = 0;
    for (let i = 0; i < 16; i++) {
      const mid = (lo + c) / 2;
      if (inGamut(mid)) lo = mid;
      else c = mid;
    }
    c = Math.floor(lo * 1000) / 1000; // as printed, still in gamut
  }
  return { l, c, h };
}

/** CSS fill and label colors for a MIDI note; `text` is black or white, whichever contrasts more (≥ 4.5:1). */
export function noteColor(midi: number): { fill: string; text: string } {
  const { l, c, h } = noteOklch(midi);
  const y = luminance(oklchToLinear(l, c, h));
  return {
    fill: `oklch(${l.toFixed(3)} ${c.toFixed(3)} ${h.toFixed(1)})`,
    text: contrast(y, 0) >= contrast(y, 1) ? DARK : LIGHT,
  };
}
