import type { App } from './bandsaw-support.ts';
import { audible, CLICKS, expect, sleep, test } from './bandsaw-support.ts';

// Tempo grid: Manual and Auto modes, bar.beat readout, snap, tap tempo and the metronome (desktop projects; the
// touch cases live in bandsaw-touch.spec.ts). Grid lines are probed as canvas pixel columns (see `App.gridCols`).
test.use({ viewport: { width: 1400, height: 900 } });
test.describe.configure({ timeout: 60_000 });

const bare = test.extend({ file: null });
const silent = test.extend({ file: 'silence10.wav' });
const clicks = test.extend({ file: 'clicks100.wav' });

const near = (actual: number, expected: number, tolerance: number, what: string): void => {
  expect(Math.abs(actual - expected), `${what}: ${actual} not within ${tolerance} of ${expected}`).toBeLessThanOrEqual(tolerance);
};

/** Bar and beat times in (0, d) for a grid with bar 1 at `offset` (seconds). */
function lines(bpm: number, offset: number, beatsPerBar: number, d = 10): [number[], number[]] {
  const period = 60 / bpm;
  const bars: number[] = [];
  const beats: number[] = [];
  for (let k = Math.floor(-offset / period) - 1; offset + k * period <= d; k += 1) {
    const t = offset + k * period;
    if (t > 0) (((k % beatsPerBar) + beatsPerBar) % beatsPerBar === 0 ? bars : beats).push(t);
  }
  return [bars, beats];
}

const bpmField = (app: App) => app.field('[data-bpm]');
const offsetField = async (app: App) => parseFloat(await app.field('[data-offset]'));
const status = (app: App) => app.page.locator('[data-tempo-status]');
/** Moves the pointer off the canvas so the readout follows the playhead. */
const away = async (app: App) => {
  const tl = await app.timeline();
  await app.page.mouse.move(tl.l + tl.w / 2, tl.below);
};
/** Pointer over `seconds`, then the bar.beat readout. */
const hoverBarBeat = async (app: App, seconds: number): Promise<string> => {
  const { x, y } = await app.timeline();
  await app.page.mouse.move(x(seconds), y);
  await app.page.mouse.move(x(seconds) + 0.5, y); // a real move, in case the pointer was already here
  return app.barBeat();
};
const waitBarBeat = (app: App, seconds: number, expected: string) =>
  expect.poll(() => hoverBarBeat(app, seconds), { message: `bar.beat at ${seconds} s` }).toBe(expected);

// defaults

test.describe('defaults', () => {
  bare('the tempo controls are disabled before a file loads', async ({ app, page }) => {
    await expect(page.locator('[data-tempo]')).toBeVisible();
    await expect(page.locator('[data-tempo-mode]')).toBeDisabled();
    await expect(page.locator('[data-tempo-mode]')).toHaveValue('off');
    const enabled = await page.$$eval('[data-tempo] :is(button, input, select)', (els) => els.filter((e) => !(e as HTMLInputElement).disabled).length);
    expect(enabled, 'enabled tempo controls').toBe(0);
    await expect(page.locator('[data-barbeat]')).toBeHidden();
    expect(app.errors).toEqual([]);
  });

  test('is off after loading: only the mode select is enabled, with no grid or readout', async ({ app, page }) => {
    await expect(page.locator('[data-tempo-mode]')).toBeEnabled();
    await expect(page.locator('[data-tempo-mode]')).toHaveValue('off');
    for (const group of await page.locator('[data-tempo] [data-show]').all()) await expect(group).toBeHidden();
    await expect(page.locator('[data-barbeat]')).toBeHidden();
    await app.expectGrid([], []);
  });

  test('Manual and Auto show their own controls, and Off hides the grid and readout again', async ({ app, page }) => {
    await app.mode('manual');
    for (const sel of ['[data-bpm]', '[data-offset]', '[data-tap]', '[data-set-downbeat]', '[data-nudge="10"]', '[data-sig-num]', '[data-snap]', '[data-click]']) {
      await expect(page.locator(sel), sel).toBeVisible();
    }
    await expect(page.locator('[data-edit-manual]')).toBeHidden();
    await expect(page.locator('[data-tempo-status]')).toBeHidden();
    await expect(page.locator('[data-barbeat]')).toBeVisible();
    expect(await app.barBeat()).toBe('1.1');
    await app.expectGrid(...lines(120, 0, 4));

    await app.mode('auto');
    for (const sel of ['[data-tempo-status]', '[data-half]', '[data-double]', '[data-shift="-1"]', '[data-shift="1"]', '[data-edit-manual]', '[data-sig-num]', '[data-snap]', '[data-click]']) {
      await expect(page.locator(sel), sel).toBeVisible();
    }
    for (const sel of ['[data-bpm]', '[data-offset]', '[data-tap]', '[data-set-downbeat]']) await expect(page.locator(sel), sel).toBeHidden();

    await app.mode('off');
    await expect(page.locator('[data-barbeat]')).toBeHidden();
    await app.expectGrid([], []);
  });
});

