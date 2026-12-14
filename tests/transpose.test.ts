import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { close } from './close.ts';
import { GrainCore } from '../src/bandsaw/audio/grain-core.ts';
import { ScrubCore } from '../src/bandsaw/audio/scrub-core.ts';
import { cycleAnchor } from '../src/bandsaw/dsp/cycle.ts';
import { formatCents, hzToNote, referenceFromCents } from '../src/bandsaw/dsp/notes.ts';
import {
  centsToFactor,
  clampTranspose,
  heardHz,
  heardReference,
  transposeCents,
  tuneTo440,
  type Transpose,
} from '../src/bandsaw/dsp/transpose.ts';
import { cMarks } from '../src/bandsaw/spectrum/axis.ts';

const SR = 44100;
const L = 2205;
const t = (semitones: number, cents = 0): Transpose => ({ semitones, cents });

const sine = (n: number, hz: number) => Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / SR));

function render(core: { process(out: Float32Array): void }, n: number, block = 128): Float32Array {
  const out = new Float32Array(n);
  for (let o = 0; o < n; o += block) core.process(out.subarray(o, Math.min(o + block, n)));
  return out;
}

/** Frequency from the rising zero crossings (linearly interpolated) of x. */
function zeroCrossingHz(x: Float32Array): number {
  const at: number[] = [];
  for (let i = 1; i < x.length; i++) if (x[i - 1] < 0 && x[i] >= 0) at.push(i - 1 + x[i - 1] / (x[i - 1] - x[i]));
  return (SR * (at.length - 1)) / (at.at(-1)! - at[0]);
}

const cents = (hz: number, ref: number) => 1200 * Math.log2(hz / ref);

describe('transpose values', () => {
  it('rounds and clamps each part, and combines them in cents', () => {
    assert.deepEqual(clampTranspose(t(20, -70)), t(12, -50));
    assert.deepEqual(clampTranspose(t(-3.4, 12.6)), t(-3, 13));
    assert.deepEqual(clampTranspose(t(NaN, Infinity)), t(0, 0));
    assert.equal(transposeCents(t(-12, -50)), -1250);
    assert.equal(transposeCents(t(1, 50)), 150);
    close(centsToFactor(1200), 2, 12);
    close(centsToFactor(-100), 2 ** (-1 / 12), 12);
  });

  it('keeps (0, +50) distinct from (+1, −50)', () => {
    assert.notDeepEqual(t(0, 50), t(1, -50));
    assert.equal(transposeCents(t(0, 50)), 50);
    assert.equal(transposeCents(t(1, -50)), 50);
  });
});

describe('labels follow what is heard', () => {
  it('naming against the heard reference equals naming the heard frequency', () => {
    for (const tr of [t(0), t(3), t(-12), t(2, 30), t(-5, -50), t(12, 50)]) {
      for (const hz of [55, 130.81, 183.6, 440, 1234.5]) {
        for (const a4 of [440, 432, 452.4]) {
          const via = hzToNote(hz, heardReference(a4, tr));
          const direct = hzToNote(heardHz(hz, tr), a4);
          assert.equal(via.label, direct.label);
          assert.equal(via.midi, direct.midi);
          close(via.cents, direct.cents, 6);
        }
      }
    }
  });

  it('shifts names by the semitones and cents by the fine amount', () => {
    assert.equal(hzToNote(220, heardReference(440, t(3))).label, 'C4'); // A3 up three semitones
    assert.equal(hzToNote(220, heardReference(440, t(-2))).label, 'G3');
    const fine = hzToNote(220, heardReference(440, t(0, 30)));
    assert.equal(fine.label, 'A3');
    assert.equal(formatCents(fine.cents), '+30¢');
    assert.equal(hzToNote(220, heardReference(440, t(0, 40))).label, 'A3');
    assert.equal(hzToNote(220, heardReference(440, t(0, 50))).label, 'A#3'); // +50¢ rounds up to the next note, −50¢ stays
    assert.equal(formatCents(hzToNote(220, heardReference(440, t(0, 50))).cents), '−50¢');
  });

  it('moves the spectrum axis marks: the C marks sit where the audio sounds C', () => {
    const marks = cMarks(heardReference(440, t(3)));
    assert.deepEqual(marks.map((m) => m.label), ['C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8']); // C1 would sit at 27.5 Hz, below the axis
    const c4 = marks.find((m) => m.label === 'C4')!;
    close(heardHz(c4.hz, t(3)), 261.6256, 3); // heard up 3 semitones from the source's A3 (220) region
    close(c4.hz, 220, 2);
  });

  it('is the identity without a shift', () => {
    assert.equal(heardReference(440, t(0)), 440);
    assert.equal(heardHz(123.4, t(0)), 123.4);
  });
});

