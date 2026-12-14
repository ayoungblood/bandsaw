import { readFileSync } from 'node:fs';
import type { Locator, Page } from '@playwright/test';
import { readZip } from '../../src/bandsaw/stems/zip.ts';
import type { App } from './bandsaw-support.ts';
import { audible, CHORDS, expect, fixture, sleep, STEMS, stemsZip, test, toneWav, zipBytes } from './bandsaw-support.ts';

test.use({ viewport: { width: 1280, height: 900 } });
test.describe.configure({ timeout: 60_000 });

/** `test` with the fake separator (see separate/fake.ts) and `stems.wav` (a bass and a lead melody) loaded. */
const fake = test.extend({
  file: 'stems.wav',
  page: async ({ page }, use) => {
    await page.addInitScript(() => ((window as unknown as { __bandsawFakeSeparator: true }).__bandsawFakeSeparator = true));
    await use(page);
  },
});
/** An empty page (no file loaded). */
const empty = fake.extend({ file: null });

const LANES = ['Mix', 'Drums', 'Bass', 'Other', 'Vocals', 'Guitar', 'Piano'];
const WITH_STRIP = [false, false, true, true, true, true, true];
const [BASS, OTHER] = [2, 3];

const heads = (page: Page) => page.locator('.heads .head');
const press = (page: Page, kind: 'Mute' | 'Solo', lane: string): Locator => page.getByRole('button', { name: `${kind} ${lane}` });
const download = (page: Page) => page.locator('[data-download-stems]');
const strips = (page: Page) => heads(page).evaluateAll((hs) => hs.map((h) => h.classList.contains('noted')));
const names = (page: Page) => heads(page).locator('.name').allTextContents();

async function separate(page: Page): Promise<void> {
  await page.locator('[data-sep-start]').click();
  await expect(heads(page), 'lanes after separation').toHaveCount(7, { timeout: 15000 });
}

/** Opens a zip and waits for its lanes. */
async function openZip(app: App, name: string, items: Parameters<typeof zipBytes>[0], lanes: number): Promise<void> {
  await app.loadBytes(name, await zipBytes(items));
  await expect(heads(app.page)).toHaveCount(lanes, { timeout: 15000 });
}

const wavItem = (name: string, hz: number, seconds: number, channels = 1) => ({ name, data: toneWav(hz, seconds, { channels }) });

// The encoder against the browser's own decoder

empty.describe('FLAC from the encoder', () => {
  empty('decodes bit-exactly through decodeAudioData, mono and stereo', async ({ page, app }) => {
    void app; // opens the page, so the dev server can serve the module
    const results = await page.evaluate(async () => {
      const { encodeFlac } = (await import('/bandsaw/src/bandsaw/stems/flac.ts' as string)) as typeof import('../../src/bandsaw/stems/flac.ts');
      const rate = 44100;
      const frames = 20000; // five blocks and a short one
      let seed = 12345;
      const noise = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 8) % 65536 - 32768;
      const makers: Record<string, (i: number, c: number) => number> = {
        noise: () => noise(),
        tone: (i, c) => Math.round(12000 * Math.sin((2 * Math.PI * (c ? 330 : 220) * i) / rate)),
        clipped: (i) => (Math.sin((2 * Math.PI * 100 * i) / rate) > 0 ? 32767 : -32768),
        quiet: (i) => (i < 5000 ? 0 : (i % 7) - 3),
      };
      const out: Record<string, number> = {};
      for (const [kind, make] of Object.entries(makers)) {
        for (const channels of [1, 2] as const) {
          const pcm = new Int16Array(frames * channels);
          for (let i = 0; i < frames; i++) for (let c = 0; c < channels; c++) pcm[i * channels + c] = make(i, c);
          const bytes = encodeFlac(pcm, channels, rate);
          const audio = await new OfflineAudioContext(channels, 1, rate).decodeAudioData(bytes.slice().buffer);
          let wrong = audio.length === frames && audio.numberOfChannels === channels ? 0 : -1;
          for (let c = 0; c < channels && wrong >= 0; c++) {
            const data = audio.getChannelData(c);
            // Browsers scale 16-bit to float by 1/32768, or (Chromium) by 1/32767 above zero: either way each integer is recovered exactly.
            for (let i = 0; i < frames; i++) {
              const v = pcm[i * channels + c];
              if (Math.round(data[i] * 32768) !== v && !(v > 0 && Math.round(data[i] * 32767) === v)) wrong++;
            }
          }
          out[`${kind}/${channels}`] = wrong;
        }
      }
      return out;
    });
    expect(results, 'differing samples per case (-1: wrong shape)').toEqual({ 'noise/1': 0, 'noise/2': 0, 'tone/1': 0, 'tone/2': 0, 'clipped/1': 0, 'clipped/2': 0, 'quiet/1': 0, 'quiet/2': 0 });
  });
});