// manual

test.describe('manual', () => {
  test('120 BPM in 4/4 draws bar lines every 2 s and beat lines every 0.5 s', async ({ app }) => {
    await app.mode('manual');
    expect(await bpmField(app)).toBe('120');
    expect(await app.field('[data-offset]')).toBe('0.000');
    await app.expectGrid(...lines(120, 0, 4));
    expect((await app.gridCols()).bars.length, 'bars brighter than beats').toBeGreaterThanOrEqual(3);
  });

  test('the offset moves the lines', async ({ app }) => {
    await app.mode('manual');
    await app.setField('[data-offset]', 0.35);
    await app.expectGrid(...lines(120, 0.35, 4));
    await app.setField('[data-offset]', -0.2); // bar 1 before the start: lines still cover the track
    await app.expectGrid(...lines(120, -0.2, 4));
  });

  test('the nudge buttons move the offset by 10, 1, 1 and 10 ms', async ({ app, page }) => {
    await app.mode('manual');
    await app.setField('[data-offset]', 0.5);
    for (const [ms, text] of [['-10', '0.490'], ['-1', '0.489'], ['1', '0.490'], ['10', '0.500']] as const) {
      await page.locator(`[data-nudge="${ms}"]`).click();
      await expect(page.locator('[data-offset]')).toHaveValue(text);
    }
    await app.setField('[data-offset]', 0);
    for (let i = 0; i < 10; i += 1) await page.locator('[data-nudge="10"]').click(); // 100 ms is 14 px at this zoom
    await expect(page.locator('[data-offset]')).toHaveValue('0.100');
    await app.expectGrid(...lines(120, 0.1, 4));
    await page.locator('[data-nudge="-10"]').click();
    await expect(page.locator('[data-offset]')).toHaveValue('0.090');
  });

  test('a tempo button commits a typed field value first', async ({ app, page }) => {
    await app.mode('manual');
    await page.locator('[data-offset]').fill('0.5'); // no Enter, no blur
    await page.locator('[data-nudge="10"]').click();
    await expect(page.locator('[data-offset]')).toHaveValue('0.510');
  });

  test('Set 1 at playhead moves bar 1 to the playhead', async ({ app, page }) => {
    await app.mode('manual');
    await app.seek(3.3);
    await page.locator('[data-set-downbeat]').click();
    const pos = await app.pos();
    near(await offsetField(app), pos, 0.002, 'offset is the playhead');
    near(pos, 3.3, 0.03, 'playhead');
    await away(app);
    await expect.poll(() => app.barBeat(), { message: 'the playhead is on bar 1 beat 1' }).toBe('1.1');
    await app.seek(0.55); // the playhead covers the bar line it sits on
    await app.expectGrid(...lines(120, pos, 4));
  });

  test('BPM is clamped to 20-300, and fractions and invalid entries are handled', async ({ app, page }) => {
    await app.mode('manual');
    await app.setField('[data-bpm]', 500);
    await expect(page.locator('[data-bpm]')).toHaveValue('300');
    await app.expectGrid(...lines(300, 0, 4));
    await app.setField('[data-bpm]', 5);
    await expect(page.locator('[data-bpm]')).toHaveValue('20');
    await app.expectGrid(...lines(20, 0, 4)); // a beat every 3 s, no bar line inside the track
    await app.setField('[data-bpm]', 90.5);
    await expect(page.locator('[data-bpm]')).toHaveValue('90.5');
    await app.expectGrid(...lines(90.5, 0, 4));
    await page.locator('[data-bpm]').fill('');
    await page.locator('[data-bpm]').press('Enter');
    await expect(page.locator('[data-bpm]')).toHaveValue('90.5');
  });

  test('the time signature sets the bar spacing, and the numerator is clamped to 1-16', async ({ app, page }) => {
    await app.mode('manual');
    await app.setField('[data-sig-num]', 3);
    await app.expectGrid(...lines(120, 0, 3)); // a bar every 1.5 s
    await page.locator('[data-sig-unit]').selectOption('8'); // the denominator only labels: BPM still counts one beat
    await app.expectGrid(...lines(120, 0, 3));
    await app.setField('[data-sig-num]', 99);
    await expect(page.locator('[data-sig-num]')).toHaveValue('16');
    await app.setField('[data-sig-num]', 0);
    await expect(page.locator('[data-sig-num]')).toHaveValue('1');
    await app.expectGrid(...lines(120, 0, 1)); // every beat is a bar
  });

  test('the bar.beat readout follows the playhead and the pointer, in 4/4 and 3/4', async ({ app }) => {
    await app.mode('manual');
    await app.seek(2.7); // beat 5.4: bar 2, beat 2
    await away(app);
    await expect.poll(() => app.barBeat(), { message: 'playhead readout' }).toBe('2.2');
    await waitBarBeat(app, 7.3, '4.3');
    await waitBarBeat(app, 0.2, '1.1');
    await away(app);
    await expect.poll(() => app.barBeat(), { message: 'back to the playhead' }).toBe('2.2');
    await app.setField('[data-sig-num]', 3); // beat 5 is bar 2, beat 3
    await expect.poll(() => app.barBeat()).toBe('2.3');
    await waitBarBeat(app, 7.3, '5.3'); // beat 14: bar 5, beat 3
  });

  test('bars before the offset are numbered 0, -1, ...', async ({ app }) => {
    await app.mode('manual');
    await app.setField('[data-offset]', 2);
    await waitBarBeat(app, 0.3, '0.1');
    await waitBarBeat(app, 1.7, '0.4');
    await waitBarBeat(app, 2.2, '1.1');
    await app.setField('[data-offset]', 5);
    await waitBarBeat(app, 1.2, '−1.1'); // U+2212, as the cents readout
    await waitBarBeat(app, 3.2, '0.1');
    await waitBarBeat(app, 5.2, '1.1');
  });
});

