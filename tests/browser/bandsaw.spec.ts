import type { App, Reading } from './bandsaw-support.ts';
import { audible, expect, fixture, sleep, test } from './bandsaw-support.ts';

test.use({ viewport: { width: 1400, height: 900 } });
test.describe.configure({ timeout: 60_000 });

// `test` with another fixture loaded (null: the empty state); `*Err` variants skip the no-console-errors check.
const bare = test.extend({ file: null });
const bareErr = bare.extend({ allowErrors: true });
const stereo = test.extend({ file: 'stereo.wav' });
const stereoErr = stereo.extend({ allowErrors: true });
const harm = test.extend({ file: 'harm110.wav' });
const gap = test.extend({ file: 'silence_then_tone.wav' });

const near = (actual: number, expected: number, tolerance: number, what: string): void => {
  expect(Math.abs(actual - expected), `${what}: ${actual} not within ${tolerance} of ${expected}`).toBeLessThanOrEqual(tolerance);
};
const readsLater = (app: App, expected: Partial<Reading>, message: string): Promise<void> =>
  expect.poll(() => app.reading(), { message: `${message} ${JSON.stringify(expected)}`, timeout: 5000 }).toMatchObject(expected);

// boot

test.describe('boot', () => {
  bare('shows the empty state with controls disabled', async ({ app, page }) => {
    expect(await app.text('.file')).toBe('No file loaded');
    expect(await app.text('[data-view] [data-empty] .big')).toMatch(/Drop an audio file/);
    expect(await app.exists('.wave canvas')).toBe(false);
    await expect(page.locator('[data-play]')).toBeDisabled();
    await expect(page.locator('[data-rate]')).toBeDisabled();
    expect(await app.text('.pitch .note')).toMatch(/—/);
  });

  test('the output tap sees signal after Space', async ({ app, browserName }) => {
    audible(browserName);
    await app.space();
    await app.until(async () => (await app.peak()) > 0.1, 'signal at the master output');
  });

  test('starts the context on the first Space press', async ({ app, browserName }) => {
    audible(browserName);
    await app.space();
    await app.until(async () => (await app.ctxState()) === 'running', 'context running');
    await app.until(async () => (await app.pos()) > 0.2, 'playhead advancing');
    await app.until(async () => (await app.peak()) > 0.1, 'signal');
  });
});

// load

