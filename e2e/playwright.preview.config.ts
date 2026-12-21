import { defineConfig, devices } from '@playwright/test';
import type { BasicAuth } from './tests/test';

// The same tests against a pull request's preview on the homelab cluster: the
// PR's Docker image, on a copy of last night's full production database, in
// every region, behind the Gateway and Authelia. CI runs them from the
// in-cluster runners once the preview runs the PR's commit (preview.yml's e2e
// job). See README.md's "Against a preview".
//
//   PREVIEW_URL           the web UI, https://pr<N>-restock-radar.jakerobb.org
//   PREVIEW_SITE_URL      the public site, https://pr<N>-restock-radar-dev.jakerobb.org
//   PREVIEW_E2E_PASSWORD  Authelia's preview-e2e user's, sent as HTTP Basic auth
//                         to those two origins only. Without it, no login is sent.

function need(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} isn't set: see the comment at the top of playwright.preview.config.ts`);
  }
  return value.replace(/\/$/, '');
}

const web = need('PREVIEW_URL');
const site = need('PREVIEW_SITE_URL');
const password = process.env.PREVIEW_E2E_PASSWORD;
const ci = !!process.env.CI;

/**
 * Authelia's login for the preview-e2e user, sent up front, and only to this
 * origin: httpCredentials for the tests' API requests, basicAuth (tests/test.ts)
 * for the browser's.
 */
function login(origin: string) {
  if (!password) {
    return {};
  }
  const basicAuth: BasicAuth = { username: 'preview-e2e', password, origin };
  return { basicAuth, httpCredentials: { ...basicAuth, send: 'always' as const } };
}

export default defineConfig<{ basicAuth: BasicAuth | undefined }>({
  testDir: 'tests',
  fullyParallel: true,
  forbidOnly: ci,
  retries: ci ? 1 : 0,
  // One pod serves every test; more workers would only make each slower.
  workers: 2,
  reporter: ci ? [['github'], ['html', { open: 'never' }]] : [['list'], ['html', { open: 'on-failure' }]],
  // @local tests need the local server's proxy auth (a preview makes everybody
  // an admin, so they can't hold).
  grepInvert: /@local/,
  use: {
    ...devices['Desktop Chrome'],
    // A page that takes more than 5 seconds isn't healthy. expect() already gives
    // up after 5; without these, a click, fill or page load waits out the
    // whole 30-second test timeout instead.
    actionTimeout: 5_000,
    navigationTimeout: 5_000,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    locale: 'en-US',
    timezoneId: 'America/New_York',
  },
  projects: [
    // The web UI and API. A preview has no auth of its own, so this is the admin,
    // and the admin tests' changes go to the preview's copy, undone as locally.
    {
      name: 'web',
      use: { baseURL: web, ...login(web) },
      grepInvert: /@local|@site/,
    },
    // The public site: the same UI's public build, reading the snapshot the
    // preview made of its database. No server behind it (@server), nobody to
    // make changes (the admin tests).
    {
      name: 'site',
      use: { baseURL: site, ...login(site) },
      testIgnore: /\.admin\.spec\.ts$/,
      grepInvert: /@local|@server/,
    },
  ],
});
