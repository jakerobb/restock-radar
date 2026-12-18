import { test as base, expect } from '@playwright/test';

export { expect };

/**
 * Playwright's test, failing any test whose page logged an error, threw, or got
 * an error status from the server. A page that renders but broke on the way
 * there fails here even when its assertions pass.
 */
export const test = base.extend<{ pageProblems: string[] }>({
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
