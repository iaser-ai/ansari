import { defineConfig, devices } from '@playwright/test';
import { SITE } from './e2e/addresses.mjs';

/**
 * End-to-end tests of the web export (#263). See "End-to-end tests" in README.md.
 *
 * One worker: the API's address is baked into the export, so there is one mock.
 * No retries: a test that passes the second time is a test to look at.
 */
export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/check-export.ts',
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  timeout: 60_000,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: SITE,
    locale: 'en-US',
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', testIgnore: 'phone.spec.ts', use: { ...devices['Desktop Chrome'] } },
    // An iPhone's size and touch in desktop WebKit. Not Safari on a phone.
    { name: 'phone', testMatch: 'phone.spec.ts', use: { ...devices['iPhone 15'] } },
  ],
});
