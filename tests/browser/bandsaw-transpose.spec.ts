import type { Page } from '@playwright/test';
import type { App } from './bandsaw-support.ts';
import { audible, expect, fixture, MELODY, sleep, test } from './bandsaw-support.ts';
import { hzToX } from '../../src/bandsaw/spectrum/axis.ts';

// Transpose: the control next to Speed, the heard pitch, and the labels that follow it (readout, peaks, spectrum axis, note
// bars), plus Tune to 440. Tests that listen skip WebKit, which cannot be muted.
test.use({ viewport: { width: 1400, height: 900 } });
test.describe.configure({ timeout: 60_000 });

const gap = test.extend({ file: 'silence_then_tone.wav' }); // 3 s silence, then 440 Hz
const melody = test.extend({ file: 'melody.wav' });
const silent = test.extend({ file: 'silence10.wav' });
const bare = test.extend({ file: null });

const SEMIS = '[data-transpose-semitones]';
const CENTS = '[data-transpose-cents]';
const TUNE = '[data-tune]';

const hover = async (app: App, sec: number) => {
  const { x, y } = await app.timeline();
  await app.page.mouse.move(x(sec), y);
};
const readsLater = (app: App, expected: Record<string, unknown>, message: string) =>
  expect.poll(() => app.reading(), { message: `${message} ${JSON.stringify(expected)}`, timeout: 5000 }).toMatchObject(expected);
const shift = async (app: App, semitones: number, cents = 0) => {
  await app.setField(SEMIS, semitones);
  await app.setField(CENTS, cents);
};
const overflow = (page: Page): Promise<number> => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const near = async (app: App, hz: number, tolerance: number, message: string) =>
  app.until(async () => Math.abs((await app.freq()) - hz) < tolerance, `${message}: output near ${hz} Hz`, 8000);

test.describe('control', () => {
  bare('is disabled without a file, with Tune to 440 hidden', async ({ app, page }) => {
    expect(app.errors).toEqual([]);
    await expect(page.locator(SEMIS)).toBeDisabled();
    await expect(page.locator(CENTS)).toBeDisabled();
    await expect(page.locator(TUNE)).toBeHidden();
  });

  test('starts at 0 st and 0 ¢, next to Speed, and clamps typed values', async ({ app, page }) => {
    await expect(page.locator(SEMIS)).toBeEnabled();
    expect([await app.field(SEMIS), await app.field(CENTS)]).toEqual(['0', '0']);
    const [speed, semis] = await Promise.all([page.locator('[data-rate]').boundingBox(), page.locator(SEMIS).boundingBox()]);
    expect(Math.abs(speed!.y - semis!.y), 'on the same row as Speed').toBeLessThan(40);
    await app.setField(SEMIS, 20);
    expect(await app.field(SEMIS)).toBe('12');
    await app.setField(SEMIS, -20);
    expect(await app.field(SEMIS)).toBe('-12');
    await app.setField(CENTS, 80);
    expect(await app.field(CENTS)).toBe('50');
    await app.setField(CENTS, -3.6);
    expect(await app.field(CENTS)).toBe('-4');
    await page.locator(CENTS).fill('');
    await page.locator(CENTS).press('Enter');
    expect(await app.field(CENTS), 'an emptied field keeps the value').toBe('-4');
    expect(await page.locator(SEMIS).getAttribute('min')).toBe('-12');
    expect(await page.locator(CENTS).getAttribute('max')).toBe('50');
  });

  test('arrow keys step by one and apply at once', async ({ app, page }) => {
    await page.locator(SEMIS).focus();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    expect(await app.field(SEMIS)).toBe('2');
    await page.locator(CENTS).focus();
    await page.keyboard.press('ArrowDown');
    expect(await app.field(CENTS)).toBe('-1');
    await hover(app, 5);
    await readsLater(app, { note: 'B4', cents: '−1¢' }, 'two semitones and −1¢ up from A4');
  });

  const failing = test.extend({ allowErrors: true });
  failing('resets to 0 when a new file loads, but not when the file fails to load', async ({ app, page }) => {
    await shift(app, 5, 20);
    await page.locator('[data-file-input]').setInputFiles(fixture('notaudio.wav'));
    await app.until(() => app.exists('.error'), 'error banner');
    expect([await app.field(SEMIS), await app.field(CENTS)], 'unchanged after a failed load').toEqual(['5', '20']);
    await app.load('melodyB.wav');
    await expect.poll(async () => [await app.field(SEMIS), await app.field(CENTS)]).toEqual(['0', '0']);
  });
});

