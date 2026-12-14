import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.PW_PORT ?? 4399);
const muteChrome = { channel: 'chrome', launchOptions: { args: ['--mute-audio'] } };
// The mobile projects run only the touch spec; the desktop projects skip it.
const touch = /bandsaw-touch\.spec\.ts$/;

export default defineConfig({
  testDir: './tests/browser',
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: { baseURL: `http://127.0.0.1:${port}`, trace: 'retain-on-failure' },
  projects: [
    // The specs play real notes, so output is muted. WebKit cannot be muted; the specs that sound skip it (see `audible` in bandsaw-support.ts).
    { name: 'chromium', testIgnore: touch, use: { ...devices['Desktop Chrome'], ...muteChrome } },
    { name: 'firefox', testIgnore: touch, use: { ...devices['Desktop Firefox'], launchOptions: { firefoxUserPrefs: { 'media.volume_scale': '0.0' } } } },
    { name: 'webkit', testIgnore: touch, use: { ...devices['Desktop Safari'] } },
    { name: 'mobile-chromium', testMatch: touch, use: { ...devices['Pixel 7'], ...muteChrome } },
    { name: 'mobile-webkit', testMatch: touch, use: { ...devices['iPhone 15'] } },
  ],
  webServer: {
    command: `node node_modules/astro/bin/astro.mjs dev --ignore-lock --host 127.0.0.1 --port ${port}`,
    url: `http://127.0.0.1:${port}/bandsaw/`,
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
