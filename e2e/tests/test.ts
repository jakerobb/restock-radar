import { test as base, expect, type Page } from '@playwright/test';

export { expect };

/** HTTP Basic credentials, sent only to `origin` (scheme://host[:port]). */
export interface BasicAuth {
  username: string;
  password: string;
  origin: string;
}

/**
 * Playwright's test, failing any test whose page logged an error, threw, or got
 * an error status from the server. A page that renders but broke on the way
 * there fails here even when its assertions pass.
 */
export const test = base.extend<{
  pageProblems: string[];
  basicAuth: BasicAuth | undefined;
  sendBasicAuth: void;
}>({
  // Set by playwright.preview.config.ts. Unset locally, where no login is needed.
  basicAuth: [undefined, { option: true }],

  // The browser's own requests carry the login too. Playwright's httpCredentials
  // only reach the browser after a 401 challenge, and Authelia answers a browser
  // with a redirect to its login page instead, so add the header to every request
  // for the login's origin (and no other: never send it to a third party).
  sendBasicAuth: [
    async ({ context, basicAuth }, use) => {
      if (basicAuth) {
        const authorization = `Basic ${Buffer.from(`${basicAuth.username}:${basicAuth.password}`).toString('base64')}`;
        await context.route(
          (url) => url.origin === basicAuth.origin,
          (route) => route.continue({ headers: { ...route.request().headers(), authorization } }),
        );
      }
      await use();
    },
    { auto: true },
  ],

  pageProblems: [
    async ({ page, baseURL }, use) => {
      const problems: string[] = [];
      page.on('console', (m) => {
        if (m.type() === 'error') {
          problems.push(`console error on ${page.url()}: ${m.text()}`);
        }
      });
      page.on('pageerror', (e) => problems.push(`uncaught on ${page.url()}: ${e.message}`));
      page.on('response', (r) => {
        if (r.status() >= 400 && baseURL && r.url().startsWith(baseURL)) {
          problems.push(`${r.status()} from ${r.request().method()} ${r.url()}`);
        }
      });
      await use(problems);
      expect(problems, 'the page logged errors or got error responses').toEqual([]);
    },
    { auto: true },
  ],
});

/** Chooses something from the build plan's "⋯" menu. */
export async function choose(page: Page, item: string) {
  await page.getByRole('button', { name: 'Plan actions', exact: true }).click();
  await page.getByRole('menuitem', { name: item }).click();
}

/** Opens the build plan's Add dialog on one of its tabs. */
export async function openAdd(
  page: Page,
  tab: 'UniFi products' | 'Devices & drops' | 'Third-party gear' | 'Access points' | 'Cameras',
) {
  await page.getByRole('button', { name: 'Add to the plan', exact: true }).click();
  await page.getByRole('tab', { name: tab }).click();
}

/** Closes the Add dialog, which stays open as things are added. */
export const closeAdd = (page: Page) => page.getByRole('button', { name: 'Done', exact: true }).click();

/** Opens the build plan's settings that go for the whole of it: the internet connection and the footage to keep. */
export const openSettings = (page: Page) => page.getByRole('button', { name: ', options for the whole plan' }).click();

/** Opens the options of a row of the build plan, where its choices are and the ways to replace or remove it. */
export const openRow = (page: Page, title: string | RegExp) =>
  page
    .getByRole('region', { name: 'Plan', exact: true })
    .getByRole('button', { name: typeof title === 'string' ? `, options for ${title}` : title })
    .click();

/** A price as the UI writes one, in any of the fixture's currencies. */
export const price = /[$£][\d,]+(\.\d\d)?/;

/** Reads a price ("$1,299", "£307.00") as a number. */
export function amount(text: string): number {
  const m = text.match(price);
  if (!m) {
    throw new Error(`no price in ${JSON.stringify(text)}`);
  }
  return Number(m[0].replace(/[$£,]/g, ''));
}
