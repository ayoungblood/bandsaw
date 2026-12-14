import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { close } from './close.ts';
import { contrast, luminance, noteColor, noteOklch, oklchToLinear } from '../src/bandsaw/notes/color.ts';

const LANE = luminance([0x12, 0x15, 0x1b].map((v) => ((v / 255 + 0.055) / 1.055) ** 2.4) as [number, number, number]);
const parse = (css: string) => css.match(/^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/)!.slice(1).map(Number);

describe('noteColor', () => {
  it('maps pitch class to hue, 30° apart with C at red', () => {
    close(oklchToLinear(0.628, 0.258, noteOklch(60).h)[0], 1, 1); // sRGB red is oklch(0.628 0.258 29.2)
    for (let pc = 0; pc < 12; pc++) {
      for (let octave = 0; octave <= 8; octave++) close(noteOklch(12 * (octave + 1) + pc).h, 29 + 30 * pc, 6);
    }
  });

  it('maps octave to lightness, 0.55 at octave 1 to 0.80 at octave 6, clamped', () => {
    const l = (octave: number) => noteOklch(12 * (octave + 1) + 4).l;
    close(l(0), 0.55, 6);
    close(l(1), 0.55, 6);
    close(l(2), 0.6, 6);
    close(l(4), 0.7, 6);
    close(l(6), 0.8, 6);
    close(l(8), 0.8, 6);
    assert.equal(noteOklch(23).l, noteOklch(12).l); // B0 and C0 share octave 0
  });

  it('prints in-gamut OKLCH at chroma ≤ 0.13', () => {
    for (let midi = 12; midi < 120; midi++) {
      const [l, c, h] = parse(noteColor(midi).fill);
      assert.ok(c <= 0.13 && c >= 0.08, `${midi}: ${c}`);
      assert.ok(oklchToLinear(l, c, h).every((v) => v >= -1e-3 && v <= 1 + 1e-3), `${midi}`);
    }
  });

  it('picks label text with contrast ≥ 4.5 and fills that stand out from the lane (≥ 3)', () => {
    for (let midi = 12; midi < 120; midi++) {
      const { fill, text } = noteColor(midi);
      const y = luminance(oklchToLinear(...(parse(fill) as [number, number, number])));
      assert.ok(contrast(y, text === '#000' ? 0 : 1) >= 4.5, `${midi} ${fill} ${text}`);
      assert.ok(contrast(y, LANE) >= 3, `${midi} ${fill}`);
    }
  });
});