// snap

test.describe('snap', () => {
  test.beforeEach(async ({ app }) => {
    await app.mode('manual'); // 120 BPM, bar 1 at 0: beats every 0.5 s, bars every 2 s; snap defaults to Beat
  });

  const select = async (app: App, a: number, b: number, alt = false) => {
    const { x, y } = await app.timeline();
    if (alt) await app.page.keyboard.down('Alt');
    await app.drag(x(a), y, x(b), y);
    if (alt) await app.page.keyboard.up('Alt');
    return (await app.region())!;
  };
  const expectRegion = (actual: [number, number], expected: [number, number], tolerance = 0.002) => {
    near(actual[0], expected[0], tolerance, 'A');
    near(actual[1], expected[1], tolerance, 'B');
  };

  test('a drag-select snaps to the nearest beat', async ({ app }) => {
    expect(await app.page.locator('[data-snap]').inputValue()).toBe('beat');
    expectRegion(await select(app, 2.15, 4.3), [2, 4.5]);
  });

  for (const [res, a, b, expected] of [
    ['bar', 2.3, 5.3, [2, 6]],
    ['half', 2.15, 4.35, [2.25, 4.25]],
    ['quarter', 2.13, 4.35, [2.125, 4.375]],
  ] as const) {
    test(`snaps to the ${res} resolution`, async ({ app, page }) => {
      await page.locator('[data-snap]').selectOption(res);
      expectRegion(await select(app, a, b), [...expected]);
    });
  }

  test('Alt bypasses snap during a mouse drag', async ({ app }) => {
    const [a, b] = await select(app, 2.15, 4.3, true);
    near(a, 2.15, 0.02, 'A unsnapped');
    near(b, 4.3, 0.02, 'B unsnapped');
  });

  test('Off disables snap', async ({ app, page }) => {
    await page.locator('[data-snap]').selectOption('off');
    const [a, b] = await select(app, 2.15, 4.3);
    near(a, 2.15, 0.02, 'A unsnapped');
    near(b, 4.3, 0.02, 'B unsnapped');
  });

  test('does not snap with the tempo mode Off', async ({ app }) => {
    await app.mode('off');
    const [a, b] = await select(app, 2.15, 4.3);
    near(a, 2.15, 0.02, 'A unsnapped');
    near(b, 4.3, 0.02, 'B unsnapped');
  });

  test('[ and ] snap the playhead, but seeking never does', async ({ app, page }) => {
    await app.seek(2.2);
    near(await app.pos(), 2.2, 0.02, 'the seek is not snapped');
    await page.keyboard.press('[');
    await app.seek(4.8);
    near(await app.pos(), 4.8, 0.02, 'the seek is not snapped');
    await page.keyboard.press(']');
    expectRegion((await app.region())!, [2, 5]);
    await page.locator('[data-snap]').selectOption('bar');
    await app.seek(5.3);
    near(await app.pos(), 5.3, 0.02, 'the seek is not snapped at bar resolution');
    await page.keyboard.press(']');
    expectRegion((await app.region())!, [2, 6]);
    await page.locator('[data-snap]').selectOption('off');
    await app.seek(3.3);
    const pos = await app.pos();
    await page.keyboard.press(']');
    near((await app.region())![1], pos, 0.002, 'B at the playhead');
  });

  test('a short drag whose ends snap together makes a one-step loop in the drag direction', async ({ app }) => {
    expectRegion(await select(app, 2.05, 2.15), [2, 2.5]);
    expectRegion(await select(app, 3.15, 3.05), [3, 3.5].map((t) => t - 0.5) as [number, number]); // leftwards: [2.5, 3.0]
  });

  test('B snaps strictly after A and A strictly before B', async ({ app, page }) => {
    const { x, y } = await app.timeline();
    expectRegion(await select(app, 2, 4), [2, 4]);
    await app.drag(x(4), y, x(1.8), y, 5); // B marker dragged before A: stays one grid point after it
    expectRegion((await app.region())!, [2, 2.5]);
    await app.drag(x(2.5), y, x(4), y, 5); // put B back
    await app.drag(x(2), y, x(4.2), y, 5); // A marker dragged past B: stays on the last grid point before it
    expectRegion((await app.region())!, [3.5, 4]);
    await page.keyboard.press('Escape');
  });

  test('] just after A and [ just before B keep the loop one step long', async ({ app, page }) => {
    await app.seek(2.1);
    await page.keyboard.press('[');
    await app.seek(2.15);
    await page.keyboard.press(']'); // 2.0 would equal A: next grid point instead
    expectRegion((await app.region())!, [2, 2.5]);
    await page.keyboard.press('Escape');
    await app.seek(3.9);
    await page.keyboard.press(']');
    await app.seek(3.85);
    await page.keyboard.press('['); // 4.0 would equal B: last grid point before B
    expectRegion((await app.region())!, [3.5, 4]);
  });

  test('dragging a marker snaps it, and Alt bypasses', async ({ app }) => {
    const { x, y } = await app.timeline();
    expectRegion(await select(app, 2, 4), [2, 4]);
    await app.drag(x(4), y, x(5.35), y, 5); // B marker
    expectRegion((await app.region())!, [2, 5.5]);
    await app.drag(x(2), y, x(1.2), y, 5); // A marker
    expectRegion((await app.region())!, [1, 5.5]);
    await app.page.keyboard.down('Alt');
    await app.drag(x(5.5), y, x(6.35), y, 5);
    await app.page.keyboard.up('Alt');
    near((await app.region())![1], 6.35, 0.02, 'B unsnapped with Alt');
  });
});

