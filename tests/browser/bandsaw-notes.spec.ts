import type { App } from './bandsaw-support.ts';
import { expect, MELODY, MELODY_AUTO, MELODY_B, sleep, test } from './bandsaw-support.ts';

// Note bars: the lane under the waveform in Manual and Auto mode (desktop projects; the touch cases live in
// bandsaw-touch.spec.ts). Bars are probed as canvas pixels in the bottom 22 CSS px (see `App.laneRuns`) and compared with a
// swatch painted in the page with the same CSS color. Nothing here plays audio, so WebKit runs too.
test.use({ viewport: { width: 1400, height: 900 } });
test.describe.configure({ timeout: 60_000 });

const melody = test.extend({ file: 'melody.wav' });
const noise = test.extend({ file: 'noise10.wav' });
const silent = test.extend({ file: 'silence10.wav' });
const auto = test.extend({ file: 'melodyAuto.wav' });
const bare = test.extend({ file: null });

const toggle = (app: App) => app.page.locator('[data-notes]');
const bpm = (app: App, value: number) => app.setField('[data-bpm]', value);
/** Waits long enough for a full analysis of a short file before asserting that nothing appears. */
const settle = () => sleep(2500);

// toggle and lane

// At 60 BPM a cell is 0.25 s: the last note is one cell and drops, and the D5 (played to 7.56 s) ends at 7.5 s.
const AT60 = MELODY.bars.slice(0, -1).map((b) => (b.midi === 74 ? { ...b, t1: 7.5 } : b));

test.describe('lane', () => {
  bare('the Notes toggle is disabled before a file loads', async ({ app }) => {
    await expect(toggle(app)).toBeDisabled();
    await expect(toggle(app)).toBeHidden();
  });

  melody('is hidden with tempo Off, and shown (on by default) with Manual', async ({ app, page }) => {
    await expect(toggle(app)).toBeHidden();
    expect(await app.laneShown()).toBe(false);
    expect((await app.laneRuns()).runs).toEqual([]);
    await app.mode('manual');
    await expect(toggle(app)).toBeVisible();
    await expect(toggle(app)).toBeEnabled();
    await expect(toggle(app)).toHaveAttribute('aria-pressed', 'true');
    await expect(toggle(app)).toHaveClass(/\bon\b/);
    await expect(page.locator('.view')).toHaveClass(/\bnotes\b/);
    expect(await app.laneShown()).toBe(true);
  });

  melody('Manual 120 BPM shows the melody as bars at the expected cells and colors, and nothing else', async ({ app }) => {
    await app.mode('manual');
    const ms = await app.expectBars(MELODY.bars, { timeout: 2500 }); // from enabling Manual
    console.log(`bars after ${ms} ms`);
    const { runs, width } = await app.laneRuns();
    for (const h of MELODY.hidden) {
      const [a, b] = [h.t0, h.t1].map((t) => Math.round((t / MELODY.seconds) * width));
      expect(runs.filter((r) => r.x1 > a! && r.x0 < b!), `a bar over the ${h.t0}-${h.t1} s note that must stay hidden`).toEqual([]);
    }
  });

  melody('changing A4 relabels the bars in place: same x ranges and colors, different label pixels', async ({ app }) => {
    await app.mode('manual');
    await app.expectBars(MELODY.bars);
    const before = (await app.laneRuns()).hash;
    await app.setField('[data-a4]', 445);
    await expect.poll(async () => (await app.laneRuns()).hash !== before, { message: 'lane relabelled', timeout: 1000 }).toBe(true);
    await app.expectBars(MELODY.bars, { timeout: 1000 });
    await app.setField('[data-a4]', 440);
    await expect.poll(async () => (await app.laneRuns()).hash, { message: 'back to the original labels', timeout: 1000 }).toBe(before);
  });
});

// grid changes

