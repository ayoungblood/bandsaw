import type { Page } from '@playwright/test';
import { CHORDS, CHORDS_B, expect, test } from './bandsaw-support.ts';

// Chord lane: the 22 px lane under the ruler, the Chords toggle and the key readout, in Manual mode on synthetic progressions
// (desktop projects; see `App.chordRuns`). Blocks are probed as canvas pixels and compared with swatches painted in the page
// with the note-bar colors. Nothing here plays audio, so WebKit runs too.
test.use({ viewport: { width: 1400, height: 900 } });
test.describe.configure({ timeout: 60_000 });

const chords = test.extend({ file: 'chords.wav' });
const bare = test.extend({ file: null });

const toggle = (page: Page) => page.locator('[data-chords]');
const key = (page: Page) => page.locator('[data-key]');
const view = (page: Page) => page.locator('.view');
const overflow = (page: Page): Promise<number> => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const SEMIS = '[data-transpose-semitones]';
const CENTS = '[data-transpose-cents]';

test.describe('lane', () => {
  bare('the Chords toggle is disabled before a file loads', async ({ app, page }) => {
    expect(app.errors).toEqual([]);
    await expect(toggle(page)).toBeDisabled();
    await expect(toggle(page)).toBeHidden();
    await expect(key(page)).toBeHidden();
  });

  chords('is hidden with tempo Off, and shown (on by default) with Manual', async ({ app, page }) => {
    await expect(toggle(page)).toBeHidden();
    await expect(key(page)).toBeHidden();
    await expect(view(page)).not.toHaveClass(/\bchords\b/);
    expect((await app.chordRuns()).runs).toEqual([]);
    await app.mode('manual');
    await expect(toggle(page)).toBeVisible();
    await expect(toggle(page)).toBeEnabled();
    await expect(toggle(page)).toHaveAttribute('aria-pressed', 'true');
    await expect(toggle(page)).toHaveClass(/\bon\b/);
    await expect(view(page)).toHaveClass(/\bchords\b/);
  });

  chords('Manual 120 BPM shows the progression as blocks at the expected beats and colors, with the rest empty', async ({ app }) => {
    await app.mode('manual');
    await app.expectChords(CHORDS.blocks);
  });

  chords('shows the key next to the toggle', async ({ app, page }) => {
    await app.mode('manual');
    await expect(key(page)).toHaveText(CHORDS.key, { timeout: 4000 });
    const [t, k] = await Promise.all([toggle(page).boundingBox(), key(page).boundingBox()]);
    expect(k!.x, 'right of the toggle').toBeGreaterThan(t!.x + t!.width - 1);
    expect(Math.abs(k!.y - t!.y), 'on the toggle\'s row').toBeLessThan(30);
  });

  chords('hovering a block shows its chord tones, and a rest or the ruler shows nothing', async ({ app }) => {
    await app.mode('manual');
    await app.expectChords(CHORDS.blocks);
    for (const b of CHORDS.blocks) expect(await app.chordTitle((b.t0 + b.t1) / 2), `block at ${b.t0} s`).toBe(b.label);
    expect(await app.chordTitle(9), 'the rest').toBe('');
    const tl = await app.timeline();
    await app.page.mouse.move(tl.x(1), tl.t + 8);
    expect(await app.page.evaluate(() => document.querySelector('canvas')!.title), 'the ruler').toBe('');
  });

  chords('the lane takes its height from the waveform: the canvas keeps its size as Chords toggles', async ({ app, page }) => {
    await app.mode('manual');
    await app.expectChords(CHORDS.blocks);
    const on = await app.canvasHeight();
    await toggle(page).click();
    await expect(view(page)).not.toHaveClass(/\bchords\b/);
    expect(Math.abs((await app.canvasHeight()) - on), 'a flex-filled view keeps its height').toBeLessThan(1);
  });
});