// Download stems, then open the zip

fake.describe('download and re-upload', () => {
  const failing = fake.extend({ allowErrors: true });
  failing('a file that fails to open after separation keeps Download stems and does not re-offer separation', async ({ page, app }) => {
    await separate(page);
    await expect(download(page)).toBeVisible();
    await expect(page.locator('[data-separate]')).toBeHidden();
    await app.pick('broken.mp3', Buffer.from('this is not audio at all, just text'));
    await app.until(() => app.exists('.error'), 'error banner');
    await expect(heads(page), 'the separated session is still loaded').toHaveCount(7);
    await expect(download(page)).toBeVisible();
    await expect(download(page)).toBeEnabled();
    await expect(page.locator('[data-separate]')).toBeHidden();
  });

  fake('Download stems: hidden until separation, then a zip of the original and the stems, and the zip opens as the same session', async ({ page, app, browserName }) => {
    await expect(download(page)).toBeHidden();
    await app.mode('manual');
    await separate(page);
    await expect(download(page)).toBeVisible();
    await expect(download(page)).toBeEnabled();
    await expect(download(page)).toHaveText('Download stems');
    await page.evaluate(() => {
      const button = document.querySelector<HTMLButtonElement>('[data-download-stems]')!;
      const log: string[] = [];
      (window as unknown as { __log: string[] }).__log = log;
      new MutationObserver(() => log.push(`${button.textContent}|${button.disabled}`)).observe(button, { attributes: true, childList: true, characterData: true, subtree: true });
    });

    const [saved] = await Promise.all([page.waitForEvent('download'), download(page).click()]);
    expect(saved.suggestedFilename()).toBe('stems_stems.zip');
    await expect(download(page)).toBeEnabled();
    await expect(download(page)).toHaveText('Download stems');
    const log = await page.evaluate(() => (window as unknown as { __log: string[] }).__log);
    expect(log[0], 'preparing, disabled, as soon as it is clicked').toBe('Preparing stems… 0/6|true');
    expect(log.at(-1)).toBe('Download stems|false');
    expect(log.filter((l) => l.startsWith('Preparing stems… 6/6')).length, 'counts to the end').toBeGreaterThan(0);

    const bytes = readFileSync((await saved.path())!);
    const entries = await readZip(new Blob([bytes]));
    expect(entries.map((e) => e.name)).toEqual(['stems.wav', ...['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'].map((s) => `stems_${s}.flac`)]);
    const files = await Promise.all(entries.map(async (e) => Buffer.from(await e.read())));
    expect(files[0]!.equals(readFileSync(fixture('stems.wav'))), 'the original, byte for byte').toBe(true);

    // The stems decode, and sum back to the original within 16-bit quantization.
    const stems = files.slice(1).map((f) => f.toString('base64'));
    const diff = await page.evaluate(
      async ([original, ...flacs]) => {
        const bin = (b64: string) => Uint8Array.from(atob(b64!), (c) => c.charCodeAt(0));
        const first = bin(flacs[0]!);
        const rate = (first[18]! << 12) | (first[19]! << 4) | (first[20]! >> 4); // STREAMINFO sample rate
        const decode = async (b64: string) => new OfflineAudioContext(2, 1, rate).decodeAudioData(bin(b64).buffer);
        const mix = (await decode(original!)).getChannelData(0);
        const sum = new Float32Array(mix.length);
        const lengths: number[] = [];
        for (const f of flacs) {
          const audio = await decode(f!);
          lengths.push(audio.length);
          audio.getChannelData(0).forEach((v, i) => (sum[i] += v));
        }
        let worst = 0;
        for (let i = 0; i < mix.length; i++) worst = Math.max(worst, Math.abs(sum[i]! - mix[i]!));
        return { worst, same: lengths.every((n) => n === mix.length) };
      },
      [Buffer.from(files[0]!).toString('base64'), ...stems],
    );
    expect(diff.same, 'every stem as long as the original').toBe(true);
    expect(diff.worst, 'sum of stems vs original').toBeLessThan(1e-3);

    // Opening it gives the same lanes, Mix muted, and no automatic offer.
    await app.loadBytes('stems_stems.zip', bytes);
    await expect(heads(page)).toHaveCount(7, { timeout: 15000 });
    await expect(page.locator('.file')).toHaveText('stems_stems.zip');
    expect(await names(page)).toEqual(LANES);
    await expect(press(page, 'Mute', 'Mix')).toHaveAttribute('aria-pressed', 'true');
    for (const lane of LANES.slice(1)) await expect(press(page, 'Mute', lane)).toHaveAttribute('aria-pressed', 'false');
    await expect(download(page)).toBeHidden();
    await expect(page.locator('[data-separate]')).toBeHidden();
    await expect(page.locator('[data-separate-open]')).toBeEnabled();
    expect(await strips(page)).toEqual(WITH_STRIP);
    await app.expectBars(STEMS.bass, { lane: BASS });
    await app.expectBars(STEMS.lead, { lane: OTHER });
    if (browserName !== 'webkit') {
      await app.space();
      await app.until(async () => (await app.peak()) > 0.05, 'the stems play with the Mix muted');
    }

    // "Separate…" replaces the uploaded tracks, and the download is based on the Mix file's name.
    await page.locator('[data-separate-open]').click();
    await expect(page.locator('[data-separate]')).toBeVisible();
    await separate(page);
    await expect(download(page)).toBeVisible();
    const [again] = await Promise.all([page.waitForEvent('download'), download(page).click()]);
    expect(again.suggestedFilename()).toBe('stems_stems.zip');
    const names2 = (await readZip(new Blob([readFileSync((await again.path())!)]))).map((e) => e.name);
    expect(names2[0]).toBe('stems.wav');
    expect(names2).toHaveLength(7);
  });

  fake('loading another file hides the button and cancels a preparation', async ({ page, app }) => {
    await separate(page);
    await expect(download(page)).toBeVisible();
    await app.load('melodyB.wav');
    await expect(download(page)).toBeHidden();
    await expect(heads(page)).toHaveCount(0);
  });
});