test.describe('grid', () => {
  melody('a new BPM re-segments: at 60 BPM the last note is one cell long and drops, the rest stay', async ({ app }) => {
    await app.mode('manual');
    await app.expectBars(MELODY.bars);
    await bpm(app, 60); // a cell is 0.25 s: every start is still on a cell line, but the last note is one cell
    await app.expectBars(AT60, { timeout: 1500 });
    await bpm(app, 120);
    await app.expectBars(MELODY.bars, { timeout: 1500 });
  });

  melody('moving the offset re-segments: bars snap to the moved cell lines, and moving back restores them', async ({ app }) => {
    await app.mode('manual');
    await app.expectBars(MELODY.bars);
    await app.setField('[data-offset]', 0.04); // starts now sit 40 ms before a cell line and snap forward
    const starts = async () => {
      const { runs, width } = await app.laneRuns();
      return runs.map((r) => (r.x0 / width) * MELODY.seconds);
    };
    // The first bars move 40 ms later; the D5 (played at 7.06 s) snaps 20 ms earlier instead.
    for (const t of [0.54, 1.04, 2.04, 7.04])
      await expect.poll(async () => (await starts()).some((s) => Math.abs(s - t) < 0.02), { message: `a bar from ${t} s`, timeout: 1500 }).toBe(true);
    expect((await starts()).some((s) => Math.abs(s - 0.5) < 0.02), 'no bar left at 0.5 s').toBe(false);
    expect(await app.laneShown(), 'the lane stays').toBe(true);
    await app.setField('[data-offset]', 0.125); // one cell later: the original cell lines
    await app.expectBars(MELODY.bars, { timeout: 1500 });
  });

  melody('tempo Off hides the lane (the view loses .notes and the bottom row is empty), and Manual brings it back', async ({ app, page }) => {
    await app.mode('manual');
    await app.expectBars(MELODY.bars);
    await app.mode('off');
    await expect(page.locator('.view')).not.toHaveClass(/\bnotes\b/);
    await expect(toggle(app)).toBeHidden();
    await expect.poll(async () => (await app.laneRuns()).runs.length, { message: 'no bars with tempo Off', timeout: 1000 }).toBe(0);
    await app.mode('manual');
    await app.expectBars(MELODY.bars, { timeout: 1500 });
  });

  melody('the Notes toggle hides the lane, and turning it on again restores the bars at once', async ({ app, page }) => {
    await app.mode('manual');
    await app.expectBars(MELODY.bars);
    await toggle(app).click();
    await expect(toggle(app)).toHaveAttribute('aria-pressed', 'false');
    expect(await app.notesOn()).toBe(false);
    await expect(page.locator('.view')).not.toHaveClass(/\bnotes\b/);
    await expect.poll(async () => (await app.laneRuns()).runs.length, { message: 'no bars with Notes off', timeout: 1000 }).toBe(0);
    await bpm(app, 60); // changed while hidden: the lane catches up when it comes back
    await toggle(app).click();
    await expect(page.locator('.view')).toHaveClass(/\bnotes\b/);
    await app.expectBars(AT60, { timeout: 600 }); // cached pitch track: no recomputation delay
  });
});

// new file

test.describe('files', () => {
  melody('a new file shows only its own bars, and the Notes setting and mode are kept', async ({ app, page }) => {
    await app.mode('manual');
    await app.expectBars(MELODY.bars);
    await toggle(app).click(); // Notes off, kept across the load
    await app.load('melodyB.wav');
    await expect(page.locator('[data-duration]')).toHaveText(/0:05\.0/);
    await expect(page.locator('[data-tempo-mode]')).toHaveValue('manual');
    expect(await app.notesOn(), 'Notes still off').toBe(false);
    expect(await app.laneShown()).toBe(false);
    await toggle(app).click();
    await app.expectBars(MELODY_B.bars, { timeout: 2500 });
    await app.load('melody.wav'); // and back: the first file's bars again, nothing left from the second
    await expect(page.locator('[data-duration]')).toHaveText(/0:10\.0/); // `load` returns once the canvas exists, which it already did
    await app.expectBars(MELODY.bars, { timeout: 2500 });
  });
});

// interactions

test.describe('interactions', () => {
  melody('a click in the lane seeks, a drag in it selects a loop, and hovering shows the bar\'s pitch', async ({ app, page }) => {
    await app.mode('manual');
    await app.expectBars(MELODY.bars);
    const tl = await app.timeline();
    const laneY = tl.t + tl.h - 11;
    await page.mouse.click(tl.x(5.55), laneY); // on the bass bar
    await app.until(async () => Math.abs((await app.pos()) - 5.55) < 0.1, 'seek to ~5.55 s from the lane');
    await app.drag(tl.x(2), laneY, tl.x(4), laneY); // snap Beat: 2 and 4 are beats
    const region = await app.region();
    expect(region, 'a loop from the lane drag').not.toBeNull();
    expect(Math.abs(region![0] - 2) + Math.abs(region![1] - 4), `region ${region}`).toBeLessThan(0.05);
    await page.mouse.move(tl.x(2.5), laneY);
    await app.until(async () => (await app.reading()).note.startsWith('C5'), 'the pitch readout follows the pointer over the lane');
  });

  melody('the playhead crossing the lane (after a seek in a rest) leaves the bars alone', async ({ app }) => {
    await app.mode('manual');
    await app.expectBars(MELODY.bars);
    await app.seek(3.25);
    await app.expectBars(MELODY.bars, { timeout: 1000 });
  });
});

