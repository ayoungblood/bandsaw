import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { argmax, expect, sleep, test } from './bandsaw-support.ts';
import type { App } from './bandsaw-support.ts';
import { hzToX } from '../../src/bandsaw/spectrum/axis.ts';

// Desktop spectrum panel. `SPECTRUM_SHOTS=<dir>` saves screenshots of both views.
const shots = process.env.SPECTRUM_SHOTS;
const tones = test.extend({ file: 'tones440_220.wav' });
const BIG = !!process.env.E2E_BIG;
const big = test.extend({ file: BIG ? 'big10min.wav' : 'big60s.wav' }); // a jump over 2 s already recomputes the whole ±1 s window
const bare = test.extend({ file: null });

const overflow = (page: Page): Promise<number> => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const view = (page: Page, name: 'spectrum' | 'spectrogram') => page.locator(`[data-spectrum-view="${name}"]`);

/** Hovers the waveform at `seconds` (fit-to-window view). */
async function hover(app: App, seconds: number): Promise<void> {
  const { x, y } = await app.timeline();
  await app.page.mouse.move(x(seconds), y);
}

/** Polls until the spectrum's brightest column sits at `hz` (± 2 device px). */
const expectPeakAt = (app: App, hz: number) =>
  expect
    .poll(async () => {
      const { width, cols } = await app.spectrumPixels();
      return Math.abs(argmax(cols) - hzToX(hz, width));
    }, { message: `brightest spectrum column at ${hz} Hz` })
    .toBeLessThanOrEqual(2);

/** Polls until the spectrogram's brightest row, 0.5 s before the position, sits at `hz` (± 2 device px). */
const expectBandAt = (app: App, hz: number) =>
  expect
    .poll(async () => {
      const { height, rows } = await app.spectrumPixels();
      return Math.abs(argmax(rows) - (height - hzToX(hz, height)));
    }, { message: `spectrogram band at ${hz} Hz` })
    .toBeLessThanOrEqual(2);

