import type { Locator, Page } from '@playwright/test';
import type { App } from './bandsaw-support.ts';
import { audible, expect, MELODY_B, sleep, STEMS, test } from './bandsaw-support.ts';

test.use({ viewport: { width: 1280, height: 900 } });
test.describe.configure({ timeout: 60_000 });

type FakeMode = true | 'unsupported' | 'error';
/** `test` with the fake separator (see separate/fake.ts) and `bands.wav` (110 Hz + 3 kHz) loaded. */
const fake = (mode: FakeMode = true) =>
  test.extend<{ loaded: App }>({
    file: 'bands.wav',
    page: async ({ page }, use) => {
      await page.addInitScript((m) => ((window as unknown as { __bandsawFakeSeparator: FakeMode }).__bandsawFakeSeparator = m), mode);
      await use(page);
    },
    loaded: [async ({ app }, use) => use(app), { auto: true }], // opens the page and loads the file in every test, whether or not it asks for `app`
  });
const sep = fake();

const ESTIMATE = '~1 min 10 s on GPU · 285 MB download (once)';
const RULER = 16; // RULER_HEIGHT in waveform/render.ts

const bar = (page: Page) => page.locator('[data-separate]');
const heads = (page: Page) => page.locator('.heads .head');
const press = (page: Page, kind: 'Mute' | 'Solo', lane: string): Locator => page.getByRole('button', { name: `${kind} ${lane}` });

async function separate(page: Page, lanes = 7): Promise<void> {
  await page.locator('[data-sep-start]').click();
  await expect(heads(page), 'lanes after separation').toHaveCount(lanes, { timeout: 15000 });
}

/** The canvas and the number of lanes, for the vertical extent of lane `i` (CSS px, page coordinates). */
async function laneRows(page: Page, i: number): Promise<{ y0: number; y1: number; x0: number; x1: number }> {
  const box = (await page.locator('.wave canvas').boundingBox())!;
  const n = await heads(page).count();
  const h = (box.height - RULER) / n;
  return { y0: box.y + RULER + i * h, y1: box.y + RULER + (i + 1) * h, x0: box.x, x1: box.x + box.width };
}

/** Total brightness above the background over lane `i`'s pixels: a dimmed waveform has a fraction of it. */
async function ink(page: Page, i: number): Promise<number> {
  const rows = await laneRows(page, i);
  await page.mouse.move(rows.x0 + 5, rows.y1 + 400); // off the canvas: no cursor line
  return page.evaluate(async ([top, bottom]) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const c = document.querySelector('canvas')!;
    const r = c.getBoundingClientRect();
    const k = c.height / r.height;
    const d = c.getContext('2d')!.getImageData(Math.round(8 * k), Math.round((top - r.top + 2) * k), c.width - Math.round(16 * k), Math.round((bottom - top - 4) * k)).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += Math.max(0, d[i]! + d[i + 1]! + d[i + 2]! - 66);
    return sum;
  }, [rows.y0, rows.y1] as const);
}

/** Pixel colors of the canvas at CSS-px x within the page, down each lane's middle row (y). */
const pixel = (page: Page, x: number, y: number): Promise<[number, number, number]> =>
  page.evaluate(
    async ([px, py]) => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const c = document.querySelector('canvas')!;
      const r = c.getBoundingClientRect();
      const k = c.width / r.width;
      const d = c.getContext('2d')!.getImageData(Math.round((px - r.left) * k), Math.round((py - r.top) * k), 1, 1).data;
      return [d[0]!, d[1]!, d[2]!] as [number, number, number];
    },
    [x, y] as const,
  );

const hz = async (app: App): Promise<number> => parseFloat((await app.reading()).hz);

