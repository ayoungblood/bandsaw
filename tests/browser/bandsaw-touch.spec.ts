import { join } from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';
import type { App } from './bandsaw-support.ts';
import { argmax, audible, expect, MELODY, sleep, test } from './bandsaw-support.ts';
import { hzToX } from '../../src/bandsaw/spectrum/axis.ts';

// Runs only under the mobile projects (see `playwright.config.ts`). Playwright's `touchscreen` can only tap, so
// gestures go through CDP `Input.dispatchTouchEvent` on Chromium and synthetic touch `PointerEvent`s on WebKit
// (which has no touch injection; the app's handlers listen for pointer events, so they see the same thing).
test.use({ viewport: { width: 375, height: 740 } });
test.describe.configure({ timeout: 60_000 });

type Point = readonly [number, number];

interface Touch {
  /** Puts fingers down; finger `i` of later calls is `points[i]`. */
  start(points: Point[]): Promise<void>;
  move(points: Point[]): Promise<void>;
  end(): Promise<void>;
  tap(point: Point): Promise<void>;
  /** Moves one finger in `steps` increments. */
  swipe(from: Point, to: Point, steps?: number): Promise<void>;
}

async function createTouch(page: Page, context: BrowserContext, browserName: string): Promise<Touch> {
  let down = 0;
  let send: (type: 'start' | 'move' | 'end', points: Point[]) => Promise<void>;
  if (browserName === 'chromium') {
    const cdp = await context.newCDPSession(page);
    const types = { start: 'touchStart', move: 'touchMove', end: 'touchEnd' } as const;
    send = async (type, points) => {
      await cdp.send('Input.dispatchTouchEvent', { type: types[type], touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
    };
  } else {
    const last: Point[] = [];
    send = async (type, points) => {
      const events = type === 'end' ? last.splice(0).map((p, i) => [i, p] as const) : points.map((p, i) => [i, p] as const);
      for (const [id, [x, y]] of events) {
        if (type !== 'end') last[id] = [x, y];
        await page.evaluate(([type, id, x, y]) => {
          const name = { start: 'pointerdown', move: 'pointermove', end: 'pointerup' }[type];
          const init = { pointerId: id + 1, pointerType: 'touch', isPrimary: id === 0, clientX: x, clientY: y, button: 0, bubbles: true, cancelable: true };
          document.querySelector('canvas')!.dispatchEvent(new PointerEvent(name!, init));
        }, [type, id, x, y] as const);
      }
    };
  }
  const touch: Touch = {
    async start(points) {
      down = points.length;
      await send('start', points);
    },
    async move(points) {
      await send('move', points);
    },
    async end() {
      if (down) await send('end', []);
      down = 0;
    },
    async tap(point) {
      await touch.start([point]);
      await sleep(50);
      await touch.end();
    },
    async swipe([x1, y1], [x2, y2], steps = 10) {
      await touch.start([[x1, y1]]);
      for (let i = 1; i <= steps; i += 1) {
        await touch.move([[x1 + ((x2 - x1) * i) / steps, y1 + ((y2 - y1) * i) / steps]]);
        await sleep(16);
      }
      await touch.end();
    },
  };
  return touch;
}

const overflow = (page: Page): Promise<number> => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Canvas geometry plus a finger tap that returns where the playhead landed. */
async function setup(app: App, touch: Touch) {
  const box = (await app.page.locator('.wave canvas').boundingBox())!;
  const y = box.y + box.height / 2;
  const x = (fraction: number) => box.x + box.width * fraction;
  const tapTime = async (px: number): Promise<number> => {
    await touch.tap([px, y]);
    await sleep(100);
    return app.pos();
  };
  return { box, y, x, tapTime };
}

const near = (actual: number, expected: number, tolerance: number, what: string): void => {
  expect(Math.abs(actual - expected), `${what}: ${actual} not within ${tolerance} of ${expected}`).toBeLessThanOrEqual(tolerance);
};

const touchTest = test.extend<{ touch: Touch }>({
  touch: async ({ page, context, browserName }, use) => {
    const touch = await createTouch(page, context, browserName);
    await use(touch);
    await touch.end();
  },
});
const gap = touchTest.extend({ file: 'silence_then_tone.wav' });

test.describe('touch', () => {
  touchTest('a tap seeks', async ({ app, touch }) => {
    const { x, tapTime } = await setup(app, touch);
    expect(Math.abs((await tapTime(x(0.25))) - 2.5)).toBeLessThan(0.1);
    expect(await app.playLabel()).toBe('Play');
  });

  touchTest('Set A and Set B mark the playhead', async ({ app, page, touch }) => {
    const { x, tapTime } = await setup(app, touch);
    await tapTime(x(0.25));
    await page.locator('[data-set="a"]').tap();
    await tapTime(x(0.75));
    await page.locator('[data-set="b"]').tap();
    expect(await app.loopText()).toMatch(/^A 0:02\.\d+ – B 0:07\.\d+$/);
    await page.locator('[data-clear]').tap();
    expect(await app.loopText()).toBe('no region');
  });

  touchTest('dragging a marker moves it', async ({ app, page, touch }) => {
    const { x, y, tapTime } = await setup(app, touch);
    await tapTime(x(0.25));
    await page.locator('[data-set="a"]').tap();
    await tapTime(x(0.75));
    await page.locator('[data-set="b"]').tap();
    const { w, d } = await app.timeline();
    // The touch target is 44 px wide, so a finger 15 px off the line still grabs it.
    await touch.swipe([x(0.75) + 15, y], [x(0.75) + 65, y], 5);
    const b = parseFloat((await app.loopText()).split('B 0:')[1]!);
    expect(b, `B ${b}`).toBeGreaterThan(7.5 + (40 / w) * d);
    expect(await app.loopText()).toMatch(/A 0:02\.\d+/);
  });

  touchTest('a one-finger drag pans a zoomed view', async ({ app, touch }) => {
    const { y, x, tapTime } = await setup(app, touch);
    await touch.start([[x(0.45), y], [x(0.55), y]]);
    for (let i = 1; i <= 10; i += 1) {
      await touch.move([[x(0.45) - i * 10, y], [x(0.55) + i * 10, y]]);
      await sleep(16);
    }
    await touch.end();
    const before = await tapTime(x(0.9));
    await touch.swipe([x(0.2), y], [x(0.2) + 150, y]);
    expect(await tapTime(x(0.9)), 'dragging right shows earlier time').toBeLessThan(before - 0.05);
  });

  touchTest('a two-finger pinch zooms around the midpoint', async ({ app, touch }) => {
    const { y, x, tapTime, box } = await setup(app, touch);
    const fit = (await app.duration()) / box.width;
    await touch.start([[x(0.45), y], [x(0.55), y]]);
    for (let i = 1; i <= 10; i += 1) {
      await touch.move([[x(0.45) - i * 10, y], [x(0.55) + i * 10, y]]);
      await sleep(16);
    }
    await touch.end();
    const scale = ((await tapTime(x(0.9))) - (await tapTime(x(0.1)))) / (box.width * 0.8);
    expect(scale, `${scale} s/px against ${fit} fitted`).toBeLessThan(fit / 2);
    near(await tapTime(x(0.5)), 5, 0.3, 'midpoint stays put');
  });

  gap('a long press scrubs: playback pauses, and lifting resumes it', async ({ app, page, touch }) => {
    // The silent first 3 s keep this inaudible, since WebKit can't be muted.
    const { y, x } = await setup(app, touch);
    await page.locator('[data-play]').tap();
    await app.until(async () => (await app.pos()) > 0.1, 'playing');
    await touch.start([[x(0.2), y]]);
    await sleep(500);
    await expect(page.locator('[data-play]')).toHaveText('Play');
    const held = await app.pos();
    await sleep(400);
    expect(await app.pos(), 'playhead holds while scrubbing').toBe(held);
    await touch.end();
    await app.until(async () => (await app.pos()) > held + 0.2, 'playback resumed');
    expect(await app.playLabel()).toBe('Pause');
    await page.locator('[data-play]').tap();
  });

  gap('the pitch readout follows a held finger', async ({ app, browserName, touch }) => {
    audible(browserName);
    const { y, x } = await setup(app, touch);
    await touch.start([[x(0.75), y]]);
    await sleep(500);
    await app.until(async () => (await app.reading()).note === 'A4', 'reading under the finger');
    await touch.end();
  });

  gap('a long press scrubs in the selected mode: Cycle loops one period at the detected pitch', async ({ app, browserName, page, touch }) => {
    audible(browserName);
    const { y, x } = await setup(app, touch);
    await page.locator('[data-scrub-mode="cycle"]').tap();
    expect(await app.scrubMode()).toBe('cycle');
    await touch.start([[x(0.75), y]]);
    await sleep(500);
    await app.until(async () => (await app.peak()) > 0.05, 'cycle at the output');
    await app.until(async () => Math.abs((await app.freq()) - 440) <= 0.1, 'output at 440 ± 0.1 Hz');
    expect(await app.scrubWidth(), 'one period highlighted, not the 50 ms grain (~3 px)').toBeLessThanOrEqual(2);
    await touch.end();
  });
});

test.describe('touch layout', () => {
  test('hides the key hints and shows Set A/B with finger-sized buttons', async ({ app, page }) => {
    await expect(page.locator('.keys')).toBeHidden();
    await expect(page.locator('.set-point')).toHaveCount(2);
    await expect(page.locator('.set-point').first()).toBeVisible();
    const heights = await page.$$eval('.transport button, header button', (buttons) => buttons.filter((b) => (b as HTMLElement).offsetParent).map((b) => b.getBoundingClientRect().height));
    expect(Math.min(...heights), JSON.stringify(heights)).toBeGreaterThanOrEqual(44);
    expect(app.errors).toEqual([]);
  });

  for (const width of [375, 320]) {
    test(`has no horizontal overflow at ${width} px, with and without a file`, async ({ app, page }) => {
      await page.setViewportSize({ width, height: 740 });
      await expect.poll(() => overflow(page), { message: `loaded, ${width} px` }).toBeLessThanOrEqual(0);
      await page.reload();
      await expect(page.locator('[data-open]')).toBeEnabled({ timeout: 15000 });
      expect(await overflow(page), `empty, ${width} px`).toBeLessThanOrEqual(0);
      expect(app.errors).toEqual([]);
    });
  }
});

test.describe('touch transpose', () => {
  for (const width of [375, 320]) {
    test(`the transpose fields and Tune to 440 are finger-sized and fit at ${width} px`, async ({ app, page }) => {
      await page.setViewportSize({ width, height: 740 });
      await page.locator('[data-a4]').fill('432');
      await page.locator('[data-a4]').press('Enter');
      const boxes = await page.$$eval('[data-transpose-semitones], [data-transpose-cents], [data-tune]', (els) => els.map((e) => e.getBoundingClientRect().toJSON()));
      expect(boxes).toHaveLength(3);
      for (const b of boxes) {
        expect(b.height, JSON.stringify(b)).toBeGreaterThanOrEqual(44);
        expect(b.left >= 0 && b.right <= width, `${b.left}-${b.right} within ${width}`).toBe(true);
      }
      expect(await overflow(page), `${width} px`).toBeLessThanOrEqual(0);
      await page.locator('[data-transpose-semitones]').fill('3');
      await page.locator('[data-tune]').tap();
      await expect(page.locator('[data-tune]')).toBeHidden();
      expect(await page.locator('[data-transpose-cents]').inputValue()).toBe('32');
      expect(app.errors).toEqual([]);
    });
  }
});

// spectrum (touch)

test.describe('touch spectrum', () => {
  touchTest('the spectrum panel stacks below the pitch readout, follows a tap and toggles by touch', async ({ app, page, touch }) => {
    const { x, tapTime } = await setup(app, touch);
    await tapTime(x(0.5));
    const pitch = (await page.locator('.pitch').boundingBox())!;
    const panel = (await page.locator('.spectrum').boundingBox())!;
    expect(panel.y).toBeGreaterThanOrEqual(pitch.y + pitch.height - 1);
    await page.locator('.spectrum').scrollIntoViewIfNeeded();
    await expect.poll(async () => {
      const { width, cols } = await app.spectrumPixels();
      return Math.abs(argmax(cols) - hzToX(440, width));
    }, { message: 'brightest spectrum column at 440 Hz' }).toBeLessThanOrEqual(2);
    if (process.env.SPECTRUM_SHOTS && test.info().project.name === 'mobile-chromium') await page.screenshot({ path: join(process.env.SPECTRUM_SHOTS, 'spectrum-mobile.png') });
    const toggle = page.locator('[data-spectrum-view="spectrogram"]');
    expect((await toggle.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await toggle.tap();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => {
      const { height, rows } = await app.spectrumPixels();
      return Math.abs(argmax(rows) - (height - hzToX(440, height)));
    }, { message: 'spectrogram band at 440 Hz' }).toBeLessThanOrEqual(2);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });
});

// tempo (touch)

const tempoControls = (page: Page) =>
  page.$$eval('[data-tempo] :is(button, input, select)', (els) =>
    els
      .filter((el) => (el as HTMLElement).offsetParent)
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { control: el.getAttribute('aria-label') ?? el.textContent?.trim() ?? el.tagName, tag: el.tagName, w: Math.round(r.width), h: Math.round(r.height) };
      }),
  );

test.describe('touch tempo', () => {
  test('the tempo row is usable by touch: Manual and Auto controls are at least 44 px tall', async ({ app, page, browserName }) => {
    await page.locator('[data-tempo-mode]').selectOption('manual');
    await page.locator('[data-bpm]').fill('90');
    await page.locator('[data-bpm]').press('Enter');
    await page.locator('[data-nudge="10"]').tap();
    await expect(page.locator('[data-offset]')).toHaveValue('0.010');
    await page.locator('[data-click]').tap();
    await expect(page.locator('[data-click]')).toHaveAttribute('aria-pressed', 'true');
    await page.locator('[data-snap]').selectOption('bar');
    const manual = await tempoControls(page);
    expect(manual.length, 'visible Manual controls').toBeGreaterThan(8);
    await page.locator('[data-tempo-mode]').selectOption('auto');
    const auto = await tempoControls(page);
    expect(auto.some((c) => c.control === '÷2'), 'Auto controls shown').toBe(true);
    for (const c of [...manual, ...auto]) {
      // Playwright's macOS WebKit draws every native <select> 29 px tall whatever its min-height (the transport's
      // selects measure the same), so selects are only checked on Chromium.
      if (c.tag !== 'SELECT' || browserName !== 'webkit') expect(c.h, `${c.control} height`).toBeGreaterThanOrEqual(44);
      if (c.tag === 'BUTTON') expect(c.w, `${c.control} width`).toBeGreaterThanOrEqual(44);
    }
    expect(app.errors).toEqual([]);
  });

  for (const width of [375, 320]) {
    for (const mode of ['manual', 'auto'] as const) {
      test(`has no horizontal overflow at ${width} px in ${mode} mode`, async ({ app, page }) => {
        await page.setViewportSize({ width, height: 740 });
        await app.mode(mode);
        await expect.poll(() => overflow(page), { message: `${mode}, ${width} px` }).toBeLessThanOrEqual(0);
        if (mode === 'auto') await expect(page.locator('[data-tempo-status]')).not.toHaveText('Analyzing…', { timeout: 20000 });
        await app.seek(2.7);
        await app.setField('[data-sig-num]', 12);
        expect(await overflow(page), `${mode} with a grid, ${width} px`).toBeLessThanOrEqual(0);
        await expect(page.locator('[data-tempo]')).toBeVisible();
        expect(app.errors).toEqual([]);
      });
    }
  }

  touchTest('Set A and Set B and marker drags snap to the beat grid, but a tap seeks unsnapped', async ({ app, page, touch }) => {
    await app.mode('manual'); // 120 BPM: a beat every 0.5 s, snap on Beat
    const { x, y, tapTime } = await setup(app, touch);
    const pos = await tapTime(x(0.22));
    near(pos, 2.2, 0.1, 'seek');
    expect(Math.abs(pos - 2) > 0.1 && Math.abs(pos * 2 - Math.round(pos * 2)) > 0.1, `seek ${pos} is not on a beat`).toBe(true);
    await page.locator('[data-set="a"]').tap();
    await tapTime(x(0.48));
    await page.locator('[data-set="b"]').tap();
    const [a, b] = (await app.region())!;
    near(a, 2, 0.002, 'A snapped');
    near(b, 5, 0.002, 'B snapped');
    await touch.swipe([x(0.5), y], [x(0.73), y], 8); // B marker: 7.3 s snaps to 7.5
    near((await app.region())![1], 7.5, 0.002, 'B marker snapped');
    await page.locator('[data-snap]').selectOption('off');
    const free = await tapTime(x(0.31));
    await page.locator('[data-set="a"]').tap();
    near((await app.region())![0], free, 0.002, 'A unsnapped with snap Off');
  });
});

// note bars (touch)

const melody = touchTest.extend({ file: 'melody.wav' });

test.describe('touch notes', () => {
  for (const width of [375, 320]) {
    melody(`the note lane shows the bars, adds 22 px to the canvas (22 more for the chord lane) and does not overflow at ${width} px`, async ({ app, page }) => {
      await page.setViewportSize({ width, height: 740 });
      const off = await app.canvasHeight();
      await app.mode('manual');
      await app.expectBars(MELODY.bars, { tol: 3, minLabelled: Infinity });
      expect(await app.canvasHeight(), 'canvas with the note and chord lanes').toBeCloseTo(off + 44, 0);
      expect(await overflow(page), `${width} px with the lane`).toBeLessThanOrEqual(0);
      await page.locator('[data-notes]').tap();
      await expect(page.locator('[data-notes]')).toHaveAttribute('aria-pressed', 'false');
      await expect.poll(() => app.laneShown(), { message: 'the view drops the lane (next frame)' }).toBe(false);
      await expect.poll(() => app.canvasHeight(), { message: 'canvas without the note lane' }).toBeCloseTo(off + 22, 0);
      await page.locator('[data-notes]').tap();
      await app.expectBars(MELODY.bars, { tol: 3, timeout: 1500, minLabelled: Infinity });
      expect(await overflow(page), `${width} px after toggling`).toBeLessThanOrEqual(0);
      expect(app.errors).toEqual([]);
    });
  }

  melody('the Notes toggle is at least 44 px', async ({ app, page }) => {
    await app.mode('manual');
    const box = (await page.locator('[data-notes]').boundingBox())!;
    expect(box.height, 'height').toBeGreaterThanOrEqual(44);
    expect(box.width, 'width').toBeGreaterThanOrEqual(44);
  });

  melody('a tap in the lane seeks', async ({ app, touch }) => {
    await app.mode('manual');
    await app.expectBars(MELODY.bars, { tol: 3, minLabelled: Infinity });
    const { box, x } = await setup(app, touch);
    await touch.tap([x(0.555), box.y + box.height - 11]);
    await app.until(async () => Math.abs((await app.pos()) - 5.55) < 0.15, 'seek to ~5.55 s from the lane');
    expect(await app.playLabel()).toBe('Play');
  });
});