test.describe('spectrum panel', () => {
  test('draws the spectrum of a 440 Hz sine at the cursor, sized for the device pixel ratio', async ({ app, page }) => {
    await hover(app, 5);
    await expectPeakAt(app, 440);
    const { width, cols } = await app.spectrumPixels();
    const sorted = [...cols].sort((a, b) => a - b);
    expect(cols[Math.round(hzToX(440, width))]!, 'peak column vs median').toBeGreaterThan(2 * sorted[sorted.length >> 1]!);
    const dims = await page.locator('.spectrum canvas').evaluate((c: HTMLCanvasElement) => [c.width, c.height, c.clientWidth * devicePixelRatio, c.clientHeight * devicePixelRatio]);
    expect(Math.abs(dims[0]! - dims[2]!)).toBeLessThanOrEqual(1);
    expect(Math.abs(dims[1]! - dims[3]!)).toBeLessThanOrEqual(1);
    await expect(page.locator('.spectrum')).toBeVisible();
  });

  tones('follows the position: 440 Hz, then 220 Hz', async ({ app }) => {
    await hover(app, 2.5);
    await expectPeakAt(app, 440);
    await hover(app, 7.5);
    await expectPeakAt(app, 220);
  });

  tones('the toggle switches views and keeps the choice across files', async ({ app, page }) => {
    await expect(view(page, 'spectrum')).toHaveAttribute('aria-pressed', 'true');
    await expect(view(page, 'spectrogram')).toHaveAttribute('aria-pressed', 'false');
    await hover(app, 2.5);
    await expectPeakAt(app, 440);
    if (shots) await page.screenshot({ path: join(shots, 'spectrum-desktop.png') });
    await view(page, 'spectrogram').click();
    await expect(view(page, 'spectrogram')).toHaveAttribute('aria-pressed', 'true');
    await expect(view(page, 'spectrogram')).toHaveClass(/\bon\b/);
    await expect(view(page, 'spectrum')).toHaveAttribute('aria-pressed', 'false');
    await hover(app, 2.5);
    await expectBandAt(app, 440);
    if (shots) await page.screenshot({ path: join(shots, 'spectrogram-desktop.png') });
    await app.load('sine440.wav');
    await expect(page.locator('.file')).toHaveText('sine440.wav');
    await expect(view(page, 'spectrogram')).toHaveAttribute('aria-pressed', 'true');
    await view(page, 'spectrum').click();
    await hover(app, 5);
    await expectPeakAt(app, 440);
  });

  tones('the spectrogram shows a band at the pitch and moves with the cursor', async ({ app, page }) => {
    await view(page, 'spectrogram').click();
    await hover(app, 2.5);
    await expectBandAt(app, 440);
    await hover(app, 7.5);
    await expectBandAt(app, 220);
    // Across the boundary: 440 Hz left of the position line, 220 Hz right of it.
    await hover(app, 5);
    const { width, height } = await app.spectrumPixels();
    for (const [x, hz] of [[width / 4, 440], [(3 * width) / 4, 220]] as const) {
      await expect.poll(async () => Math.abs(argmax((await app.spectrumPixels(Math.round(x))).rows) - (height - hzToX(hz, height))), { message: `${hz} Hz at x ${x}` }).toBeLessThanOrEqual(2);
    }
  });

  bare('shows an empty frame before a file is loaded', async ({ app, page }) => {
    await expect(page.locator('.spectrum canvas')).toBeVisible();
    const { cols } = await app.spectrumPixels();
    expect(Math.max(...cols)).toBeGreaterThan(0); // grid and C markers
    await view(page, 'spectrogram').click();
    await expect(view(page, 'spectrogram')).toHaveAttribute('aria-pressed', 'true');
    await app.spectrumPixels();
  });

  for (const width of [375, 320]) {
    test(`stacks below the pitch readout without overflow at ${width} px`, async ({ app }) => {
      const { page } = app;
      await page.setViewportSize({ width, height: 740 });
      await expect.poll(() => overflow(page), { message: `${width} px` }).toBeLessThanOrEqual(0);
      const pitch = (await page.locator('.pitch').boundingBox())!;
      const panel = (await page.locator('.spectrum').boundingBox())!;
      expect(panel.y).toBeGreaterThanOrEqual(pitch.y + pitch.height - 1);
      expect(panel.x + panel.width).toBeLessThanOrEqual(width);
      await view(page, 'spectrogram').click();
      expect(await overflow(page)).toBeLessThanOrEqual(0);
    });
  }

  test('sits right of the pitch readout on a wide screen', async ({ app }) => {
    const { page } = app;
    await page.setViewportSize({ width: 1400, height: 800 });
    await expect.poll(async () => {
      const pitch = (await page.locator('.pitch').boundingBox())!;
      const panel = (await page.locator('.spectrum').boundingBox())!;
      return panel.x >= pitch.x + pitch.width - 1 && Math.abs(panel.y - pitch.y) < 1;
    }).toBe(true);
  });
});

// Frame pacing: rAF deltas while the mouse sweeps a 60 s file (10 minutes with E2E_BIG=1). Headless Firefox and WebKit
// pace rAF loosely, so only Chromium runs this.
test.describe('spectrum performance', () => {
  test.describe.configure({ timeout: 90_000 });
  for (const name of ['spectrum', 'spectrogram'] as const) {
    big(`hovering a ${BIG ? '10-minute' : '60 s'} file keeps frames smooth (${name})`, async ({ app, page, browserName }) => {
      test.skip(browserName !== 'chromium', 'rAF pacing is only asserted on Chromium');
      await view(page, name).click();
      const { l, w, y } = await app.timeline();
      await page.mouse.move(l + w / 2, y);
      await sleep(300);
      await page.evaluate(() => {
        const w = window as unknown as { __deltas: number[] };
        w.__deltas = [];
        let last = performance.now();
        const tick = (now: number) => {
          w.__deltas.push(now - last);
          last = now;
          if (w.__deltas.length < 1000) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      const t0 = Date.now();
      for (let i = 0; Date.now() - t0 < 2000; i += 1) {
        await page.mouse.move(l + w * (i % 2 ? 0.9 : 0.1), y); // alternates ends: every move jumps far beyond 2 s
        await sleep(8);
      }
      const deltas = (await page.evaluate(() => (window as unknown as { __deltas: number[] }).__deltas.slice(1))).sort((a, b) => a - b);
      const p = (q: number) => deltas[Math.min(deltas.length - 1, Math.floor(q * deltas.length))]!;
      const summary = `${browserName} ${name}: ${deltas.length} frames, median ${p(0.5).toFixed(1)} ms, p95 ${p(0.95).toFixed(1)} ms, max ${p(1).toFixed(1)} ms`;
      console.log(summary);
      test.info().annotations.push({ type: 'frames', description: summary });
      expect(p(0.95), summary).toBeLessThan(25);
    });
  }
});
