import { defineConfig } from '@playwright/test';

// The journeys run against a stack that is already up, behind Caddy like the real one.
const executablePath = process.env.E2E_CHROMIUM_PATH;

export default defineConfig({
  testDir: 'e2e',
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  reporter: 'list',
  expect: { timeout: 10_000 },
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost',
    // For a stack with a certificate of its own, as the simulated server has.
    ignoreHTTPSErrors: process.env.E2E_IGNORE_HTTPS_ERRORS === 'true',
    // A browser already on the machine, where fetching Playwright's own is not wanted.
    ...(executablePath ? { launchOptions: { executablePath } } : {}),
  },
  projects: [
    { name: 'phone', use: { viewport: { width: 375, height: 812 } } },
    { name: 'desktop', use: { viewport: { width: 1280, height: 900 } } },
  ],
});