test.describe('load', () => {
  test('opens a file via the picker', async ({ app, page }) => {
    expect(await app.text('.file')).toBe('sine440.wav');
    expect(await app.text('.time')).toMatch(/^0:00\.000\s*\/\s*0:10\.000$/);
    await expect(page.locator('[data-play]')).toBeEnabled();
    await expect(page.locator('[data-empty]')).toBeHidden();
    const { w, h } = await app.timeline();
    expect(w > 500 && h > 100, `canvas ${w}x${h}`).toBe(true);
    const [width, height, clientWidth, clientHeight, dpr] = await page.evaluate(() => {
      const c = document.querySelector('canvas')!;
      return [c.width, c.height, c.clientWidth, c.clientHeight, window.devicePixelRatio] as const;
    });
    expect(width, 'canvas backing store matches the device pixels').toBe(clientWidth * dpr);
    expect(Math.abs(height - clientHeight * dpr), 'backing store height').toBeLessThanOrEqual(dpr); // heights can be fractional
  });

  stereo('loads stereo files', async ({ app, page, browserName }) => {
    audible(browserName);
    expect(await app.text('.file')).toBe('stereo.wav');
    expect(await app.text('.time')).toMatch(/\/\s*0:06\.000$/);
    await page.locator('[data-play]').click();
    await app.until(async () => (await app.peak()) > 0.1, 'stereo signal');
  });

  bareErr('shows a decode error without a previous file', async ({ app, page }) => {
    await page.locator('[data-file-input]').setInputFiles(fixture('notaudio.wav'));
    await app.until(() => app.exists('.error'), 'error banner');
    expect(await app.text('.error')).toMatch(/\S/);
    expect(await app.text('.file')).toBe('No file loaded');
    await expect(page.locator('[data-empty]')).toBeVisible();
    expect(await app.exists('.wave canvas')).toBe(false);
  });

  stereoErr('keeps the current file and playback when a new file fails to decode', async ({ app, page, browserName }) => {
    audible(browserName);
    await page.locator('[data-play]').click();
    await app.until(async () => (await app.pos()) > 0.2, 'playing');
    await page.locator('[data-file-input]').setInputFiles(fixture('notaudio.wav'));
    await app.until(() => app.exists('.error'), 'error banner');
    expect(await app.text('.file')).toBe('stereo.wav');
    expect(await app.exists('.wave canvas')).toBe(true);
    const p = await app.pos();
    await app.until(async () => (await app.pos()) > p + 0.2, 'still playing');
    await page.locator('.error button').click();
    expect(await app.exists('.error')).toBe(false);
  });

  bareErr('clears the error after a good file loads', async ({ app, page }) => {
    await page.locator('[data-file-input]').setInputFiles(fixture('notaudio.wav'));
    await app.until(() => app.exists('.error'), 'error banner');
    await app.load('stereo.wav');
    await app.until(async () => !(await app.exists('.error')), 'error cleared');
    expect(await app.text('.file')).toBe('stereo.wav');
  });

  test('shows the overlay while dragging a file and hides it on leave', async ({ app, page }) => {
    const drag = (type: string) =>
      page.evaluate((type) => {
        const w = window as unknown as { __dt?: DataTransfer };
        w.__dt ??= (() => {
          const dt = new DataTransfer();
          dt.items.add(new File(['x'], 'a.wav'));
          return dt;
        })();
        window.dispatchEvent(new DragEvent(type, { dataTransfer: w.__dt, bubbles: true, cancelable: true }));
      }, type);
    await drag('dragenter');
    await app.until(() => app.exists('.overlay'), 'overlay');
    await drag('dragleave');
    await app.until(async () => !(await app.exists('.overlay')), 'overlay hidden');
  });

  bare('loads a dropped file and analyzes it', async ({ app, page }) => {
    // Synthetic drop of a 2 s, 523.25 Hz (C5) WAV; returns whether the overlay showed before the drop.
    const overlayShown = await page.evaluate(() => {
      const sr = 44100;
      const n = sr * 2;
      const buf = new ArrayBuffer(44 + n * 2);
      const v = new DataView(buf);
      const s = (o: number, t: string) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
      s(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); s(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
      v.setUint16(22, 1, true); v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
      s(36, 'data'); v.setUint32(40, n * 2, true);
      for (let i = 0; i < n; i += 1) v.setInt16(44 + i * 2, Math.sin((2 * Math.PI * 523.25 * i) / sr) * 16000, true);
      const dt = new DataTransfer();
      dt.items.add(new File([buf], 'dropped-c5.wav', { type: 'audio/wav' }));
      const fire = (type: string) => window.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
      fire('dragenter');
      fire('dragover');
      const shown = !!document.querySelector('.overlay');
      fire('drop');
      return shown;
    });
    expect(overlayShown).toBe(true);
    await app.until(async () => (await app.text('.file')) === 'dropped-c5.wav', 'dropped file loaded');
    expect(await app.exists('.overlay')).toBe(false);
    expect(await app.text('.time')).toMatch(/\/\s*0:02\.000$/);
    const { x, y } = await app.timeline();
    await page.mouse.move(x(1), y);
    await readsLater(app, { note: 'C5' }, 'C5 reading');
  });

  test('replaces the loaded file', async ({ app }) => {
    await app.load('stereo.wav');
    await app.until(async () => (await app.text('.file')) === 'stereo.wav', 'second file');
    expect(await app.text('.time')).toMatch(/\/\s*0:06\.000$/);
  });
});

// playback

test.describe('playback', () => {
  test.beforeEach(({ browserName }) => audible(browserName));

  test('plays and pauses with the button', async ({ app, page }) => {
    expect(await app.playLabel()).toBe('Play');
    await page.locator('[data-play]').click();
    await app.until(async () => (await app.playLabel()) === 'Pause', 'Pause label');
    await app.until(async () => (await app.peak()) > 0.1, 'signal');
    near(await app.playbackRate(), 1, 0.15, 'rate at 1x');
    await page.locator('[data-play]').click();
    expect(await app.playLabel()).toBe('Play');
  });

  test('toggles with Space; pausing stops the playhead and fades to silence', async ({ app }) => {
    await app.space();
    await app.until(async () => (await app.playLabel()) === 'Pause', 'playing');
    await app.until(async () => (await app.pos()) > 0.3, 'playhead advancing');
    await app.space();
    expect(await app.playLabel()).toBe('Play');
    await app.until(async () => (await app.peak()) < 0.01, 'silence after pause');
    const p = await app.pos();
    await sleep(500);
    expect(await app.pos()).toBe(p);
    await app.space();
    await app.until(async () => (await app.pos()) > p + 0.2, 'resumes from the paused position');
    expect(await app.pos()).toBeLessThan(p + 1.5);
  });

  for (const rate of [0.5, 0.25]) {
    test(`advances at ${rate}x`, async ({ app }) => {
      await app.setRange('[data-rate]', rate);
      expect(await app.text('[data-rate-readout]')).toBe(`${rate.toFixed(2)}×`);
      await app.space();
      await app.until(async () => (await app.pos()) > 0.05, 'playhead advancing');
      await app.until(async () => (await app.peak()) > 0.1, 'signal');
      near((await app.playbackRate(2000)) / rate, 1, 0.15, `rate ratio at ${rate}x`);
    });
  }

  test('changes speed while playing without moving the playhead', async ({ app }) => {
    await app.space();
    await app.until(async () => (await app.pos()) > 0.5, 'playing');
    await app.setRange('[data-rate]', 0.25);
    await sleep(500);
    near((await app.playbackRate(2000)) / 0.25, 1, 0.15, 'rate ratio after change');
  });

  test('changing speed mid-play keeps the playhead continuous', async ({ app }) => {
    await app.space();
    await app.until(async () => (await app.pos()) > 2, 'played ~2 s');
    const before = await app.pos();
    await app.setRange('[data-rate]', 0.5);
    await sleep(150);
    near(await app.pos(), before, 0.4, 'position after the speed change');
  });

  test('seeks on click, paused and playing', async ({ app, page }) => {
    const { x, y } = await app.timeline();
    await page.mouse.click(x(8), y);
    await app.until(async () => Math.abs((await app.pos()) - 8) < 0.1, 'seek to ~8 s');
    expect(await app.playLabel()).toBe('Play');
    await app.space();
    await sleep(300);
    await page.mouse.click(x(2), y);
    await app.until(async () => Math.abs((await app.pos()) - 2.3) < 0.5, 'seek to ~2 s while playing');
    expect(await app.playLabel()).toBe('Pause');
  });
});

// view

// Time under screen x, read back by seeking there (view state isn't exposed in the DOM).
const timeAt = async (app: App, x: number, y: number): Promise<number> => {
  await app.page.mouse.click(x, y);
  await sleep(120);
  return app.pos();
};
// Seconds per pixel, measured over 400 px.
const secPerPx = async (app: App, { l, y }: { l: number; y: number }): Promise<number> =>
  ((await timeAt(app, l + 600, y)) - (await timeAt(app, l + 200, y))) / 400;

// A4 fields whose value fails native validation (Firefox outlines those in red).
const invalidFields = (app: App) =>
  app.page.evaluate(() => [...document.querySelectorAll<HTMLInputElement>('[data-a4], [data-a4-cents]')].filter((f) => !f.checkValidity()).map((f) => f.id || f.className));

test.describe('view', () => {
  harm('ctrl+wheel zooms around the pointer, down to 0.125 ms/px, and back out', async ({ app }) => {
    const tl = await app.timeline();
    const fit = await secPerPx(app, tl);
    expect(Math.abs(fit - tl.d / tl.w), `fit ${fit}`).toBeLessThan(0.002);
    await app.zoom(tl.x(5), tl.y, 3, -1);
    expect(Math.abs((await timeAt(app, tl.x(5), tl.y)) - 5), 'anchor stays under the pointer').toBeLessThan(0.05);
    expect(await secPerPx(app, tl), 'zoomed in').toBeLessThan(fit / 4);
    await app.zoom(tl.x(5), tl.y, 14, -1);
    const deep = await secPerPx(app, tl);
    expect(deep > 0.0001 && deep < 0.00015, `deepest zoom ${deep}`).toBe(true);
    await app.zoom(tl.x(5), tl.y, 20, 1);
    expect(Math.abs((await secPerPx(app, tl)) - fit), 'back to fit').toBeLessThan(0.002);
  });

  harm('plain wheel pans a zoomed view', async ({ app, page }) => {
    const tl = await app.timeline();
    await app.zoom(tl.x(5), tl.y, 4, -1);
    const before = await timeAt(app, tl.l + 300, tl.y);
    await page.mouse.move(tl.x(5), tl.y);
    for (let i = 0; i < 5; i += 1) await page.mouse.wheel(0, 100);
    await sleep(100);
    expect(await timeAt(app, tl.l + 300, tl.y), 'view moved right').toBeGreaterThan(before + 0.05);
    await page.mouse.move(tl.x(5), tl.y);
    for (let i = 0; i < 10; i += 1) await page.mouse.wheel(0, -100);
    await sleep(100);
    expect(await timeAt(app, tl.l + 300, tl.y), 'view moved left').toBeLessThan(before);
  });

  harm('follows the playhead when zoomed in', async ({ app, page, browserName }) => {
    audible(browserName);
    const tl = await app.timeline();
    await app.zoom(tl.l + 1, tl.y, 10, -1); // deepest zoom at the start: ~0.2 s visible
    await page.mouse.click(tl.l + 3, tl.y);
    await page.mouse.move(tl.x(5), tl.below);
    await sleep(2300); // follow resumes 2 s after the last pan/zoom
    await app.space();
    await app.until(async () => (await app.pos()) > 1.2, 'playhead past the initial view');
    for (let i = 0; i < 6; i += 1) {
      expect((await app.playheadCols()).length, `playhead off screen at ${await app.pos()} s`).toBeGreaterThan(0);
      await sleep(150);
    }
  });

  test.describe('at devicePixelRatio 2', () => {
    test.use({ deviceScaleFactor: 2, viewport: { width: 1100, height: 700 } });

    test('renders crisply and keeps the backing store after a resize', async ({ app, page, browserName }) => {
      // The page's COOP header swaps Firefox's process, and Playwright's Firefox then loses the emulated scale factor.
      test.skip(browserName === 'firefox', 'Playwright Firefox drops deviceScaleFactor on COOP pages');
      const dims = () =>
        page.evaluate(() => {
          const c = document.querySelector('canvas')!;
          return [c.width, c.height, c.clientWidth, c.clientHeight] as const;
        });
      await app.until(async () => {
        const [w, h, cw, ch] = await dims();
        return cw > 1000 && w === cw * 2 && Math.abs(h - ch * 2) <= 2; // heights can be fractional, and clientHeight rounds
      }, 'canvas backing store at 2x');
      await page.setViewportSize({ width: 900, height: 600 });
      await app.until(async () => {
        const [w, h, cw, ch] = await dims();
        return cw <= 900 && w === cw * 2 && Math.abs(h - ch * 2) <= 2;
      }, 'canvas backing store at 2x after resizing');
    });
  });
});

// loop

// "A 0:02.000 – B 0:04.000" -> [2, 4]
const region = async (app: App): Promise<[number, number] | null> => {
  const m = (await app.loopText()).match(/A (\d+):([\d.]+) – B (\d+):([\d.]+)/);
  return m && [+m[1]! * 60 + +m[2]!, +m[3]! * 60 + +m[4]!];
};

test.describe('loop', () => {
  test('drag-selects a region and drags the markers', async ({ app }) => {
    const { x, y } = await app.timeline();
    expect(await app.loopText()).toMatch(/no region/);
    await app.drag(x(2), y, x(4), y);
    const [a, b] = (await region(app))!;
    near(a, 2, 0.05, 'A');
    near(b, 4, 0.05, 'B');
    expect(await app.loopOn()).toBe(true);

    await app.drag(x(4), y, x(3), y, 5); // B marker
    const [a2, b2] = (await region(app))!;
    near(a2, a, 0.001, 'A unchanged');
    near(b2, 3, 0.05, 'B moved');
    await app.drag(x(2), y, x(1), y, 5); // A marker
    near((await region(app))![0], 1, 0.05, 'A moved');
  });

  test('a plain click seeks without creating a region', async ({ app, page }) => {
    const { x, y } = await app.timeline();
    await page.mouse.click(x(5), y);
    expect(await app.loopText()).toMatch(/no region/);
    await app.until(async () => Math.abs((await app.pos()) - 5) < 0.1, 'seek to ~5 s');
  });

  test('wraps playback from B to A', async ({ app, browserName }) => {
    audible(browserName);
    const { x, y } = await app.timeline();
    await app.drag(x(2), y, x(3), y);
    await app.space();
    const seen: number[] = [];
    let wraps = 0;
    const end = Date.now() + 4000;
    while (Date.now() < end) {
      const p = await app.pos();
      if (seen.length && p < seen.at(-1)! - 0.5) wraps += 1;
      seen.push(p);
      await sleep(50);
    }
    expect(wraps, `wraps: ${wraps}`).toBeGreaterThanOrEqual(2);
    const [min, max] = [Math.min(...seen.slice(1)), Math.max(...seen)];
    expect(min >= 1.9 && max <= 3.3, `range ${min}..${max}`).toBe(true);
  });

  test('turning the loop off mid-play after wraps leaves the playhead in place', async ({ app, page, browserName }) => {
    audible(browserName);
    await app.seek(0.5);
    await page.keyboard.press('[');
    await app.seek(1);
    await page.keyboard.press(']');
    await app.until(() => app.region(), 'region');
    await app.seek(0.5);
    await app.space();
    await sleep(3000); // ~6 wraps
    await page.keyboard.press('l');
    await app.until(async () => !(await app.loopOn()), 'loop off');
    const p = await app.pos();
    expect(p, `position ${p} right after loop off`).toBeLessThan(1.4);
    expect(await app.playLabel()).toBe('Pause');
    await app.until(async () => (await app.pos()) > p + 0.3, 'playback continues past B');
  });

  test('L toggles looping and Esc clears the region', async ({ app, page }) => {
    const { x, y } = await app.timeline();
    await app.drag(x(2), y, x(4), y);
    expect(await app.loopOn()).toBe(true);
    await page.keyboard.press('l');
    await app.until(async () => !(await app.loopOn()), 'loop off');
    await page.keyboard.press('l');
    await app.until(() => app.loopOn(), 'loop on');
    await page.keyboard.press('Escape');
    await app.until(async () => /no region/.test(await app.loopText()), 'region cleared');
  });

  test('[ and ] set A and B at the playhead', async ({ app, page }) => {
    await app.seek(6);
    await page.keyboard.press('[');
    await app.seek(8);
    await page.keyboard.press(']');
    await app.until(() => region(app), 'region');
    const [a, b] = (await region(app))!;
    near(a, 6, 0.1, 'A');
    near(b, 8, 0.1, 'B');
  });

  test('keeps A before B when the markers cross', async ({ app, page }) => {
    await app.seek(5);
    await page.keyboard.press(']'); // B without a region
    await app.until(() => region(app), 'region');
    const [a, b] = (await region(app))!;
    expect(a, `A ${a} < B ${b}`).toBeLessThan(b);
    near(b, 5, 0.1, 'B');
  });
});

// keyboard

test.describe('keyboard', () => {
  /** Tabs until `selector` has focus (Tab sets :focus-visible, as keyboard users have). */
  async function tabTo(app: App, selector: string): Promise<void> {
    for (let i = 0; i < 40; i += 1) {
      await app.page.keyboard.press('Tab');
      if (await app.page.evaluate((s) => document.activeElement?.matches(s), selector)) return;
    }
    throw new Error(`Tab never reached ${selector}`);
  }

  /** Draws an A/B region (which turns the loop on) so the Loop button is enabled, and returns whether the loop is on. */
  async function region(app: App): Promise<boolean> {
    await app.seek(2);
    await app.page.keyboard.press('[');
    await app.seek(4);
    await app.page.keyboard.press(']');
    await app.until(() => app.region(), 'region');
    await app.seek(0);
    return app.loopOn();
  }

  test('Space activates a keyboard-focused button instead of playing', async ({ app, browserName }) => {
    test.skip(browserName === 'webkit', 'Tab skips buttons in Safari unless its "Press Tab to highlight each item" setting is on');
    const on = await region(app);
    await tabTo(app, '[data-loop]');
    await app.space();
    await app.until(async () => (await app.loopOn()) === !on, 'loop toggled by Space');
    await sleep(300);
    expect(await app.playLabel(), 'Space did not also play').toBe('Play');
  });

  test('Space plays and pauses after a button was clicked with the mouse', async ({ app, page, browserName }) => {
    audible(browserName);
    const on = await region(app);
    await page.locator('[data-loop]').click();
    await app.until(async () => (await app.loopOn()) === !on, 'loop toggled by the click');
    await app.space();
    await app.until(async () => (await app.playLabel()) === 'Pause', 'Space plays');
    expect(await app.loopOn(), 'and does not click the button again').toBe(!on);
    await app.space();
    expect(await app.playLabel()).toBe('Play');
  });

  test('arrows move the playhead by 1/20 of the visible span; + and - zoom around it', async ({ app, page }) => {
    const step = async (key: string, expected: number, what: string) => {
      const before = await app.pos();
      await page.keyboard.press(key);
      await app.until(async () => Math.abs((await app.pos()) - before - expected) < 0.03, `${what}: moved ~${expected} s from ${before}`);
    };
    await app.seek(5);
    await step('ArrowRight', 0.5, 'full view →'); // 10 s span
    await step('ArrowLeft', -0.5, 'full view ←');
    await page.keyboard.press('+');
    await step('ArrowRight', 0.25, 'zoomed ×2 →'); // 5 s span
    await page.keyboard.press('+');
    await step('ArrowLeft', -0.125, 'zoomed ×4 ←');
    await page.keyboard.press('-');
    await page.keyboard.press('-');
    await step('ArrowRight', 0.5, 'zoomed back out →');
    expect(await app.playLabel(), 'arrows only seek').toBe('Play');
  });
});

// grain scrub

test.describe('grain scrub', () => {
  test.beforeEach(({ browserName }) => audible(browserName));

  const loud = (app: App) => app.until(async () => (await app.peak()) > 0.05, 'grain signal at the output');
  const quiet = (app: App) => app.until(async () => (await app.peak()) < 0.01, 'silence at the output');
  const scrub = async (app: App, sec: number) => {
    const { x, y } = await app.timeline();
    await app.page.mouse.move(x(sec), y);
  };

  gap('Shift pauses playback, scrubs under the pointer and resumes on release', async ({ app, page }) => {
    await app.space();
    await app.until(async () => (await app.pos()) > 0.3, 'playing');
    await sleep(200);
    expect(await app.peak(), 'silent region plays silence').toBeLessThan(0.01);
    const before = await app.pos();
    await scrub(app, 4.5);
    await page.keyboard.down('Shift');
    await loud(app);
    expect(await app.playLabel(), 'playback paused while scrubbing').toBe('Play');
    await readsLater(app, { note: 'A4' }, 'pitch at the grain');
    await scrub(app, 1.5);
    await quiet(app);
    await scrub(app, 5);
    await loud(app);
    await page.keyboard.up('Shift');
    await app.until(async () => (await app.playLabel()) === 'Pause', 'resumed');
    const after = await app.pos();
    expect(Math.abs(after - before), `resumed near ${before}, got ${after}`).toBeLessThan(1.5);
  });

  gap('stays paused after release when it was paused', async ({ app, page }) => {
    await scrub(app, 4.5);
    await page.keyboard.down('Shift');
    await loud(app);
    await page.keyboard.up('Shift');
    await quiet(app);
    expect(await app.playLabel()).toBe('Play');
  });

  gap('only scrubs while the pointer is over the waveform', async ({ app, page }) => {
    const { x, y, below } = await app.timeline();
    await page.mouse.move(x(4.5), below);
    await page.keyboard.down('Shift');
    await sleep(250);
    expect(await app.peak(), 'no grain with the pointer outside').toBeLessThan(0.01);
    await page.mouse.move(x(4.5), y);
    await loud(app);
    await page.mouse.move(x(4.5), below);
    await quiet(app);
    await page.keyboard.up('Shift');
  });

  gap('Shift typed into a number field does not scrub', async ({ app, page }) => {
    await scrub(app, 4.5);
    await page.locator('[data-a4]').focus();
    await page.keyboard.down('Shift');
    await sleep(300);
    expect(await app.peak(), 'no grain while typing').toBeLessThan(0.01);
    await page.keyboard.up('Shift');
    await page.locator('[data-a4]').blur();
    await page.keyboard.down('Shift');
    await loud(app); // the pointer scrubs once focus is elsewhere
    await page.keyboard.up('Shift');
  });

  gap('follows the cursor across the silence/tone boundary', async ({ app, page }) => {
    await scrub(app, 2.95);
    await page.keyboard.down('Shift');
    await sleep(250);
    expect(await app.peak(), 'silent side of the boundary').toBeLessThan(0.01);
    await scrub(app, 3.06);
    await loud(app);
    await page.keyboard.up('Shift');
  });

  test('grain length slider updates its readout', async ({ app }) => {
    await app.setRange('[data-grain]', 30);
    expect(await app.text('[data-grain-readout]')).toBe('30 ms');
  });
});

// pitch

test.describe('pitch', () => {
  const hover = async (app: App, sec: number) => {
    const { x, y } = await app.timeline();
    await app.page.mouse.move(x(sec), y);
  };

  test('reads a 440 Hz sine as A4 0¢', async ({ app }) => {
    await hover(app, 5);
    await readsLater(app, { note: 'A4', cents: '0¢', hz: '440.0 Hz' }, 'A4 reading');
    expect((await app.reading()).clarity).toBeGreaterThan(0.9);
  });

  harm('reads a 110 Hz harmonic tone as A2 with the expected peaks', async ({ app }) => {
    await hover(app, 5);
    await readsLater(app, { note: 'A2', cents: '0¢' }, 'A2 reading');
    const notes = (await app.reading()).peaks.map((p) => p.note);
    for (const n of ['A2', 'A3', 'E4', 'A4', 'C#5']) expect(notes, `peaks ${notes} missing ${n}`).toContain(n);
  });

  gap('shows — for silence and follows the cursor to the tone', async ({ app }) => {
    await hover(app, 1);
    await readsLater(app, { note: '—', cents: '—' }, 'silence');
    await hover(app, 4);
    await readsLater(app, { note: 'A4' }, 'tone');
  });

  gap('analyzes at the playhead when the pointer is off the waveform', async ({ app, page }) => {
    const { x, y, below } = await app.timeline();
    await page.mouse.click(x(4.5), y);
    await page.mouse.move(x(4.5), below);
    await readsLater(app, { note: 'A4' }, 'playhead reading');
    await page.mouse.click(x(1), y);
    await page.mouse.move(x(1), below);
    await readsLater(app, { note: '—' }, 'playhead in silence');
  });

  test('A4 Hz field retunes the readout and mirrors into the cents field', async ({ app }) => {
    await hover(app, 5);
    await readsLater(app, { note: 'A4', cents: '0¢' }, 'baseline');
    await app.setField('[data-a4]', 432);
    expect(await app.field('[data-a4]')).toBe('432.00');
    await app.until(async () => (await app.field('[data-a4-cents]')) === '-31.8', 'cents field -31.8');
    await readsLater(app, { note: 'A4', cents: '+32¢' }, '432 Hz reference');
  });

  test('A4 cents field retunes the readout and mirrors into the Hz field', async ({ app }) => {
    await hover(app, 5);
    await app.setField('[data-a4-cents]', -32);
    await app.until(async () => (await app.field('[data-a4]')) === '431.94', 'Hz field 431.94');
    expect(await app.field('[data-a4-cents]')).toBe('-32.0');
    await readsLater(app, { note: 'A4', cents: '+32¢' }, '-32¢ reference');
  });

  test('clamps the reference to ±100¢ on both fields', async ({ app }) => {
    const both = async (hz: string, cents: string) => {
      expect(await app.field('[data-a4]')).toBe(hz);
      expect(await app.field('[data-a4-cents]')).toBe(cents);
    };
    await app.setField('[data-a4]', 500);
    await both('466.16', '100.0');
    await app.setField('[data-a4]', 100);
    await both('415.30', '-100.0');
    await app.setField('[data-a4-cents]', 500);
    await both('466.16', '100.0');
    await app.setField('[data-a4-cents]', -500);
    await both('415.30', '-100.0');
    await app.setField('[data-a4]', 440);
    expect(await app.field('[data-a4-cents]')).toBe('0.0');
  });

  test('A4 fields take 2-decimal Hz and 1-decimal cents and stay in sync', async ({ app }) => {
    await app.setField('[data-a4]', 440.25);
    expect(await app.field('[data-a4]')).toBe('440.25');
    expect(await app.field('[data-a4-cents]')).toBe('1.0'); // 0.98¢
    await app.setField('[data-a4-cents]', 2.5);
    expect(await app.field('[data-a4]')).toBe('440.64');
    expect(await app.field('[data-a4-cents]')).toBe('2.5');
    await app.setField('[data-a4-cents]', -2.5);
    expect(await app.field('[data-a4]')).toBe('439.37');
    expect(await app.field('[data-a4-cents]')).toBe('-2.5');
    await app.setField('[data-a4]', 440.254);
    expect(await app.field('[data-a4]')).toBe('440.25');
    expect(await invalidFields(app)).toEqual([]);
  });

  test('clicking a button commits and blurs the A4 field; Space then toggles play', async ({ app, page, browserName }) => {
    audible(browserName);
    await page.locator('[data-a4]').fill('432');
    await page.locator('[data-play]').click();
    expect(await page.evaluate(() => document.activeElement?.matches('[data-a4]'))).toBe(false);
    expect(await app.field('[data-a4]')).toBe('432.00');
    await app.until(async () => (await app.field('[data-a4-cents]')) === '-31.8', 'cents field -31.8');
    await app.until(async () => (await app.playLabel()) === 'Pause', 'playing');
    await app.space();
    expect(await app.playLabel()).toBe('Play');
    expect(await app.field('[data-a4]')).toBe('432.00');
  });

  test('A4 arrow keys step 0.1 Hz and 1¢ from the current value and clamp', async ({ app, page }) => {
    await app.setField('[data-a4]', 440.25);
    await page.locator('[data-a4]').press('ArrowUp');
    expect(await app.field('[data-a4]')).toBe('440.35');
    expect(await app.field('[data-a4-cents]')).toBe('1.4'); // 1.38¢
    await page.locator('[data-a4]').press('ArrowDown');
    await page.locator('[data-a4]').press('ArrowDown');
    expect(await app.field('[data-a4]')).toBe('440.15');
    await app.setField('[data-a4-cents]', 2.5);
    await page.locator('[data-a4-cents]').press('ArrowUp');
    expect(await app.field('[data-a4-cents]')).toBe('3.5');
    expect(await app.field('[data-a4]')).toBe('440.89');
    await page.locator('[data-a4-cents]').press('ArrowDown');
    await page.locator('[data-a4-cents]').press('ArrowDown');
    expect(await app.field('[data-a4-cents]')).toBe('1.5');
    await app.setField('[data-a4]', 466.1);
    await page.locator('[data-a4]').press('ArrowUp');
    await page.locator('[data-a4]').press('ArrowUp');
    expect(await app.field('[data-a4]')).toBe('466.16');
    await app.setField('[data-a4-cents]', -99.5);
    await page.locator('[data-a4-cents]').press('ArrowDown');
    await page.locator('[data-a4-cents]').press('ArrowDown');
    expect(await app.field('[data-a4-cents]')).toBe('-100.0');
    expect(await app.field('[data-a4]')).toBe('415.30');
    expect(await invalidFields(app)).toEqual([]);
  });

  // The native spinner (the hover buttons at the right edge of the field) steps from `min`, not from the value,
  // unless the app re-aligns min/max, so the test clicks the real buttons (hover first; the outer ~5 px miss them).
  test('A4 spinner buttons step 0.1 Hz and 1¢ from the current value', async ({ app, page }) => {
    const spin = async (selector: string, dir: 1 | -1) => {
      const box = (await page.locator(selector).boundingBox())!;
      await page.mouse.move(box.x + box.width - 10, box.y + box.height / 2);
      await page.mouse.click(box.x + box.width - 10, box.y + box.height * (dir > 0 ? 0.25 : 0.75));
    };
    await app.setField('[data-a4]', 440.25);
    await spin('[data-a4]', 1);
    await app.until(async () => (await app.field('[data-a4]')) === '440.35', `Hz spinner up: ${await app.field('[data-a4]')}`);
    await spin('[data-a4]', -1);
    await spin('[data-a4]', -1);
    await app.until(async () => (await app.field('[data-a4]')) === '440.15', `Hz spinner down: ${await app.field('[data-a4]')}`);
    await app.setField('[data-a4-cents]', 2.5);
    await spin('[data-a4-cents]', 1);
    await app.until(async () => (await app.field('[data-a4-cents]')) === '3.5', `cents spinner up: ${await app.field('[data-a4-cents]')}`);
    expect(await app.field('[data-a4]')).toBe('440.89');
    expect(await invalidFields(app)).toEqual([]);
  });

  // Aligned bounds round outward (466.25 here), so a step past the range must be clamped on the input event itself.
  test('A4 spinner never displays a value beyond ±100¢', async ({ app, page }) => {
    await page.evaluate(() => {
      const seen: boolean[] = []; // whether each value shown after an input event was in range
      Object.assign(window, { seen });
      for (const f of document.querySelectorAll<HTMLInputElement>('[data-a4], [data-a4-cents]')) {
        const [min, max] = 'a4' in f.dataset ? [415.3, 466.16] : [-100, 100];
        f.addEventListener('input', () => seen.push(f.valueAsNumber >= min && f.valueAsNumber <= max));
      }
    });
    const spin = async (selector: string, dir: 1 | -1) => {
      const box = (await page.locator(selector).boundingBox())!;
      await page.mouse.move(box.x + box.width - 10, box.y + box.height / 2);
      await page.mouse.click(box.x + box.width - 10, box.y + box.height * (dir > 0 ? 0.25 : 0.75));
    };
    await app.setField('[data-a4]', 466.15);
    await spin('[data-a4]', 1);
    await app.setField('[data-a4]', 415.31);
    await spin('[data-a4]', -1);
    await app.setField('[data-a4-cents]', 99.6);
    await spin('[data-a4-cents]', 1);
    const seen = await page.evaluate(() => (window as unknown as { seen: boolean[] }).seen);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(Boolean)).toBe(true);
    expect(await invalidFields(app)).toEqual([]);
  });
});

// big file (opt in: E2E_BIG=1; generates a ~50 MB WAV on first use)

test.describe('big file', () => {
  bare('loads and plays a 10-minute file', async ({ app, page, browserName }) => {
    test.skip(!process.env.E2E_BIG, 'set E2E_BIG=1');
    audible(browserName);
    test.setTimeout(180_000);
    const t0 = Date.now();
    await app.load('big10min.wav');
    expect(Date.now() - t0, `load took ${Date.now() - t0} ms`).toBeLessThan(15000);
    expect(await app.text('.time')).toMatch(/\/\s*10:00\.000$/);
    const { x, y } = await app.timeline();
    await page.mouse.move(x(300), y);
    await app.until(async () => (await app.reading()).note !== '—', 'pitch reading');
    await app.space();
    await app.until(async () => (await app.peak()) > 0.1, 'signal');
  });
});