sep.describe('offer', () => {
  sep('appears after load with the estimate and a model choice', async ({ page }) => {
    await expect(bar(page)).toBeVisible();
    await expect(page.locator('[data-sep-estimate]')).toHaveText(ESTIMATE);
    const options = await page.locator('[data-sep-model] option').allTextContents();
    expect(options).toEqual(['6 stems (285 MB)', '4 stems (181 MB)']);
    await expect(page.locator('[data-sep-model]')).toHaveValue('htdemucs_6s');
    await expect(page.locator('[data-sep-start]')).toBeEnabled();
    await expect(page.locator('[data-separate-open]')).toBeEnabled();
    await expect(heads(page)).toHaveCount(0);
  });

  sep('remembers the model choice and updates the estimate', async ({ page, app }) => {
    await page.locator('[data-sep-model]').selectOption('htdemucs');
    await expect(page.locator('[data-sep-estimate]')).toHaveText('~1 min 10 s on GPU · 181 MB download (once)');
    expect(await page.evaluate(() => localStorage.getItem('bandsaw.separation.model.v1'))).toBe('htdemucs');
    await page.reload();
    await expect(page.locator('[data-open]')).toBeEnabled({ timeout: 15000 });
    await app.load('bands.wav');
    await expect(page.locator('[data-sep-model]')).toHaveValue('htdemucs');
  });

  sep('"Not now" hides the bar and "Separate…" reopens it', async ({ page }) => {
    await page.locator('[data-sep-dismiss]').click();
    await expect(bar(page)).toBeHidden();
    await expect(page.locator('[data-separate-open]')).toBeEnabled();
    await page.locator('[data-separate-open]').click();
    await expect(bar(page)).toBeVisible();
    await expect(page.locator('[data-sep-estimate]')).toHaveText(ESTIMATE);
  });

  fake('unsupported')('without a backend, shows the reason and no Separate button', async ({ page }) => {
    await expect(bar(page)).toBeVisible();
    await expect(page.locator('[data-sep-estimate]')).toHaveText('No WebGPU or WebAssembly here.');
    await expect(page.locator('[data-sep-start]')).toBeHidden();
    await expect(page.locator('[data-sep-model]')).toBeHidden();
    await expect(page.locator('[data-sep-dismiss]')).toBeVisible();
  });
});