// tap tempo

/** Taps `count` times, `intervalMs` apart on an absolute schedule (no drift), from inside the page for steady timing. */
async function tap(app: App, count: number, intervalMs: number, via: 'key' | 'button'): Promise<{ afterThree: string; last: number }> {
  return app.page.evaluate(
    async ({ count, intervalMs, via }) => {
      const pos = () => {
        const m = document.querySelector('[data-position]')!.textContent!.match(/(\d+):(\d+)\.(\d+)/)!;
        return +m[1]! * 60 + +m[2]! + +m[3]! / 1000;
      };
      const button = document.querySelector('[data-tap]')!;
      const start = performance.now();
      let afterThree = '';
      let last = 0;
      for (let i = 0; i < count; i += 1) {
        const wait = start + i * intervalMs - performance.now();
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
        if (via === 'key') document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 't', bubbles: true }));
        else button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse', button: 0 }));
        last = pos();
        if (i === 2) afterThree = document.querySelector<HTMLInputElement>('[data-bpm]')!.value;
      }
      return { afterThree, last };
    },
    { count, intervalMs, via },
  );
}

test.describe('tap tempo', () => {
  const play = async (app: App) => {
    await app.page.locator('[data-play]').click();
    await app.until(async () => (await app.pos()) > 0.15, 'playing');
  };

  for (const via of ['key', 'button'] as const) {
    silent(`${via === 'key' ? 'T' : 'the Tap button'} sets the BPM from the 4th tap and aligns a beat to the last one`, async ({ app }) => {
      await app.mode('manual');
      await play(app);
      const { afterThree, last } = await tap(app, 6, 600, via); // 100 BPM
      expect(afterThree, 'fewer than 4 taps change nothing').toBe('120');
      await app.space();
      const bpm = parseFloat(await bpmField(app));
      near(bpm, 100, 2, 'BPM');
      // The beat nearest the last tap sits on it (the position read-out lags the real tap by a frame or two).
      const period = 60 / bpm;
      const off = (((last - (await offsetField(app))) % period) + period) % period;
      near(Math.min(off, period - off), 0, 0.05, 'last tap vs beat');
    });
  }

  silent('real key presses and button clicks also set the BPM (loose: Playwright adds latency per input)', async ({ app, page }) => {
    await app.mode('manual');
    await play(app);
    // The BPM should match the interval Playwright actually achieved (its median), not the 600 ms it asked for.
    const measure = async (act: () => Promise<unknown>): Promise<number> => {
      const stamps: number[] = [];
      for (let i = 0; i < 6; i += 1) {
        await act();
        stamps.push(Date.now());
        await sleep(600);
      }
      const gaps = stamps.slice(1).map((t, i) => t - stamps[i]!).sort((a, b) => a - b);
      return 60000 / gaps[gaps.length >> 1]!;
    };
    near(parseFloat(await bpmField(app)) || 0, 120, 0, 'starts at 120');
    const keys = await measure(() => page.keyboard.press('t'));
    near(parseFloat(await bpmField(app)), keys, 8, 'BPM from T presses');
    await app.setField('[data-bpm]', 120);
    const buttons = await measure(() => page.locator('[data-tap]').click());
    near(parseFloat(await bpmField(app)), buttons, 8, 'BPM from Tap clicks');
  });

  silent('is ignored while paused (track time is not advancing)', async ({ app }) => {
    await app.mode('manual');
    await tap(app, 6, 300, 'key');
    expect(await bpmField(app)).toBe('120');
    expect(await app.field('[data-offset]')).toBe('0.000');
  });

  silent('is ignored outside Manual mode', async ({ app }) => {
    await app.mode('off');
    await play(app);
    await tap(app, 6, 600, 'key');
    await app.mode('manual');
    expect(await bpmField(app), 'tapped in Off').toBe('120');
    await app.mode('auto'); // silence: nothing to detect, but the mode is Auto
    await tap(app, 6, 600, 'key');
    await app.mode('manual');
    expect(await bpmField(app), 'tapped in Auto').toBe('120');
    expect(await app.field('[data-offset]')).toBe('0.000');
  });
});