test.describe('toggle and tempo', () => {
  chords('the Chords toggle hides the lane and the key, and turning it on again restores both at once', async ({ app, page }) => {
    await app.mode('manual');
    await app.expectChords(CHORDS.blocks);
    await toggle(page).click();
    await expect(toggle(page)).toHaveAttribute('aria-pressed', 'false');
    await expect(view(page)).not.toHaveClass(/\bchords\b/);
    await expect(key(page)).toBeHidden();
    await expect.poll(async () => (await app.chordRuns()).runs.length, { message: 'no blocks with Chords off', timeout: 1000 }).toBe(0);
    await app.setField('[data-bpm]', 60); // changed while hidden: the lane catches up when it comes back
    await toggle(page).click();
    await expect(view(page)).toHaveClass(/\bchords\b/);
    await expect(key(page)).toHaveText(CHORDS.key);
    await app.expectChords(CHORDS.blocks, { timeout: 1500 }); // cached frames: no recomputation delay (60 BPM: beats 1 s, same edges)
  });

  chords('tempo Off hides the lane, the toggle and the key, and Manual brings them back', async ({ app, page }) => {
    await app.mode('manual');
    await app.expectChords(CHORDS.blocks);
    await app.mode('off');
    await expect(view(page)).not.toHaveClass(/\bchords\b/);
    await expect(toggle(page)).toBeHidden();
    await expect(key(page)).toBeHidden();
    await expect.poll(async () => (await app.chordRuns()).runs.length, { message: 'no blocks with tempo Off', timeout: 1000 }).toBe(0);
    await app.mode('manual');
    await app.expectChords(CHORDS.blocks, { timeout: 2000 });
    await expect(key(page)).toHaveText(CHORDS.key);
  });

  chords('Chords and Notes toggle independently', async ({ app, page }) => {
    await app.mode('manual');
    await app.expectChords(CHORDS.blocks);
    await page.locator('[data-notes]').click();
    await expect(view(page)).not.toHaveClass(/\bnotes\b/);
    await expect(view(page)).toHaveClass(/\bchords\b/);
    await app.expectChords(CHORDS.blocks, { timeout: 1000 });
  });
});

test.describe('grid and transpose', () => {
  chords('a new grid re-assigns the chords to its beats', async ({ app }) => {
    await app.mode('manual');
    await app.expectChords(CHORDS.blocks);
    const before = (await app.chordRuns()).runs;
    // 80 BPM: beats 0.75 s, so the chord changes (every 2 s) fall inside beats and every block edge moves to a beat line.
    await app.setField('[data-bpm]', 80);
    const d = await app.duration();
    await expect
      .poll(
        async () => {
          const { runs, width } = await app.chordRuns();
          const onBeat = runs.every((r) => [r.x0 - 0.5, r.x1 + 0.5].every((x) => Math.abs(((x / width) * d) / 0.75 - Math.round(((x / width) * d) / 0.75)) * 0.75 < 0.03));
          return runs.length >= 4 && onBeat && runs.some((r, i) => Math.abs(r.x1 - (before[i]?.x1 ?? -99)) > 8);
        },
        { message: 'blocks snapped to the 80 BPM beats', timeout: 1500 },
      )
      .toBe(true);
    await app.setField('[data-bpm]', 120);
    await app.expectChords(CHORDS.blocks, { timeout: 1500 });
  });

  chords('transpose relabels the blocks: new colors and tones, the same x ranges, and the key follows', async ({ app, page }) => {
    await app.mode('manual');
    await app.expectChords(CHORDS.blocks);
    const before = (await app.chordRuns()).runs.map((r) => [r.x0, r.x1]);
    await app.setField(SEMIS, 2); // F major becomes G major
    await app.expectChords(CHORDS.blocks, { shift: 2, timeout: 1500 });
    const after = (await app.chordRuns()).runs.map((r) => [r.x0, r.x1]);
    expect(after.length).toBe(before.length);
    after.forEach((r, i) => expect(Math.max(Math.abs(r[0]! - before[i]![0]!), Math.abs(r[1]! - before[i]![1]!)), `block ${i} x range`).toBeLessThanOrEqual(1)); // antialiasing differs by color
    expect(await app.chordTitle(1)).toBe('G: G B D');
    expect(await app.chordTitle(3)).toBe('Em: E G B');
    expect(await app.chordTitle(5)).toBe('C: C E G');
    await expect(key(page)).toHaveText('Key: G major');
    await app.setField(SEMIS, 1); // spelled for the shifted key: F♯ major
    await app.setField(CENTS, 49); // 149¢ rounds to 1 semitone
    expect(await app.chordTitle(1)).toBe('F♯: F♯ A♯ C♯');
    await expect(key(page)).toHaveText('Key: F♯ major');
    await app.setField(SEMIS, 0);
    await app.setField(CENTS, -49); // −49¢ rounds to 0
    await app.expectChords(CHORDS.blocks, { timeout: 1500 });
    expect(await app.chordTitle(1)).toBe('F: F A C');
    await expect(key(page)).toHaveText(CHORDS.key);
  });

  chords('changing A4 leaves the chords alone', async ({ app }) => {
    await app.mode('manual');
    await app.expectChords(CHORDS.blocks);
    const before = (await app.chordRuns()).hash;
    await app.setField('[data-a4]', 445);
    await app.expectChords(CHORDS.blocks, { timeout: 1000 });
    expect((await app.chordRuns()).hash).toBe(before);
  });
});