sep.describe('running', () => {
  sep('shows progress, then a lane per stem with headers', async ({ page }) => {
    await page.locator('[data-sep-start]').click();
    await expect(page.locator('[data-sep-phase]')).toHaveText(/Downloading model \d+%|Preparing on GPU…|Separating \d+%/);
    await expect(page.locator('[data-sep-progress]')).toBeVisible();
    await expect(page.locator('[data-sep-cancel]')).toBeVisible();
    await expect(page.locator('[data-sep-start]')).toBeHidden();
    await expect(page.locator('[data-sep-phase]')).toHaveText(/Separating \d+% · ~[\d.]+ s left/);
    await expect(heads(page)).toHaveCount(7, { timeout: 15000 });
    expect(await heads(page).locator('.name').allTextContents()).toEqual(['Mix', 'Drums', 'Bass', 'Other', 'Vocals', 'Guitar', 'Piano']);
    await expect(bar(page)).toBeHidden();
    await expect(page.locator('[data-separate-open]')).toBeEnabled();
    // Defaults: Mix muted, stems not, nothing soloed.
    expect(await page.locator('.heads .mute').evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-pressed')))).toEqual(['true', 'false', 'false', 'false', 'false', 'false', 'false']);
    expect(await page.locator('.heads .solo').evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-pressed')))).toEqual(Array(7).fill('false'));
  });

  sep('4 stems make 5 lanes', async ({ page }) => {
    await page.locator('[data-sep-model]').selectOption('htdemucs');
    await separate(page, 5);
    expect(await heads(page).locator('.name').allTextContents()).toEqual(['Mix', 'Drums', 'Bass', 'Other', 'Vocals']);
  });

  sep('Cancel returns to the offer without lanes', async ({ page }) => {
    await page.locator('[data-sep-start]').click();
    await expect(page.locator('[data-sep-phase]')).toHaveText(/Separating/);
    await page.locator('[data-sep-cancel]').click();
    await expect(page.locator('[data-sep-start]')).toBeVisible();
    await expect(page.locator('[data-sep-start]')).toBeEnabled();
    await expect(page.locator('[data-sep-phase]')).toBeHidden();
    await page.waitForTimeout(1500); // longer than the rest of the run
    await expect(heads(page)).toHaveCount(0);
    await expect(page.locator('.error')).toHaveCount(0);
  });

  sep('a new separation replaces the stems', async ({ page }) => {
    await separate(page, 7);
    await page.locator('[data-separate-open]').click();
    await page.locator('[data-sep-model]').selectOption('htdemucs');
    await separate(page, 5);
  });

  fake('error')('a failure shows in the error box and re-offers', async ({ page, app }) => {
    await page.locator('[data-sep-start]').click();
    await expect(page.locator('.error')).toContainText('The separation model failed to run');
    await expect(page.locator('[data-sep-start]')).toBeEnabled();
    await expect(heads(page)).toHaveCount(0);
    app.errors.length = 0;
  });

  sep('loading another file aborts a running separation and removes the lanes', async ({ page, app }) => {
    await page.locator('[data-sep-start]').click();
    await expect(page.locator('[data-sep-phase]')).toHaveText(/Separating/);
    await app.load('melodyB.wav');
    await page.waitForTimeout(1500);
    await expect(heads(page)).toHaveCount(0);
    await expect(bar(page)).toBeVisible();
    await expect(page.locator('[data-sep-start]')).toBeEnabled();

    await separate(page, 7);
    await app.load('melody.wav');
    await expect(heads(page)).toHaveCount(0);
    await expect(page.locator('[data-sep-start]')).toBeVisible();
    expect(await app.text('.file')).toBe('melody.wav');
  });
});

// Touch-class devices (no fine hover pointer) are never offered separation.
fake().describe('touch devices', () => {
  test.use({ isMobile: true, hasTouch: true });
  fake()('see no offer and no Separate… button', async ({ page, browserName }) => {
    test.skip(browserName === 'firefox', 'Firefox has no mobile emulation');
    expect(await page.evaluate(() => matchMedia('(hover: hover) and (pointer: fine)').matches)).toBe(false);
    await expect(bar(page)).toBeHidden();
    await expect(page.locator('[data-separate-open]')).toBeHidden();
  });
});

sep.describe('lanes', () => {
  sep.beforeEach(async ({ page }) => separate(page));

  sep('stack under one ruler, at least 48 px tall, aligned with their headers', async ({ page }) => {
    const box = (await page.locator('.wave canvas').boundingBox())!;
    const boxes = await heads(page).evaluateAll((hs) => hs.map((h) => h.getBoundingClientRect().toJSON()));
    expect(boxes).toHaveLength(7);
    for (const [i, b] of boxes.entries()) {
      expect(b.height, `lane ${i} height`).toBeGreaterThanOrEqual(48);
      expect(Math.abs(b.top - (box.y + RULER + (i * (box.height - RULER)) / 7)), `lane ${i} top`).toBeLessThan(1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no horizontal overflow').toBe(true);
    await expect(page.locator('.wave canvas')).toHaveCount(1);
  });

  sep('M and S toggle aria-pressed, by click and by keyboard', async ({ page }) => {
    const mute = press(page, 'Mute', 'Bass');
    await expect(mute).toHaveAttribute('aria-pressed', 'false');
    await mute.click();
    await expect(mute).toHaveAttribute('aria-pressed', 'true');
    await mute.focus();
    await page.keyboard.press('Enter');
    await expect(mute).toHaveAttribute('aria-pressed', 'false');
    await expect(mute).toBeFocused(); // toggling keeps focus for keyboard users
    const solo = press(page, 'Solo', 'Drums');
    await solo.focus();
    await page.keyboard.press('Enter');
    await expect(solo).toHaveAttribute('aria-pressed', 'true');
  });

  sep('a muted lane is drawn dimmed', async ({ page }) => {
    const bright = await ink(page, 2); // Bass
    expect(bright).toBeGreaterThan(0);
    await press(page, 'Mute', 'Bass').click();
    await expect.poll(() => ink(page, 2), { message: 'dimmed lane ink' }).toBeLessThan(bright * 0.5);
    await press(page, 'Mute', 'Bass').click();
    await expect.poll(() => ink(page, 2), { message: 'restored lane ink' }).toBeGreaterThan(bright * 0.9);
    // Solo dims every other lane, including stems that are not muted.
    await press(page, 'Solo', 'Guitar').click();
    await expect.poll(() => ink(page, 2), { message: 'lane dimmed by another lane\'s solo' }).toBeLessThan(bright * 0.5);
  });

  sep('mute and solo change what is heard, and the readout follows', async ({ page, app, browserName }) => {
    audible(browserName);
    await app.space();
    await app.until(async () => (await app.peak()) > 0.2, 'all stems audible (Mix muted)');
    await press(page, 'Solo', 'Bass').click();
    await app.until(async () => Math.abs((await app.freq()) - 110) < 6, 'output is the 110 Hz stem');
    await app.until(async () => Math.abs((await hz(app)) - 110) < 6, 'readout follows the audible stem');
    await press(page, 'Solo', 'Bass').click();
    await press(page, 'Solo', 'Guitar').click();
    await app.until(async () => Math.abs((await app.freq()) - 3000) < 100, 'output is the 3 kHz stem');
    await app.until(async () => Math.abs((await hz(app)) - 3000) < 150, 'readout follows the 3 kHz stem');
    await press(page, 'Solo', 'Guitar').click();
    for (const lane of ['Drums', 'Bass', 'Other', 'Vocals', 'Guitar', 'Piano']) await press(page, 'Mute', lane).click();
    await app.until(async () => (await app.peak()) < 0.01, 'silence with everything muted');
    await press(page, 'Mute', 'Mix').click(); // the original mix alone
    await app.until(async () => (await app.peak()) > 0.2, 'the Mix track plays');
    expect(await app.pos()).toBeGreaterThan(0);
  });

  sep('the playhead and loop region cross every lane, and clicking any lane seeks', async ({ page, app }) => {
    const { x } = await app.timeline();
    const last = await laneRows(page, 6);
    await page.mouse.click(x(5), (last.y0 + last.y1) / 2); // bottom lane
    await app.until(async () => Math.abs((await app.pos()) - 5) < 0.1, 'seek from the last lane');
    const first = await laneRows(page, 0);
    await app.drag(x(2), (first.y0 + first.y1) / 2, x(6), (first.y0 + first.y1) / 2); // loop from the top lane
    await app.until(async () => !!(await app.region()), 'loop region');
    const [a] = (await app.region())!;
    await page.mouse.move(x(5), last.y1 + 400);
    for (const i of [0, 3, 6]) {
      const r = await laneRows(page, i);
      const y = r.y0 + 4;
      const [pr, pg, pb] = await pixel(page, x(5), y);
      expect(Math.min(pr, pg, pb), `playhead in lane ${i}`).toBeGreaterThan(200);
      const [mr, , mb] = await pixel(page, x(a), y);
      expect(mr - mb, `loop marker in lane ${i}`).toBeGreaterThan(60);
    }
  });
});

// Per-lane volume: a slider beside M and S, -∞ to +6 dB. Bass (110 Hz) and Guitar (3 kHz) are the audible stems of bands.wav.
const slider = (page: Page, lane: string): Locator => page.getByRole('slider', { name: `Volume ${lane}` });
const setDb = (page: Page, lane: string, db: number) => slider(page, lane).fill(String(db));

sep.describe('volume', () => {
  sep.beforeEach(async ({ page }) => separate(page));

  sep('every lane, the Mix included, has a slider at 0 dB with its value in the title and aria-valuetext', async ({ page }) => {
    await expect(page.locator('.heads .vol')).toHaveCount(7);
    for (const lane of LANES) {
      const s = slider(page, lane);
      await expect(s).toHaveValue('0');
      await expect(s).toHaveAttribute('min', '-60');
      await expect(s).toHaveAttribute('max', '6');
      await expect(s).toHaveAttribute('title', '0.0 dB');
      await expect(s).toHaveAttribute('aria-valuetext', '0.0 dB');
    }
    // Next to M and S, in the lane's header.
    const [m, v] = await Promise.all([press(page, 'Mute', 'Bass').boundingBox(), slider(page, 'Bass').boundingBox()]);
    expect(Math.abs(m!.y + m!.height / 2 - (v!.y + v!.height / 2)), 'same row as M and S').toBeLessThan(m!.height);
    expect(v!.x).toBeGreaterThan(m!.x);
  });

  sep('shows the value, steps by keyboard, and double-click resets', async ({ page }) => {
    const s = slider(page, 'Bass');
    await setDb(page, 'Bass', -6);
    await expect(s).toHaveAttribute('title', '−6.0 dB');
    await expect(s).toHaveAttribute('aria-valuetext', '−6.0 dB');
    await setDb(page, 'Bass', 6);
    await expect(s).toHaveAttribute('title', '+6.0 dB');
    await s.focus();
    await page.keyboard.press('ArrowLeft');
    await expect(s).toHaveAttribute('aria-valuetext', '+5.5 dB');
    await setDb(page, 'Bass', -60);
    await expect(s).toHaveAttribute('aria-valuetext', '−∞ dB');
    await expect(slider(page, 'Drums'), 'other lanes are untouched').toHaveValue('0');
    await s.dblclick();
    await expect(s).toHaveValue('0');
    await expect(s).toHaveAttribute('aria-valuetext', '0.0 dB');
  });

  sep('scales what is heard, combines with mute and solo, and silences at −∞', async ({ page, app, browserName }) => {
    audible(browserName);
    await app.space();
    await press(page, 'Solo', 'Bass').click();
    await app.until(async () => (await app.peak()) > 0.2, 'Bass at 0 dB');
    await sleep(200); // let the other stems' fade-out pass: a 3 kHz remnant would inflate the 0 dB reference
    const full = await app.peakOver(300);
    await setDb(page, 'Bass', -20);
    await sleep(150); // the level glides over ~10 ms
    const quiet = await app.peakOver(300);
    expect(quiet / full, `-20 dB: ${quiet} vs ${full}`).toBeGreaterThan(0.07);
    expect(quiet / full).toBeLessThan(0.14);
    await setDb(page, 'Bass', 6);
    await sleep(150);
    expect((await app.peakOver(300)) / full, '+6 dB').toBeGreaterThan(1.85);
    await setDb(page, 'Bass', -60);
    await app.until(async () => (await app.peak()) < 0.005, 'silent at −∞');
    await setDb(page, 'Bass', 0);
    await app.until(async () => (await app.peak()) > 0.2, 'back at 0 dB');
    await press(page, 'Solo', 'Bass').click(); // no solo: Bass and Guitar play (Mix is muted)
    await press(page, 'Mute', 'Bass').click();
    await setDb(page, 'Bass', -3);
    await sleep(150);
    await app.until(async () => (await app.freq()) > 2000, 'a muted lane stays silent whatever its volume: only the 3 kHz stem plays');
  });

  sep('the readout and scrub source follow the mix by volume', async ({ page, app }) => {
    // Mix is muted, so Bass (110 Hz) and Guitar (3 kHz) are the audible stems; with one at -∞ the readout follows the other.
    await app.until(async () => Math.abs((await hz(app)) - 110) < 6 || Math.abs((await hz(app)) - 3000) < 150, 'readout on a stem');
    await setDb(page, 'Bass', -60);
    await app.until(async () => Math.abs((await hz(app)) - 3000) < 150, 'readout follows the Guitar stem once Bass is −∞');
    await setDb(page, 'Bass', 0);
    await setDb(page, 'Guitar', -60);
    await app.until(async () => Math.abs((await hz(app)) - 110) < 6, 'readout follows the Bass stem once Guitar is −∞');
  });

  sep('resets with a new separation', async ({ page, app, browserName }) => {
    await setDb(page, 'Bass', -10);
    await setDb(page, 'Mix', 3);
    await page.locator('[data-separate-open]').click();
    await separate(page, 7);
    for (const lane of LANES) await expect(slider(page, lane)).toHaveValue('0');
    if (browserName !== 'webkit') {
      await app.space();
      await press(page, 'Solo', 'Bass').click();
      await app.until(async () => (await app.peak()) > 0.2, 'Bass back at 0 dB');
    }
  });

  sep('keeps the header inside the lane at 1024 px: name, M, S and the slider all fit, with no page overflow', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 800 });
    const fits = await heads(page).evaluateAll((hs) =>
      hs.map((h) => {
        const r = h.getBoundingClientRect();
        return [...h.children].every((c) => c.getBoundingClientRect().right <= r.right + 0.5 && c.getBoundingClientRect().left >= r.left - 0.5) && (h.querySelector('.name') as HTMLElement).clientWidth > 30;
      }),
    );
    expect(fits).toEqual(Array(7).fill(true));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});

// Note bars: one strip under each stem's waveform, except Drums, and none under the Mix. The fake stems (stems.wav) hold a bass
// melody in Bass and a lead in Other; the strips of Vocals, Guitar and Piano stay empty.
const LANES = ['Mix', 'Drums', 'Bass', 'Other', 'Vocals', 'Guitar', 'Piano'];
const [BASS, OTHER] = [2, 3];
const NOTE = 22; // NOTE_LANE in waveform/render.ts
const CHORD = 22; // CHORD_LANE: under the ruler once there is a grid
const strips = (page: Page) => heads(page).evaluateAll((hs) => hs.map((h) => h.classList.contains('noted')));
const WITH_STRIP = [false, false, true, true, true, true, true];
/** Counts `new Worker(...)` calls from page load on. */
const countWorkers = (page: Page) =>
  page.addInitScript(() => {
    const w = window as unknown as { __workers: number };
    w.__workers = 0;
    const Original = window.Worker;
    window.Worker = class extends Original {
      constructor(...args: ConstructorParameters<typeof Worker>) {
        super(...args);
        w.__workers += 1;
      }
    };
  });
const stemNotes = sep.extend({
  file: 'stems.wav',
  page: async ({ page }, use) => {
    await countWorkers(page);
    await use(page);
  },
});
const workers = (page: Page) => page.evaluate(() => (window as unknown as { __workers: number }).__workers);

stemNotes.describe('note bars', () => {
  stemNotes.beforeEach(async ({ page, app }) => {
    await app.mode('manual');
    await separate(page);
  });

  stemNotes('strips sit under Bass, Other, Vocals, Guitar and Piano only, and each shows its own stem\'s notes', async ({ page, app }) => {
    expect(await strips(page)).toEqual(WITH_STRIP);
    await expect(page.locator('.view')).toHaveClass(/\bnotes\b/);
    const ms = await app.expectBars(STEMS.bass, { lane: BASS, timeout: 2500 });
    console.log(`stem bars after ${ms} ms`);
    await app.expectBars(STEMS.lead, { lane: OTHER });
    for (const lane of [4, 5, 6]) expect((await app.laneRuns(lane)).runs, `bars in ${LANES[lane]}`).toEqual([]);
  });

  stemNotes('lanes with a strip are NOTE_LANE taller and stay aligned with their headers, waveforms at least 48 px', async ({ page }) => {
    const box = (await page.locator('.wave canvas').boundingBox())!;
    const boxes = await heads(page).evaluateAll((hs) => hs.map((h) => h.getBoundingClientRect().toJSON()));
    const wave = (box.height - RULER - CHORD - NOTE * 5) / 7; // every waveform is the same height
    expect(wave).toBeGreaterThanOrEqual(48);
    let top = box.y + RULER + CHORD;
    for (const [i, b] of boxes.entries()) {
      const height = wave + (WITH_STRIP[i] ? NOTE : 0);
      expect(Math.abs(b.top - top), `${LANES[i]} top`).toBeLessThan(1);
      expect(Math.abs(b.height - height), `${LANES[i]} height`).toBeLessThan(1);
      if (i > 0) {
        // The divider drawn at the lane's top.
        const rows = await Promise.all([-1, 0, 1].map((d) => pixel(page, box.x + box.width - 3, b.top + d)));
        expect(rows.some(([r, g, bl]) => Math.abs(r - 0x26) < 6 && Math.abs(g - 0x2b) < 6 && Math.abs(bl - 0x35) < 6), `divider above ${LANES[i]}`).toBe(true);
      }
      top += height;
    }
    expect(Math.abs(top - (box.y + box.height)), 'lanes fill the canvas').toBeLessThan(1);
  });

  stemNotes('Notes off and tempo Off hide every strip and give the height back; turning them on restores the bars', async ({ page, app }) => {
    await app.expectBars(STEMS.bass, { lane: BASS });
    const heights = () => heads(page).evaluateAll((hs) => hs.map((h) => Math.round(h.getBoundingClientRect().height)));
    const [before] = await heights();
    const cases = [
      { off: () => page.locator('[data-notes]').click(), on: () => page.locator('[data-notes]').click() },
      { off: () => app.mode('off'), on: () => app.mode('manual') },
    ];
    for (const { off, on } of cases) {
      await off();
      await expect(page.locator('.view')).not.toHaveClass(/\bnotes\b/);
      expect(await strips(page)).toEqual(Array(7).fill(false));
      const after = await heights();
      expect(new Set(after).size, 'equal lanes without strips').toBe(1);
      expect(after[0], 'a lane without a strip is shorter than the Mix lane was with one').not.toBe(before);
      for (const lane of [BASS, OTHER]) await expect.poll(async () => (await app.laneRuns(lane)).runs.length, { message: `no bars in ${LANES[lane]}`, timeout: 1000 }).toBe(0);
      await on();
      await expect.poll(() => strips(page)).toEqual(WITH_STRIP);
      await app.expectBars(STEMS.bass, { lane: BASS, timeout: 1500 });
      await app.expectBars(STEMS.lead, { lane: OTHER, timeout: 1500 });
    }
  });

  stemNotes('a grid change re-segments every stem, and A4 only relabels', async ({ app }) => {
    await app.expectBars(STEMS.bass, { lane: BASS });
    await app.expectBars(STEMS.lead, { lane: OTHER });
    const before = (await app.laneRuns(BASS)).hash;
    await app.setField('[data-a4]', 445);
    await expect.poll(async () => (await app.laneRuns(BASS)).hash !== before, { message: 'Bass relabelled', timeout: 1000 }).toBe(true);
    await app.expectBars(STEMS.bass, { lane: BASS, timeout: 1000 });
    await app.expectBars(STEMS.lead, { lane: OTHER, timeout: 1000 });
    await app.setField('[data-a4]', 440);
    await app.expectBars(STEMS.bass, { lane: BASS, timeout: 1000 });
    const [bass, other] = await Promise.all([app.laneRuns(BASS), app.laneRuns(OTHER)]);
    await app.setField('[data-offset]', 0.0625); // half a cell: every note snaps to a moved cell line
    for (const [lane, was] of [[BASS, bass], [OTHER, other]] as const) {
      await expect.poll(async () => (await app.laneRuns(lane)).hash !== was.hash, { message: `lane ${lane} re-segmented`, timeout: 1500 }).toBe(true);
      expect((await app.laneRuns(lane)).runs.length, `bars left in lane ${lane}`).toBeGreaterThan(0);
    }
    await app.setField('[data-offset]', 0);
    await app.expectBars(STEMS.bass, { lane: BASS, timeout: 1500 });
    await app.expectBars(STEMS.lead, { lane: OTHER, timeout: 1500 });
  });

  stemNotes('mute and solo leave every stem\'s bars alone (no re-tracking) and dim the strips of inaudible lanes', async ({ page, app }) => {
    const settled = async () => {
      const [bass, other] = await Promise.all([app.laneRuns(BASS), app.laneRuns(OTHER)]);
      return { bass, other, spans: [bass, other].map((l) => l.runs.flatMap((r) => [r.x0, r.x1])) };
    };
    await app.expectBars(STEMS.bass, { lane: BASS });
    await app.expectBars(STEMS.lead, { lane: OTHER });
    const bright = (await settled());
    const light = (run: { rgb: number[] }) => run.rgb.reduce((a, b) => a + b, 0);
    const started = await workers(page);
    await press(page, 'Mute', 'Bass').click();
    await press(page, 'Solo', 'Other').click();
    await page.waitForTimeout(500); // past the 80 ms the analysis waits, and several tracker updates
    const after = await settled();
    for (const [i, span] of after.spans.entries()) {
      expect(span.length, `bars in lane ${i}`).toBe(bright.spans[i]!.length);
      span.forEach((x, k) => expect(Math.abs(x - bright.spans[i]![k]!), `bar edge ${k} of lane ${i}`).toBeLessThanOrEqual(2)); // antialiasing differs when dimmed
    }
    expect(light(after.bass.runs[0]!), 'the muted Bass strip is dimmed').toBeLessThan(light(bright.bass.runs[0]!) * 0.6);
    expect(light(after.other.runs[0]!), 'the soloed Other strip is not').toBeGreaterThan(light(bright.other.runs[0]!) * 0.9);
    await press(page, 'Solo', 'Other').click();
    await press(page, 'Mute', 'Bass').click();
    await page.waitForTimeout(300);
    await app.expectBars(STEMS.bass, { lane: BASS, timeout: 1000 });
    expect(await workers(page), 'no analysis workers started by mute and solo').toBe(started);
  });

  stemNotes('a new file disposes the stems\' trackers and shows only its own bars', async ({ page, app }) => {
    await app.expectBars(STEMS.bass, { lane: BASS });
    await app.load('melodyB.wav');
    await expect(heads(page)).toHaveCount(0);
    await app.expectBars(MELODY_B.bars, { timeout: 2500 });
  });
});

stemNotes.describe('note bars: workers', () => {
  stemNotes('one tracker per noted stem, and one for the chords: six workers for six stems, none for the Mix or Drums', async ({ page, app }) => {
    await app.mode('manual');
    await expect(page.locator('.view')).toHaveClass(/\bnotes\b/); // the Mix's strip, and its tracker
    await app.until(async () => (await workers(page)) > 0, 'workers started');
    await page.waitForTimeout(500);
    const before = await workers(page);
    await separate(page);
    await app.expectBars(STEMS.bass, { lane: BASS, timeout: 2500 });
    expect((await workers(page)) - before).toBe(6); // five stems' notes and the chord lane's stem sum
  });
});

test.describe('mute/solo fades', () => {
  test('smooth level steps on the audio thread, with no jumps or overshoot, even when toggled mid-fade', async ({ page }) => {
    await page.goto('/bandsaw/');
    // A constant 1 through the gain renders its level curve; the target steps like setTrackGains does, once mid-fade.
    const curve = await page.evaluate(async () => {
      const { smoothedGain } = (await import('/bandsaw/src/bandsaw/audio/playback.ts' as string)) as typeof import('../../src/bandsaw/audio/playback.ts');
      const sr = 48000;
      const ctx = new OfflineAudioContext(1, sr / 2, sr);
      const one = ctx.createConstantSource();
      const { gain, level } = smoothedGain(ctx, 1);
      one.connect(gain).connect(ctx.destination);
      one.start();
      [0.1, 0.104, 0.2, 0.3, 0.301].forEach((t, i) => level.offset.setValueAtTime(i % 2 ? 1 : 0, t));
      const out = (await ctx.startRendering()).getChannelData(0);
      let step = 0;
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = sr * 0.05; i < out.length; i++) {
        step = Math.max(step, Math.abs(out[i] - out[i - 1]));
        lo = Math.min(lo, out[i]);
        hi = Math.max(hi, out[i]);
      }
      return { step, lo, hi, settled: out[Math.round(sr * 0.099)], end: out[out.length - 1] };
    });
    expect(curve.settled, 'level before the first toggle').toBeCloseTo(1, 4);
    expect(curve.step, 'largest per-sample level step').toBeLessThan(0.006); // a ~10 ms S-curve peaks near 0.0045/sample
    expect(curve.lo, 'no undershoot').toBeGreaterThanOrEqual(-1e-6);
    expect(curve.hi, 'no overshoot').toBeLessThanOrEqual(1 + 1e-6);
    expect(curve.end, 'final level after five toggles').toBeCloseTo(0, 4);
  });
});