// auto

/** Auto on the click-track fixture in 3/4; resolves once the first result is in. */
async function autoClicks(app: App): Promise<void> {
  await app.mode('auto');
  await app.setField('[data-sig-num]', 3);
  await expect(status(app)).toHaveText(/^\d+\.\d BPM$/, { timeout: 20000 });
}
const averageBpm = async (app: App) => parseFloat((await status(app).innerText()).replace(/ BPM$/, ''));
/** Bar and beat lines of the fixture, or of a correction of it: bar 1 at `downbeat`, a beat every 60/bpm s. */
const autoLines = (bpm: number, downbeat = CLICKS.downbeat) => lines(bpm, downbeat, 3, CLICKS.seconds);
const SLACK = { seconds: 0.015 }; // detected beats sit within a few ms of the truth; the line probe is in device px

test.describe('auto', () => {
  clicks('detects the tempo and downbeat of a 100 BPM 3/4 click track', async ({ app, page }) => {
    await app.mode('auto');
    await expect(status(app)).toHaveText('Analyzing…');
    await expect(page.locator('[data-low-confidence]')).toBeHidden();
    await app.setField('[data-sig-num]', 3);
    await expect(status(app)).toHaveText(/^\d+\.\d BPM$/, { timeout: 20000 });
    near(await averageBpm(app), CLICKS.bpm, 1, 'average BPM');
    await expect(page.locator('[data-low-confidence]')).toBeHidden();
    await app.expectGrid(...autoLines(CLICKS.bpm), SLACK);
    expect(await app.barBeat()).toMatch(/^\d+\.[123]$/);
  });

  clicks('a different time signature re-picks the downbeat without re-analysing', async ({ app }) => {
    await autoClicks(app);
    await app.setField('[data-sig-num]', 4);
    await expect(status(app)).toHaveText(/^\d+\.\d BPM$/);
    const four = await app.gridCols();
    await app.setField('[data-sig-num]', 3);
    await app.expectGrid(...autoLines(CLICKS.bpm), SLACK);
    expect(four.bars.length, 'bar lines in 4/4').toBeGreaterThan(0);
  });

  clicks('×2, ÷2 change the lines and the BPM', async ({ app, page }) => {
    await autoClicks(app);
    await page.locator('[data-double]').click();
    await expect.poll(() => averageBpm(app)).toBeGreaterThan(199);
    near(await averageBpm(app), 2 * CLICKS.bpm, 2, '×2 BPM');
    await app.expectGrid(...autoLines(2 * CLICKS.bpm), SLACK);
    await page.locator('[data-half]').click(); // back to the detected pulses
    await expect.poll(() => averageBpm(app)).toBeLessThan(101.5);
    near(await averageBpm(app), CLICKS.bpm, 1, '×2 then ÷2 BPM');
    await app.expectGrid(...autoLines(CLICKS.bpm), SLACK);
    await page.locator('[data-half]').click();
    await expect.poll(() => averageBpm(app)).toBeLessThan(51);
    near(await averageBpm(app), CLICKS.bpm / 2, 0.5, '÷2 BPM');
    await app.expectGrid(...autoLines(CLICKS.bpm / 2), SLACK); // the downbeat's beat is kept
  });

  clicks('the downbeat shift moves bar 1 by one beat', async ({ app, page }) => {
    await autoClicks(app);
    const beat = 60 / CLICKS.bpm;
    await page.locator('[data-shift="1"]').click();
    await app.expectGrid(...autoLines(CLICKS.bpm, CLICKS.downbeat + beat), SLACK);
    await page.locator('[data-shift="-1"]').click();
    await app.expectGrid(...autoLines(CLICKS.bpm), SLACK);
    await page.locator('[data-shift="-1"]').click();
    await app.expectGrid(...autoLines(CLICKS.bpm, CLICKS.downbeat - beat), SLACK);
    near(await averageBpm(app), CLICKS.bpm, 1, 'BPM is unchanged by shifting');
  });

  clicks('Edit in Manual switches mode and pre-fills the BPM and offset from the fit', async ({ app, page }) => {
    await autoClicks(app);
    await page.locator('[data-edit-manual]').click();
    await expect(page.locator('[data-tempo-mode]')).toHaveValue('manual');
    await expect(page.locator('[data-bpm]')).toBeVisible();
    await expect(page.locator('[data-edit-manual]')).toBeHidden();
    near(parseFloat(await bpmField(app)), CLICKS.bpm, 0.5, 'BPM');
    const offset = await offsetField(app);
    const bar = CLICKS.barSeconds;
    const phase = (((offset - CLICKS.downbeat) % bar) + bar) % bar;
    near(Math.min(phase, bar - phase), 0, 0.02, `offset ${offset} is a downbeat`);
    await app.expectGrid(...autoLines(CLICKS.bpm), SLACK); // the straight-line fit sits on the click track
  });

  clicks('survives switching away and back', async ({ app, page }) => {
    await autoClicks(app);
    await app.mode('off');
    await app.expectGrid([], []);
    await app.mode('auto');
    await expect(status(app)).toHaveText(/^\d+\.\d BPM$/);
    await app.expectGrid(...autoLines(CLICKS.bpm), SLACK);
    await expect(page.locator('[data-low-confidence]')).toBeHidden();
  });

  test('noise finishes analysis without failing, normally with the low-confidence badge', async ({ app, page }) => {
    await app.load('noise10.wav');
    await app.mode('auto');
    await expect(status(app)).not.toHaveText('Analyzing…', { timeout: 20000 });
    const text = await status(app).innerText();
    const badge = await page.locator('[data-low-confidence]').isVisible();
    expect(badge || text === 'No beats found', `status "${text}", badge ${badge}`).toBe(true);
    expect(text).not.toBe('Analysis failed');
  });

  bare.extend({ allowErrors: true })('a failed analysis shows Retry, which runs it again', async ({ app, page }) => {
    const worker = '**/tempo.worker*';
    await page.route(worker, (route) => route.abort());
    await app.load('clicks100.wav');
    await app.mode('auto');
    await expect(status(app)).toHaveText('Analysis failed', { timeout: 20000 });
    await expect(page.locator('[data-retry]')).toBeVisible();
    await expect(page.locator('[data-retry]')).toBeEnabled();
    await page.unroute(worker);
    await page.locator('[data-retry]').click();
    await expect(status(app)).toHaveText(/^\d+\.\d BPM$/, { timeout: 20000 });
    await expect(page.locator('[data-retry]')).toBeHidden();
  });

  test('a beatless file says so: no grid, no readout, no clicks, and the corrections are disabled', async ({ app, page }) => {
    await app.load('silence10.wav');
    await app.mode('auto');
    await expect(status(app)).toHaveText('No beats found', { timeout: 20000 });
    await app.expectGrid([], []);
    await expect(page.locator('[data-barbeat]')).toBeHidden();
    for (const sel of ['[data-double]', '[data-half]', '[data-shift="-1"]', '[data-shift="1"]', '[data-edit-manual]']) await expect(page.locator(sel), sel).toBeDisabled();
    await page.locator('[data-click]').click(); // silent file: any click would show at the master output
    await page.locator('[data-play]').click();
    await app.until(async () => (await app.pos()) > 0.2, 'playing');
    expect(await app.peakOver(1500), 'no clicks without beats').toBeLessThan(1e-4);
  });

  clicks('÷2 is refused below 20 BPM', async ({ app, page }) => {
    await autoClicks(app);
    for (let i = 0; i < 3; i += 1) await page.locator('[data-half]').click(); // 50, 25, then 12.5 is refused
    await expect.poll(() => averageBpm(app)).toBeLessThan(26);
    near(await averageBpm(app), CLICKS.bpm / 4, 0.5, '÷2 ÷2, third refused');
  });

  clicks('Auto to Manual pre-fills from the fit unless Manual was edited; Off to Manual never does', async ({ app, page }) => {
    await autoClicks(app);
    await app.mode('manual');
    await expect.poll(async () => parseFloat(await bpmField(app))).toBeGreaterThan(99);
    near(parseFloat(await bpmField(app)), CLICKS.bpm, 0.5, 'BPM pre-filled');
    await app.load('clicks100.wav'); // resets the tempo values and the edited flag; the mode stays Manual
    await expect(page.locator('[data-bpm]')).toHaveValue('120'); // the load (which resolves early when a file is already shown) has finished
    await app.mode('auto');
    await expect(status(app)).toHaveText(/^\d+\.\d BPM$/, { timeout: 20000 });
    await app.mode('off');
    await app.mode('manual');
    expect(await bpmField(app), 'Off to Manual leaves the defaults').toBe('120');
    await app.setField('[data-bpm]', 90); // an edit
    await app.mode('auto');
    await expect(status(app)).toHaveText(/^\d+\.\d BPM$/);
    await app.mode('manual');
    expect(await bpmField(app), 'edited Manual is kept').toBe('90');
    await app.mode('auto');
    await page.locator('[data-edit-manual]').click(); // Edit in Manual always pre-fills
    await expect.poll(async () => parseFloat(await bpmField(app))).toBeGreaterThan(99);
  });

  clicks('loading a new file resets tempo values but keeps the mode, signature, snap and click', async ({ app, page }) => {
    await app.mode('manual');
    await app.setField('[data-bpm]', 90);
    await app.setField('[data-offset]', 0.5);
    await app.setField('[data-sig-num]', 3);
    await page.locator('[data-sig-unit]').selectOption('8');
    await page.locator('[data-snap]').selectOption('bar');
    await page.locator('[data-click]').click();
    await app.load('harm110.wav');
    await expect(page.locator('[data-bpm]')).toHaveValue('120');
    await expect(page.locator('[data-offset]')).toHaveValue('0.000');
    await expect(page.locator('[data-tempo-mode]')).toHaveValue('manual');
    await expect(page.locator('[data-sig-num]')).toHaveValue('3');
    await expect(page.locator('[data-sig-unit]')).toHaveValue('8');
    await expect(page.locator('[data-snap]')).toHaveValue('bar');
    await expect(page.locator('[data-click]')).toHaveAttribute('aria-pressed', 'true');
    await app.expectGrid(...lines(120, 0, 3));
  });

  clicks('loading a new file drops Auto results and corrections, and analyses again', async ({ app, page }) => {
    await autoClicks(app);
    await page.locator('[data-double]').click();
    await expect.poll(() => averageBpm(app)).toBeGreaterThan(199);
    await app.load('clicks100.wav');
    await expect(page.locator('[data-tempo-mode]')).toHaveValue('auto');
    await expect.poll(() => averageBpm(app), { message: 'a fresh result without the ×2 correction', timeout: 20000 }).toBeLessThan(101.5);
    near(await averageBpm(app), CLICKS.bpm, 1, 'BPM');
  });
});

