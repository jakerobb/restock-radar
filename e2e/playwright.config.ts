import { defineConfig, devices } from '@playwright/test';

// The end-to-end tests run the real server (serve.sh: the binary build-server.sh
// built, on a database loaded from fixture.sql) and drive the web UI in Chromium.
// See README.md. playwright.preview.config.ts runs them against a PR preview.

const port = 18080;
const ci = !!process.env.CI;

/** The headers Authelia would add for a user in these groups (config.yaml's roles). */
function as(user: string, groups: string[]) {
  return { 'Remote-User': user, 'Remote-Name': user, 'Remote-Groups': groups.join(',') };
}

export default defineConfig({
  testDir: 'tests',
  fullyParallel: true,
  forbidOnly: ci,
  // One retry in CI, with a trace of it: a test that passes only then is flaky, and the
  // report says so. None locally, so flakiness shows.
  retries: ci ? 1 : 0,
  workers: ci ? 2 : undefined,
  reporter: ci ? [['github'], ['html', { open: 'never' }]] : [['list'], ['html', { open: 'on-failure' }]],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    // A page that takes more than 5 seconds isn't healthy. expect() already gives
    // up after 5; without these, a click, fill or page load waits out the
    // whole 30-second test timeout instead.
    actionTimeout: 5_000,
    navigationTimeout: 5_000,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    // The data's own times and the store's prices are American unless a test says otherwise.
    locale: 'en-US',
    timezoneId: 'America/New_York',
  },
  projects: [
    // Somebody behind the proxy with no role: may read, may change nothing.
    {
      name: 'viewer',
      use: { ...devices['Desktop Chrome'], extraHTTPHeaders: as('e2e-viewer', []) },
      testIgnore: /\.admin\.spec\.ts$/,
    },
    // The owner: every permission.
    {
      name: 'admin',
      use: { ...devices['Desktop Chrome'], extraHTTPHeaders: as('e2e-admin', ['admins']) },
      testMatch: /\.admin\.spec\.ts$/,
    },
  ],
  webServer: {
    command: './serve.sh',
    url: `http://127.0.0.1:${port}/health`,
    reuseExistingServer: !ci,
    timeout: 30_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
