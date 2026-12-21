import type { Locator } from '@playwright/test';
import { test, expect } from './test';

const number = (text: string) => Number(text.replace(/\D+/g, ''));

/** The number under a label ("Variants" → 1849). */
async function stat(card: Locator, label: string): Promise<number> {
  const term = card.getByRole('term').filter({ hasText: new RegExp(`^${label}$`) });
  return number(await term.locator('xpath=following-sibling::dd[1]').innerText());
}

test("the status page's numbers agree with each other", async ({ page }) => {
  await page.goto('/status');
  const overview = page.getByRole('region', { name: 'Overview' });
  const products = await stat(overview, 'Tracked products');
  const variants = await stat(overview, 'Variants');
  expect(products).toBeGreaterThan(50);
  expect(variants).toBeGreaterThanOrEqual(products);

  // The regions' own counts add up to the table's total, and to the overview's.
  const table = page.getByRole('region', { name: 'Regions' }).getByRole('table');
  const rows = await table
    .getByRole('row')
    .filter({ has: page.getByRole('rowheader') })
    .all();
  const counts = await Promise.all(
    rows.map(async (row) => (await row.getByRole('cell').allInnerTexts()).slice(0, 4).map(number)),
  );
  const total = counts.pop()!;
  expect(counts.length).toBeGreaterThan(1);
  expect(total).toEqual([0, 1, 2, 3].map((i) => counts.reduce((n, row) => n + row[i]!, 0)));
  expect(total.slice(0, 2)).toEqual([products, variants]);

  const statuses = await page
    .getByRole('region', { name: 'Variants by stock status' })
    .getByRole('listitem')
    .allInnerTexts();
  expect(statuses.reduce((n, s) => n + number(s), 0)).toBe(variants);

  await expect(page.getByRole('region', { name: 'Categories' }).getByRole('heading')).toContainText(`(${total[3]})`);
});

test('the other status tabs open', async ({ page }) => {
  await page.goto('/status');
  for (const name of ['Products without tech specs', 'Parser issues']) {
    await page.getByRole('tab', { name }).click();
    await expect(page.getByRole('tabpanel', { name })).not.toBeEmpty();
  }
});
