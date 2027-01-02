import { defineConfig, devices } from '@playwright/test';

// The tests tagged @monitor, against the live public site. monitor/browser.ts
// runs this every hour and sets the MONITOR_ variables; see monitor/README.md.

export default defineConfig({
  testDir: 'tests',
  grep: /@monitor/,
  outputDir: process.env.MONITOR_OUTPUT,
  fullyParallel: true,
  workers: 2,
  // monitor/run.ts runs it all again after a failure, a while later.
  retries: 0,
  reporter: [['list'], ['json', { outputFile: process.env.MONITOR_REPORT ?? 'test-results/monitor.json' }]],
  // Slower than the other configs allow: this is over the internet, and it
  // shouldn't wake anybody over one slow answer.
  expect: { timeout: 10_000 },
  use: {
    ...devices['Desktop Chrome'],
    baseURL: process.env.MONITOR_SITE || 'https://restock-radar.dev',
    actionTimeout: 10_000,
    navigationTimeout: 15_000,
    locale: 'en-US',
    timezoneId: 'America/New_York',
  },
});