test.describe('labels follow what is heard', () => {
  test('the readout and the peaks are shifted by the semitones and the cents', async ({ app }) => {
    await hover(app, 5);
    await readsLater(app, { note: 'A4', cents: '0¢', hz: '440.0 Hz' }, 'unshifted');
    await shift(app, 3);
    await readsLater(app, { note: 'C5', cents: '0¢', hz: '523.3 Hz' }, '+3 st');
    await readsLater(app, { peaks: [{ hz: '523.3 Hz', note: 'C5', cents: '0¢' }] }, '+3 st peak');
    await shift(app, -12, 0);
    await readsLater(app, { note: 'A3', cents: '0¢', hz: '220.0 Hz' }, '−12 st');
    await shift(app, 3, 30);
    await readsLater(app, { note: 'C5', cents: '+30¢', hz: '532.4 Hz' }, '+3 st +30¢');
    await shift(app, 0, -50);
    await readsLater(app, { note: 'A4', cents: '−50¢', hz: '427.5 Hz' }, '−50¢');
  });

  test('names are computed against the A4 reference', async ({ app }) => {
    await hover(app, 5);
    await app.setField('[data-a4]', 432);
    await readsLater(app, { note: 'A4', cents: '+32¢' }, '432 Hz reference');
    await shift(app, 2);
    await readsLater(app, { note: 'B4', cents: '+32¢', hz: '493.9 Hz' }, '432 Hz reference, +2 st');
  });

  silent('the spectrum axis marks move with the transpose (the FFT is not recomputed)', async ({ app }) => {
    const marks = async (hz: number[]) => {
      const { width, cols } = await app.spectrumPixels();
      const base = [...cols].sort((a, b) => a - b)[cols.length >> 1]!;
      return hz.map((h) => cols[Math.round(hzToX(h, width))]! > base + 40);
    };
    // No signal, so the plot holds only the C lines: C4 (261.6 Hz) and the A3 (220 Hz) that sounds as C4 after +3 st.
    await expect.poll(() => marks([261.63, 220])).toEqual([true, false]);
    await shift(app, 3);
    await expect.poll(() => marks([261.63, 220])).toEqual([false, true]);
    await shift(app, 0);
    await expect.poll(() => marks([261.63, 220])).toEqual([true, false]);
  });

  melody('note bars are relabelled and recoloured for the heard note, without re-analysis', async ({ app }) => {
    await app.mode('manual');
    await app.expectBars(MELODY.bars);
    const before = (await app.laneRuns()).hash;
    await shift(app, 2);
    await app.expectBars(MELODY.bars.map((b) => ({ ...b, midi: b.midi + 2 })), { timeout: 1500 });
    expect((await app.laneRuns()).hash).not.toBe(before);
    await shift(app, 0, 0);
    await app.expectBars(MELODY.bars, { timeout: 1500 });
  });
});

test.describe('tune to 440', () => {
  test('shows only while A4 is not 440 Hz, and retunes the sound, the fine cents and the reference', async ({ app, page }) => {
    await expect(page.locator(TUNE)).toBeHidden();
    await app.setField('[data-a4]', 432);
    await expect(page.locator(TUNE)).toBeVisible();
    await expect(page.locator(TUNE)).toBeEnabled();
    await app.setField(SEMIS, 2);
    await hover(app, 5);
    await readsLater(app, { note: 'B4', cents: '+32¢' }, 'before');
    await page.locator(TUNE).click();
    await expect(page.locator(TUNE)).toBeHidden();
    expect(await app.field('[data-a4]')).toBe('440.00');
    expect(await app.field('[data-a4-cents]')).toBe('0.0');
    expect(await app.field(SEMIS), 'semitones are kept').toBe('2');
    expect(await app.field(CENTS)).toBe('32'); // -(−31.8¢) rounded to 1¢
    // The names don't change (the music keeps its relation to its own tuning); the heard frequency does.
    await readsLater(app, { note: 'B4', cents: '+32¢', hz: '503.1 Hz' }, 'after');
    await app.setField('[data-a4-cents]', 12);
    await expect(page.locator(TUNE)).toBeVisible();
    await app.setField('[data-a4]', 440);
    await expect(page.locator(TUNE)).toBeHidden();
  });

  test('carries an offset beyond ±50¢ into the semitones', async ({ app, page }) => {
    await app.setField('[data-a4-cents]', 80);
    await page.locator(TUNE).click();
    expect([await app.field(SEMIS), await app.field(CENTS)]).toEqual(['-1', '20']);
  });

  gap('the recording is heard at A4 = 440 Hz', async ({ app, page, browserName }) => {
    audible(browserName);
    await app.setField('[data-a4]', 432);
    await page.locator(TUNE).click();
    await app.seek(4);
    await app.space();
    await near(app, 440 * 2 ** (32 / 1200), 1.2, 'a 440 Hz tone tuned up 32¢');
  });
});