describe('tuneTo440', () => {
  it('cancels the A4 offset in fine cents and keeps the semitones', () => {
    const a4 = referenceFromCents(20); // 20¢ sharp
    assert.deepEqual(tuneTo440(t(0), a4), t(0, -20));
    assert.deepEqual(tuneTo440(t(5, 33), a4), t(5, -20));
    assert.deepEqual(tuneTo440(t(-4, 7), referenceFromCents(-35)), t(-4, 35));
  });

  it('hears the recording at 440', () => {
    for (const offset of [-47, -20, 13, 50]) {
      const a4 = referenceFromCents(offset);
      const tr = tuneTo440(t(2), a4);
      // The recording's A4 note, heard at 440 · 2^(2/12) once transposed two semitones; tuned, it is exactly A4 + 2 semitones.
      const heard = heardHz(a4, tr);
      close(cents(heard, 440 * 2 ** (2 / 12)), 0, 0); // within 0.5¢ (the 1¢ rounding of the offset)
    }
  });

  it('carries an offset past 50¢ into the semitones, and stays in range', () => {
    assert.deepEqual(tuneTo440(t(0), referenceFromCents(80)), t(-1, 20));
    assert.deepEqual(tuneTo440(t(0), referenceFromCents(-80)), t(1, -20));
    assert.deepEqual(tuneTo440(t(12), referenceFromCents(-80)), t(12, -20));
  });

  it('is a no-op for 440 Hz', () => {
    assert.deepEqual(tuneTo440(t(3, 10), 440), t(3, 0));
  });
});

describe('scrub at a transposed rate', () => {
  it('GrainCore shifts a sine by T cents', () => {
    // A 442-sample grain hops 221 output samples, i.e. 221 × ratio source samples: the sine's period is chosen so each
    // grain restarts on the same phase (two periods per hop), making the overlap-add seamless.
    for (const shift of [1200, 300, -700, 25]) {
      const ratio = centsToFactor(shift);
      const hz = (SR * 2) / (221 * ratio);
      const src = sine(SR * 2, hz);
      const core = new GrainCore(SR);
      core.setSource(src);
      core.setGrainLength(442);
      core.setPosition(SR);
      core.setPitch(ratio);
      core.setActive(true);
      const out = render(core, SR / 2).subarray(2000);
      assert.ok(Math.abs(cents(zeroCrossingHz(out), hz) - shift) < 2, `${shift}¢: ${zeroCrossingHz(out)} Hz`);
    }
  });

  it('keeps the grain level at unity when transposed', () => {
    const src = Float32Array.from({ length: SR }, () => 0.5);
    const core = new GrainCore(SR);
    core.setSource(src);
    core.setGrainLength(L);
    core.setPosition(SR / 2);
    core.setPitch(2 ** (7 / 12));
    core.setActive(true);
    const out = render(core, 4 * L);
    for (let i = L; i < out.length; i++) close(out[i], 0.5, 6);
  });

  for (const hz of [440, 41.2]) {
    it(`Cycle loops the transposed period: ${hz} Hz heard at +${hz === 440 ? 700 : 1200}¢`, () => {
      const shift = hz === 440 ? 700 : 1200;
      const src = sine(SR * 2, hz);
      const core = new ScrubCore(SR);
      core.setSource(src);
      core.setGrainLength(L);
      core.setPosition(SR);
      core.setPitch(centsToFactor(shift));
      core.setCycle({ start: cycleAnchor(src, SR, SR / hz), period: SR / hz });
      core.setActive(true);
      const out = render(core, SR).subarray(Math.round(0.05 * SR));
      assert.ok(Math.abs(cents(zeroCrossingHz(out), hz) - shift) < 0.05, `${zeroCrossingHz(out)} Hz`);
    });
  }

  it('a pitch change while sounding does not click', () => {
    const src = sine(SR * 2, 220);
    const core = new ScrubCore(SR);
    core.setSource(src);
    core.setGrainLength(L);
    core.setPosition(SR);
    core.setCycle({ start: cycleAnchor(src, SR, SR / 220), period: SR / 220 });
    core.setActive(true);
    const out = new Float32Array(SR / 2);
    for (let o = 0; o < out.length; o += 128) {
      if (o === 128 * 100) core.setPitch(2 ** (-3 / 12));
      core.process(out.subarray(o, o + 128));
    }
    let jump = 0;
    for (let i = 2000; i < out.length; i++) jump = Math.max(jump, Math.abs(out[i] - out[i - 1]));
    assert.ok(jump < 0.09, `largest step ${jump}`); // 0.5 · 2π · 220 / 44100 ≈ 0.016 per sample, even at +0 of the new rate
  });
});
