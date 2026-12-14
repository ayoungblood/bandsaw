import type { App } from './bandsaw-support.ts';
import { audible, expect, sleep, test } from './bandsaw-support.ts';

// Grain / Cycle scrub modes (desktop; the touch long-press case is in bandsaw-touch.spec.ts).
test.use({ viewport: { width: 1400, height: 900 } });
test.describe.configure({ timeout: 60_000 });

const bare = test.extend({ file: null });
const gap = test.extend({ file: 'silence_then_tone.wav' }); // 3 s silence, then 440 Hz
const noise = test.extend({ file: 'noise10.wav' });

const hover = async (app: App, sec: number) => {
  const { x, y } = await app.timeline();
  await app.page.mouse.move(x(sec), y);
};
const loud = (app: App) => app.until(async () => (await app.peak()) > 0.05, 'scrub signal at the output');
const quiet = (app: App) => app.until(async () => (await app.peak()) < 0.01, 'silence at the output');
/** Polls until the output's zero-crossing frequency is 440 ± 0.1 Hz (a whole-sample period would be 0.4–1 Hz off); returns the last reading. */
async function at440(app: App): Promise<number> {
  let hz = 0;
  await app.until(async () => Math.abs((hz = await app.freq()) - 440) <= 0.1, 'output at 440 ± 0.1 Hz');
  return hz;
}

test.describe('scrub mode selector', () => {
  bare('is disabled until a file is loaded', async ({ page }) => {
    for (const button of await page.locator('[data-scrub-mode]').all()) await expect(button).toBeDisabled();
  });

  test('defaults to Grain, toggles, and survives a file load', async ({ app, page }) => {
    expect(await app.scrubMode()).toBe('grain');
    await page.locator('[data-scrub-mode="cycle"]').click();
    expect(await app.scrubMode()).toBe('cycle');
    await app.load('stereo.wav');
    await expect(page.locator('[data-duration]')).toHaveText('0:06.000');
    expect(await app.scrubMode()).toBe('cycle');
    await expect(page.locator('[data-grain]'), 'grain length stays active (the fallback uses it)').toBeEnabled();
    await page.locator('[data-scrub-mode="grain"]').click();
    expect(await app.scrubMode()).toBe('grain');
  });
});

test.describe('cycle scrub', () => {
  test.beforeEach(({ browserName }) => audible(browserName));

  gap('Shift loops one period at the detected pitch, falls back over silence, and returns', async ({ app, page }) => {
    await page.locator('[data-scrub-mode="cycle"]').click();
    await hover(app, 4.5);
    await page.keyboard.down('Shift');
    await loud(app);
    const hz = await at440(app);
    console.log(`cycle scrub output: ${hz.toFixed(3)} Hz`);
    expect(await app.scrubWidth(), 'one period (2.3 ms) highlighted').toBeLessThanOrEqual(2.5);
    await hover(app, 1.5); // silence: nothing cyclic, so the grain (of silence) plays
    await quiet(app);
    expect(await app.scrubWidth(), 'the grain span while falling back').toBeGreaterThanOrEqual(5);
    await hover(app, 5.2);
    await loud(app);
    await at440(app);
    await page.keyboard.up('Shift');
    await quiet(app);
    expect(await app.scrubWidth(), 'no highlight after release').toBe(0);
  });

  noise('falls back to the grain over noise, so there is still output', async ({ app, page }) => {
    await page.locator('[data-scrub-mode="cycle"]').click();
    await hover(app, 5);
    await page.keyboard.down('Shift');
    await loud(app);
    await sleep(100);
    expect(await app.scrubWidth(), 'the grain span (50 ms ≈ 7 px)').toBeGreaterThanOrEqual(5);
    await page.keyboard.up('Shift');
    await quiet(app);
  });

  gap('Grain mode highlights the grain over the same tone', async ({ app, page }) => {
    await hover(app, 4.5);
    await page.keyboard.down('Shift');
    await loud(app);
    expect(await app.scrubWidth()).toBeGreaterThanOrEqual(5);
    await page.keyboard.up('Shift');
  });
});