// Opening a zip

empty.describe('opening zips', () => {
  empty('a bandsaw zip: mute, solo and volume work, and the Mix stays muted', async ({ page, app, browserName }) => {
    audible(browserName);
    await app.loadBytes('Song.zip', await stemsZip('bands.wav'));
    await expect(heads(page)).toHaveCount(7, { timeout: 15000 });
    expect(await names(page)).toEqual(LANES);
    await expect(page.locator('.file')).toHaveText('Song.zip');
    await app.space();
    await app.until(async () => (await app.peak()) > 0.2, 'the stems are heard');
    await press(page, 'Solo', 'Bass').click();
    await app.until(async () => Math.abs((await app.freq()) - 110) < 6, 'output is the 110 Hz stem');
    await press(page, 'Solo', 'Bass').click();
    await press(page, 'Solo', 'Guitar').click();
    await app.until(async () => Math.abs((await app.freq()) - 3000) < 100, 'output is the 3 kHz stem');
    await page.getByRole('slider', { name: 'Volume Guitar' }).fill('-60');
    await app.until(async () => (await app.peak()) < 0.005, 'silent at -inf');
    await page.getByRole('slider', { name: 'Volume Guitar' }).fill('0');
    await press(page, 'Solo', 'Guitar').click(); // no solo: every unmuted stem plays
    await press(page, 'Mute', 'Guitar').click();
    await app.until(async () => Math.abs((await app.freq()) - 110) < 6, 'a muted lane is silent: only the Bass stem is left');
    for (const lane of ['Drums', 'Bass', 'Other', 'Vocals', 'Piano']) await press(page, 'Mute', lane).click();
    await app.until(async () => (await app.peak()) < 0.01, 'silence with everything muted');
    await press(page, 'Mute', 'Mix').click(); // the original mix
    await app.until(async () => (await app.peak()) > 0.2, 'the Mix track plays when unmuted');
  });

  empty('note strips follow the stems: none for Drums and the Mix, bars for the others', async ({ page, app }) => {
    await app.loadBytes('Song.zip', await stemsZip('stems.wav'));
    await expect(heads(page)).toHaveCount(7, { timeout: 15000 });
    await app.mode('manual');
    expect(await strips(page)).toEqual(WITH_STRIP);
    await app.expectBars(STEMS.bass, { lane: BASS, timeout: 4000 });
    await app.expectBars(STEMS.lead, { lane: OTHER });
  });

  empty('the chord lane reads the stems', async ({ page, app }) => {
    await app.loadBytes('Song.zip', await stemsZip('chords.wav'));
    await expect(heads(page)).toHaveCount(7, { timeout: 15000 });
    await app.mode('manual');
    await app.expectChords(CHORDS.blocks, { timeout: 6000 });
    await expect(page.locator('[data-key]')).toHaveText(CHORDS.key);
  });

  empty('a generic zip: no Mix file, odd names, different lengths and a mono file → summed Mix, labels in order, padded tracks', async ({ page, app, browserName }) => {
    await openZip(
      app,
      'Take 1.zip',
      [
        wavItem('Take 1 - Pad.wav', 220, 6, 2),
        wavItem('Take 1 - Lead 10.wav', 220, 5, 2),
        wavItem('Take 1 - Lead 2.wav', 220, 4), // mono
        wavItem('Take 1 - Bass.wav', 220, 3),
        { name: 'notes/readme.txt', data: Buffer.from('not audio') },
      ],
      5,
    );
    expect(await names(page)).toEqual(['Mix', 'Bass', 'Lead 2', 'Lead 10', 'Pad']);
    await expect(page.locator('.file')).toHaveText('Take 1.zip');
    await expect(page.locator('[data-duration]')).toHaveText('0:06.000'); // the longest
    await expect(press(page, 'Mute', 'Mix')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.error')).toHaveCount(0);
    await expect(download(page)).toBeHidden();
    await expect(page.locator('[data-separate]')).toBeHidden();
    await expect(page.locator('[data-separate-open]')).toBeEnabled();

    // The Mix is the sum: 4 × 0.1 while all play, 1 × 0.1 once only the longest is left (padding is silence).
    audible(browserName);
    await press(page, 'Solo', 'Mix').click();
    await app.seek(0.5);
    await app.space();
    await app.until(async () => (await app.peak()) > 0.05, 'the Mix plays');
    const loud = await app.peakOver(300);
    expect(loud, 'four tracks summed').toBeGreaterThan(0.33);
    expect(loud).toBeLessThan(0.45);
    await app.space();
    await app.seek(5.2);
    await app.space();
    await app.until(async () => (await app.peak()) > 0.03, 'the Mix plays at 5 s');
    await sleep(500); // past the louder audio still in flight
    const quiet = await app.peakOver(250);
    expect(quiet, 'the longest track alone').toBeGreaterThan(0.07);
    expect(quiet).toBeLessThan(0.14);
  });

  empty('a zip with a single audio file opens it as a normal file', async ({ page, app }) => {
    await app.loadBytes('one.zip', await zipBytes([wavItem('folder/Only.wav', 440, 3), { name: 'readme.txt', data: Buffer.from('hi') }]));
    await expect(page.locator('.file')).toHaveText('Only.wav');
    await expect(heads(page)).toHaveCount(0);
    await expect(page.locator('[data-duration]')).toHaveText('0:03.000');
    await expect(page.locator('[data-separate]')).toBeVisible(); // offered as for any file
    await expect(page.locator('.error')).toHaveCount(0);
  });

  empty('an entry that cannot be decoded is skipped and listed, and the rest loads', async ({ page, app }) => {
    app.errors.length = 0;
    await openZip(app, 'Mixed.zip', [wavItem('Take 1 - Pad.wav', 220, 3), wavItem('Take 1 - Lead.wav', 330, 3), { name: 'Take 1 - Broken.wav', data: Buffer.from('this is not audio at all') }], 3);
    expect(await names(page)).toEqual(['Mix', 'Lead', 'Pad']);
    await expect(page.locator('.error')).toHaveText(/Skipped 1 file that couldn’t be decoded: Take 1 - Broken\.wav/);
    await page.locator('.error button').click();
    await expect(page.locator('.error')).toHaveCount(0);
    app.errors.length = 0; // the browser logs the failed decode
  });
});

// Zips that can't be opened

empty.describe('zip errors', () => {
  const rejects = async (app: App, name: string, items: Parameters<typeof zipBytes>[0], message: RegExp) => {
    app.errors.length = 0;
    await app.pick(name, await zipBytes(items));
    await expect(app.page.locator('.error')).toHaveText(message);
    await expect(heads(app.page)).toHaveCount(0);
    await expect(app.page.locator('.wave canvas')).toHaveCount(0);
    await expect(app.page.locator('.file')).toHaveText('No file loaded');
    app.errors.length = 0;
  };

  empty('an empty zip', ({ app }) => rejects(app, 'empty.zip', [], /“empty\.zip” has no audio files/));
  empty('a zip without audio', ({ app }) => rejects(app, 'docs.zip', [{ name: 'a.txt', data: Buffer.from('a') }, { name: '__MACOSX/._a.wav', data: Buffer.from('x') }], /has no audio files/));
  empty('nothing decodable', ({ app }) =>
    rejects(app, 'bad.zip', [{ name: 'a.wav', data: Buffer.from('no') }, { name: 'b.wav', data: Buffer.from('nope') }], /Couldn’t decode any of the audio files in “bad\.zip”: a\.wav, b\.wav/));
  empty('too many tracks', ({ app }) =>
    rejects(app, 'big.zip', Array.from({ length: 16 }, (_, i) => wavItem(`Track ${String(i + 1).padStart(2, '0')}.wav`, 220, 0.2)), /16 audio tracks, but bandsaw opens at most 15/));

  empty('15 tracks are fine', async ({ app, page }) => {
    await openZip(app, 'full.zip', Array.from({ length: 15 }, (_, i) => wavItem(`Track ${String(i + 1).padStart(2, '0')}.wav`, 220, 0.2)), 16);
    await expect(page.locator('.error')).toHaveCount(0);
  });

  empty('a failed zip leaves the previous file loaded', async ({ app, page }) => {
    await app.load('melodyB.wav');
    app.errors.length = 0;
    await app.pick('empty.zip', await zipBytes([]));
    await expect(page.locator('.error')).toHaveText(/has no audio files/);
    await expect(page.locator('.file')).toHaveText('melodyB.wav');
    await expect(page.locator('.wave canvas')).toBeAttached();
  });
});

// Dropping

empty.describe('drop', () => {
  empty('the overlay mentions zips, and a dropped zip opens', async ({ page, app }) => {
    const bytes = await zipBytes([wavItem('Take 1 - Pad.wav', 220, 1), wavItem('Take 1 - Lead.wav', 330, 1)]);
    await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.items.add(new File(['x'], 'x.zip'));
      window.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true }));
    });
    await expect(page.locator('.overlay')).toHaveText('Drop an audio or zip file to open it');
    await page.evaluate((b64) => {
      const dt = new DataTransfer();
      dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'Dropped.zip', { type: 'application/zip' }));
      window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, bytes.toString('base64'));
    await expect(heads(page)).toHaveCount(3, { timeout: 15000 });
    expect(await names(page)).toEqual(['Mix', 'Lead', 'Pad']);
    await expect(page.locator('.overlay')).toHaveCount(0);
    expect(app.errors).toEqual([]);
  });
});