// no notes

test.describe('no notes', () => {
  noise('noise shows no bars', async ({ app }) => {
    await app.mode('manual');
    await settle();
    expect(await app.laneShown()).toBe(true);
    expect((await app.laneRuns()).runs).toEqual([]);
  });

  silent('silence shows no bars', async ({ app }) => {
    await app.mode('manual');
    await settle();
    expect(await app.laneShown()).toBe(true);
    expect((await app.laneRuns()).runs).toEqual([]);
  });
});

// auto

test.describe('auto', () => {
  auto('Auto mode on a melody with an attack on every beat shows its notes', async ({ app, page }) => {
    await app.mode('auto');
    await expect(page.locator('[data-tempo-status]')).not.toHaveText('Analyzing…', { timeout: 20000 });
    await expect(page.locator('.view')).toHaveClass(/\bnotes\b/);
    const colors = await Promise.all(MELODY_AUTO.bars.map((b) => app.swatch(b.midi)));
    // The detected grid decides each bar's exact cells, so look at the middle of every note instead.
    await expect
      .poll(
        async () => {
          const { runs, width } = await app.laneRuns();
          const missing = MELODY_AUTO.bars.filter((b, i) => {
            const x = Math.round((((b.t0 + b.t1) / 2) / MELODY_AUTO.seconds) * width);
            const run = runs.find((r) => r.x0 <= x && x < r.x1);
            return !run || Math.max(...run.rgb.map((v, k) => Math.abs(v - colors[i]![k]!))) > 8;
          });
          return missing.map((b) => b.t0.toFixed(2)).join(' ');
        },
        { message: 'a bar of the right color at the middle of every note', timeout: 4000 },
      )
      .toBe('');
  });
});

// big file (opt in: E2E_BIG=1; generates a ~53 MB WAV on first use)

test.describe('big file', () => {
  bare('a 10-minute melody fills in the visible range within ~1 s of enabling Manual', async ({ app, page }) => {
    test.skip(!process.env.E2E_BIG, 'set E2E_BIG=1');
    test.setTimeout(180_000);
    await app.load('melody10min.wav');
    const tl = await app.timeline();
    await app.zoom(tl.l + 1, tl.y, 8, -1); // ~5 s around the start
    // Timed in the page (a rAF loop on one pixel row), so the probe's own cost doesn't count; starts just before the mode change.
    const watch = page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const t0 = performance.now();
          const c = document.querySelector('canvas')!;
          const ctx = c.getContext('2d', { willReadFrequently: true })!;
          const tick = () => {
            if (c.closest('.notes')) {
              const row = ctx.getImageData(0, c.height - 18 * (c.height / c.getBoundingClientRect().height), c.width, 1).data;
              let tinted = 0;
              for (let x = 0; x < c.width; x += 1) if (Math.max(row[x * 4]!, row[x * 4 + 1]!, row[x * 4 + 2]!) - Math.min(row[x * 4]!, row[x * 4 + 1]!, row[x * 4 + 2]!) >= 25) tinted += 1;
              if (tinted > 100) return resolve(performance.now() - t0);
            }
            if (performance.now() - t0 > 10_000) return resolve(-1);
            requestAnimationFrame(tick);
          };
          tick();
        }),
    );
    await app.mode('manual');
    const ms = await watch;
    console.log(`bars after ${Math.round(ms)} ms`);
    expect(ms, 'bars appeared').toBeGreaterThan(0);
    // Measured here: 0.2-0.26 s in Chromium, Firefox and WebKit (copy and transfer of the audio, then the view's chunks).
    expect(ms, `bars appeared after ${Math.round(ms)} ms`).toBeLessThan(1000);
    // Every bar in view is one of the melody's notes (where the zoom put the view start varies by browser).
    const colors = await Promise.all([...MELODY.bars, ...MELODY.hidden].map((b) => app.swatch(b.midi)));
    const known = (rgb: number[]) => colors.some((c) => rgb.every((v, k) => Math.abs(v - c[k]!) <= 8));
    await app.until(async () => {
      const { runs } = await app.laneRuns();
      return runs.length >= 3 && runs.every((r) => known(r.rgb));
    }, 'bars of the melody in view', 3000);
    expect(await app.duration()).toBeGreaterThan(599);
  });
});