// metronome (audible: skipped on WebKit, which can't be muted)

type Click = { at: number; peak: number };
/** One entry per click: rescheduling after a resync leaves earlier, stopped duplicates within ~50 ms. */
const distinct = (all: Click[]): Click[] => {
  const sorted = [...all].sort((a, b) => a.at - b.at);
  return sorted.filter((c, i) => i === sorted.length - 1 || sorted[i + 1]!.at - c.at > 0.05);
};

test.describe('metronome', () => {
  silent.beforeEach(({ browserName }) => audible(browserName));

  silent('clicks are audible while playing with Click on, and silent when off or paused', async ({ app, page }) => {
    await app.mode('manual'); // 120 BPM
    const click = page.locator('[data-click]');
    await expect(click).toHaveAttribute('aria-pressed', 'false');
    await click.click();
    await expect(click).toHaveAttribute('aria-pressed', 'true');
    await expect(click).toHaveClass(/\bon\b/);
    await page.locator('[data-play]').click();
    await app.until(async () => (await app.pos()) > 0.2, 'playing');
    await app.until(async () => (await app.peakOver(600)) > 0.1, 'clicks at the master output');

    await click.click();
    await expect(click).toHaveAttribute('aria-pressed', 'false');
    await app.peakOver(400); // a click scheduled before the toggle may still ring
    expect(await app.peakOver(1500), 'silent with Click off').toBeLessThan(1e-4);

    await click.click();
    await app.until(async () => (await app.peakOver(600)) > 0.1, 'clicks again');
    await app.space();
    await expect(page.locator('[data-play]')).toHaveText('Play');
    await app.peakOver(400);
    expect(await app.peakOver(1500), 'silent while paused').toBeLessThan(1e-4);
    await app.space();
    await app.until(async () => (await app.peakOver(600)) > 0.1, 'clicks after resuming');
  });

  silent('the click level scales the click, and there are no clicks with the tempo mode Off', async ({ app, page }) => {
    await app.mode('manual');
    await page.locator('[data-click]').click();
    await page.locator('[data-click-level]').fill('0.1');
    await page.locator('[data-play]').click();
    await app.until(async () => (await app.pos()) > 0.2, 'playing');
    await app.until(async () => (await app.peakOver(800)) > 0.01, 'soft clicks');
    const soft = await app.peakOver(1200);
    expect(soft, 'level 0.1 keeps clicks under 0.1').toBeLessThan(0.1);
    await page.locator('[data-click-level]').fill('1');
    const loud = await app.peakOver(1200);
    expect(loud, `level 1 (${loud}) louder than level 0.1 (${soft})`).toBeGreaterThan(soft * 3);
    await app.mode('off');
    await app.peakOver(400);
    expect(await app.peakOver(1500), 'no grid, no clicks').toBeLessThan(1e-4);
  });

  for (const rate of [1, 0.5]) {
    silent(`click times match the beats at ${rate}× (accent on bar 1)`, async ({ app, page }) => {
      await app.mode('manual');
      await app.setField('[data-offset]', 0.25);
      if (rate !== 1) await app.setRange('[data-rate]', rate);
      await page.locator('[data-click]').click();
      await page.locator('[data-play]').click();
      await app.until(async () => (await app.pos()) > 0.2, 'playing');
      await app.until(async () => distinct((await app.clickLog()).clicks).length >= 5, 'five clicks scheduled', 15000);
      // Sample context time against the playhead: a beat at track time t is heard at ctx = (now - pos) + t / rate.
      const { ctx, pos } = await page.evaluate(() => {
        const w = window as unknown as { __ctxTime: () => number };
        const m = document.querySelector('[data-position]')!.textContent!.match(/(\d+):(\d+)\.(\d+)/)!;
        return { ctx: w.__ctxTime(), pos: +m[1]! * 60 + +m[2]! + +m[3]! / 1000 };
      });
      const clicks = distinct((await app.clickLog()).clicks).filter((c) => c.at > 0);
      const quiet = Math.min(...clicks.map((c) => c.peak));
      const isAccent = (c: Click) => c.peak > quiet * 1.3; // the accent buffer peaks ~1.7x the normal one
      const period = 0.5 / rate;
      for (const [i, c] of clicks.slice(1).entries()) near(c.at - clicks[i]!.at, period, 0.004, `interval ${i}`);
      let accents = 0;
      for (const c of clicks) {
        const track = pos + (c.at - ctx) * rate; // track time of the beat this click sounds for
        const k = Math.round((track - 0.25) / 0.5);
        near(track, 0.25 + k * 0.5, 0.08, `click at ctx ${c.at.toFixed(3)} vs beat ${k}`); // the position read-out lags a frame
        expect(isAccent(c), `click for beat ${k}`).toBe(((k % 4) + 4) % 4 === 0);
        accents += isAccent(c) ? 1 : 0;
      }
      expect(accents, 'at least one accented click').toBeGreaterThan(0);
    });
  }
});