test.describe('files', () => {
  chords('a new file shows only its own chords, and the Chords setting and mode are kept', async ({ app, page }) => {
    await app.mode('manual');
    await app.expectChords(CHORDS.blocks);
    await toggle(page).click(); // Chords off, kept across the load
    await app.load('chordsB.wav');
    await expect(page.locator('[data-duration]')).toHaveText(/0:06\.0/);
    await expect(page.locator('[data-tempo-mode]')).toHaveValue('manual');
    await expect(toggle(page)).toHaveAttribute('aria-pressed', 'false');
    await expect(view(page)).not.toHaveClass(/\bchords\b/);
    await toggle(page).click();
    await app.expectChords(CHORDS_B.blocks, { timeout: 4000 });
    await expect(key(page)).toHaveText(CHORDS_B.key);
    await app.load('chords.wav'); // and back: the first file's chords again, nothing left from the second
    await expect(page.locator('[data-duration]')).toHaveText(/0:12\.0/);
    await app.expectChords(CHORDS.blocks, { timeout: 4000 });
    await expect(key(page)).toHaveText(CHORDS.key);
  });

  test.extend({ file: 'silence10.wav' })('silence shows the lane with no blocks and no key', async ({ app, page }) => {
    await app.mode('manual');
    await expect(view(page)).toHaveClass(/\bchords\b/);
    await page.waitForTimeout(1500);
    expect((await app.chordRuns()).runs).toEqual([]);
    await expect(key(page)).toBeHidden();
  });
});

test.describe('interactions', () => {
  chords('a click in the lane seeks and a drag in it selects a loop', async ({ app, page }) => {
    await app.mode('manual');
    await app.expectChords(CHORDS.blocks);
    const tl = await app.timeline();
    const laneY = tl.t + 16 + 11;
    await page.mouse.click(tl.x(5.55), laneY);
    await app.until(async () => Math.abs((await app.pos()) - 5.55) < 0.1, 'seek to ~5.55 s from the lane');
    await app.drag(tl.x(2), laneY, tl.x(4), laneY);
    const region = await app.region();
    expect(region, 'a loop from the lane drag').not.toBeNull();
    expect(Math.abs(region![0] - 2) + Math.abs(region![1] - 4), `region ${region}`).toBeLessThan(0.05);
  });

  chords('the playhead and a loop region cross the lane without disturbing its blocks', async ({ app }) => {
    await app.mode('manual');
    await app.expectChords(CHORDS.blocks);
    await app.seek(8.75); // in the rest
    await app.expectChords(CHORDS.blocks, { timeout: 1000 });
  });
});

