import { defineConfig, devices } from '@playwright/test';

// Browser tests of the built client and the real server, which each file of tests starts on a database of its own
// (TEST_DATABASE_URL). BROWSER_CHANNEL=chrome uses the installed Google Chrome instead of the Chromium that
// "npx playwright install chromium" downloads.
const channel = process.env.BROWSER_CHANNEL;

export default defineConfig({
  testDir: 'e2e',
  // The tests of one file share a server and its data, so they run in order.
  fullyParallel: false,
  workers: 2,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { ...devices['Desktop Chrome'], ...(channel ? { channel } : {}), locale: 'en-GB', timezoneId: 'Europe/Helsinki', viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce', trace: 'retain-on-failure' },
});