test.describe('audio', () => {
  test.beforeEach(({ browserName }) => audible(browserName));

  test('shifts what is heard by the transpose, at any speed, and back', async ({ app, page }) => {
    await app.space();
    await app.until(async () => (await app.peak()) > 0.2, 'playing');
    await near(app, 440, 3, 'unshifted');
    await shift(app, 12);
    await near(app, 880, 8, '+12 st');
    await shift(app, -12);
    await near(app, 220, 3, '−12 st');
    await shift(app, 0, 50);
    await near(app, 440 * 2 ** (50 / 1200), 4, '+50¢');
    await shift(app, 7);
    await near(app, 440 * 2 ** (7 / 12), 5, '+7 st');
    await app.setRange('[data-rate]', 0.5);
    await near(app, 440 * 2 ** (7 / 12), 5, '+7 st at half speed');
    expect(await app.playbackRate(1500), 'tempo is unchanged by transposing').toBeGreaterThan(0.45);
    expect(await app.playbackRate(1500)).toBeLessThan(0.55);
    await page.locator(SEMIS).fill('0'); // applies without Enter or blur
    await near(app, 440, 3, 'back to 0');
  });

  test('changes while playing are click-free', async ({ app }) => {
    await app.space();
    await app.until(async () => (await app.peak()) > 0.2, 'playing');
    await sleep(300);
    // A 0.5-amplitude sine steps at most 0.5·2π·f/44100 per sample: 0.036 at 440 Hz, 0.071 at 880 Hz.
    await app.stepOver(50);
    const steps: number[] = [];
    for (const [st, ct] of [[7, 0], [-5, 20], [12, 0], [-12, -50], [0, 0]] as const) {
      await app.stepOver(1);
      await shift(app, st, ct);
      steps.push(await app.stepOver(350));
    }
    expect(Math.max(...steps), `largest step per change ${steps.map((s) => s.toFixed(3))}`).toBeLessThan(0.15);
  });

  test('leaves the metronome alone', async ({ app, page }) => {
    await app.mode('manual');
    await page.locator('[data-bpm]').fill('120');
    await page.locator('[data-bpm]').press('Enter');
    await page.locator('[data-click]').click();
    await shift(app, 12);
    await app.space();
    await app.until(async () => (await app.clickLog()).clicks.length >= 4, 'clicks scheduled');
    const { clicks } = await app.clickLog();
    const gaps = clicks.slice(1, 5).map((c, i) => c.at - clicks[i]!.at);
    for (const g of gaps) expect(Math.abs(g - 0.5), `click gaps ${gaps}`).toBeLessThan(0.02);
  });
});

test.describe('scrubbing', () => {
  gap('Cycle loops the transposed period: the heard pitch is the detected pitch times the factor', async ({ app, page, browserName }) => {
    audible(browserName);
    await page.locator('[data-scrub-mode="cycle"]').click();
    await shift(app, 12);
    await hover(app, 4.5);
    await page.keyboard.down('Shift');
    await app.until(async () => (await app.peak()) > 0.05, 'scrub signal');
    await near(app, 880, 1.5, 'cycle at +12 st');
    await shift(app, -5, 0);
    await near(app, 440 * 2 ** (-5 / 12), 1, 'cycle at −5 st');
    await shift(app, 0, 25);
    await near(app, 440 * 2 ** (25 / 1200), 0.5, 'cycle at +25¢');
    await page.keyboard.up('Shift');
  });

  gap('Grain scrubbing is shifted, and its readout is labelled as heard', async ({ app, page, browserName }) => {
    audible(browserName);
    await shift(app, 12);
    await hover(app, 4.5);
    await page.keyboard.down('Shift');
    await app.until(async () => (await app.peak()) > 0.05, 'scrub signal');
    await readsLater(app, { note: 'A5', hz: '880.0 Hz' }, 'heard an octave up');
    // The grain (50 ms of an 880 Hz-rate read) sounds near 880 Hz: the strongest spectral component of the output.
    await app.until(async () => (await app.freq()) > 700 && (await app.freq()) < 1100, 'grain output near 880 Hz', 8000);
    await page.keyboard.up('Shift');
  });
});

test.describe('layout', () => {
  for (const width of [375, 320]) {
    test(`fits at ${width} px, with and without Tune to 440`, async ({ app, page }) => {
      await page.setViewportSize({ width, height: 740 });
      const inside = async () => {
        const boxes = await page.$$eval(`${SEMIS}, ${CENTS}, ${TUNE}`, (els) => els.filter((e) => (e as HTMLElement).offsetParent).map((e) => e.getBoundingClientRect().toJSON()));
        for (const b of boxes) expect(b.left >= 0 && b.right <= width, `control at ${b.left}-${b.right}`).toBe(true);
        return boxes.length;
      };
      expect(await inside()).toBe(2);
      expect(await overflow(page), `${width} px`).toBeLessThanOrEqual(0);
      await app.setField('[data-a4]', 432);
      expect(await inside()).toBe(3);
      expect(await overflow(page), `${width} px with Tune`).toBeLessThanOrEqual(0);
    });
  }
});