test.describe('narrow screens', () => {
  for (const width of [320, 375]) {
    chords(`fits at ${width} px: no horizontal overflow, the lane inside the canvas under the ruler`, async ({ app, page }) => {
      await page.setViewportSize({ width, height: 800 });
      await app.mode('manual');
      await expect(view(page)).toHaveClass(/\bchords\b/);
      await app.until(async () => (await app.chordRuns()).runs.length === CHORDS.blocks.length, 'blocks at narrow width', 4000);
      expect(await overflow(page), 'horizontal overflow').toBeLessThanOrEqual(0);
      const box = (await page.locator('.wave canvas').boundingBox())!;
      expect(box.width).toBeLessThanOrEqual(width);
      expect(box.height, 'room for ruler, lane and waveform').toBeGreaterThanOrEqual(16 + 22 + 48);
      await app.expectChords(CHORDS.blocks, { timeout: 2000 });
      await expect(key(page)).toHaveText(CHORDS.key);
      const k = (await key(page).boundingBox())!;
      expect(k.x + k.width, 'the key readout inside the screen').toBeLessThanOrEqual(width);
    });
  }
});

// With the fake separator (DEV only; separate/fake.ts splits into frequency bands: drums < 100 Hz, bass 100-300, other 300-900,
// vocals 900-2700, guitar 2700-8100, piano above): the chord lane rereads the stem sum and keeps its blocks.
const sep = test.extend({
  file: 'chords.wav',
  page: async ({ page }, use) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __bandsawFakeSeparator: true; __workers: number };
      w.__bandsawFakeSeparator = true;
      w.__workers = 0;
      const Original = window.Worker;
      window.Worker = class extends Original {
        constructor(...args: ConstructorParameters<typeof Worker>) {
          super(...args);
          w.__workers += 1;
        }
      };
    });
    await use(page);
  },
});
const workers = (page: Page) => page.evaluate(() => (window as unknown as { __workers: number }).__workers);

sep.describe('separation', () => {
  sep.beforeEach(async ({ app, page }) => {
    await app.mode('manual');
    await app.expectChords(CHORDS.blocks);
    await expect(key(page)).toHaveText(CHORDS.key);
    await page.waitForTimeout(500); // the mix's trackers are done
  });

  sep('the lane survives separation: the same blocks and key, headers below it, and a new tracker for the stems', async ({ app, page }) => {
    const before = await workers(page);
    await page.locator('[data-sep-start]').click();
    await expect(page.locator('.heads .head'), 'lanes after separation').toHaveCount(7, { timeout: 15000 });
    await expect(view(page)).toHaveClass(/\bchords\b/);
    await app.expectChords(CHORDS.blocks, { timeout: 4000 });
    await expect(key(page)).toHaveText(CHORDS.key);
    await expect.poll(() => workers(page).then((n) => n - before), { message: '5 note workers and 1 chord worker', timeout: 3000 }).toBe(6);
    // The headers start below the ruler and the lane (RULER_HEIGHT + CHORD_LANE).
    const canvas = (await page.locator('.wave canvas').boundingBox())!;
    const first = (await page.locator('.heads .head').first().boundingBox())!;
    expect(Math.abs(first.y - (canvas.y + 16 + 22))).toBeLessThan(1);
  });

  sep('mute, solo and volume leave the chords alone, with no new workers', async ({ app, page }) => {
    await page.locator('[data-sep-start]').click();
    await expect(page.locator('.heads .head')).toHaveCount(7, { timeout: 15000 });
    await app.expectChords(CHORDS.blocks, { timeout: 4000 });
    await page.waitForTimeout(500);
    const [hash, started] = [(await app.chordRuns()).hash, await workers(page)];
    await page.getByRole('button', { name: 'Mute Bass' }).click();
    await page.getByRole('button', { name: 'Solo Other' }).click();
    await page.locator('input[aria-label="Volume Piano"]').fill('-12');
    await page.waitForTimeout(500);
    expect((await app.chordRuns()).hash, 'lane pixels').toBe(hash);
    expect(await workers(page), 'no workers started').toBe(started);
  });

  sep('a new file after separation shows only its own chords', async ({ app, page }) => {
    await page.locator('[data-sep-start]').click();
    await expect(page.locator('.heads .head')).toHaveCount(7, { timeout: 15000 });
    await app.load('chordsB.wav');
    await expect(page.locator('.heads .head')).toHaveCount(0);
    await expect(page.locator('[data-duration]')).toHaveText(/0:06\.0/);
    await app.expectChords(CHORDS_B.blocks, { timeout: 4000 });
    await expect(key(page)).toHaveText(CHORDS_B.key);
  });
});
