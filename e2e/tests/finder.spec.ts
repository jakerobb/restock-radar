import type { Page } from '@playwright/test';
import { test, expect, amount } from './test';

/** The results' rows, without their heading row. The products the finder can't judge are in a table of their own, folded away. */
function results(page: Page) {
  return page.getByRole('region', { name: 'Results' }).getByRole('table').first().getByRole('rowgroup').last();
}

/** The number in the results' heading ("Products (529)", "Matches (31)"). */
async function resultCount(page: Page, word: string): Promise<number> {
  const heading = page.getByRole('heading', { level: 2, name: new RegExp(`^${word} \\(\\d+\\)$`) });
  return Number((await heading.innerText()).replace(/\D+/g, ''));
}

test('a requirement leaves the products known to meet it, and stays in the address', async ({ page }) => {
  await page.goto('/find');
  const all = await resultCount(page, 'Products');
  expect(all).toBeGreaterThan(50);

  const form = page.getByRole('form', { name: 'Add a requirement' });
  await form.getByRole('combobox', { name: 'At least', exact: true }).selectOption('10 GbE');
  await form.getByRole('combobox', { name: 'Connector' }).selectOption('RJ45');
  await form.getByRole('button', { name: 'Add' }).click();

  const matches = await resultCount(page, 'Matches');
  expect(matches).toBeGreaterThan(0);
  expect(matches).toBeLessThan(all);
  const rows = results(page).getByRole('row');
  await expect(rows).toHaveCount(matches);
  // Each says how it meets the requirement.
  await expect(rows.filter({ has: page.getByRole('listitem').filter({ hasText: '✓' }) })).toHaveCount(matches);

  await page.reload();
  expect(await resultCount(page, 'Matches')).toBe(matches);

  await page
    .getByRole('list', { name: 'Current requirements' })
    .getByRole('button', { name: /^Remove: / })
    .click();
  expect(await resultCount(page, 'Products')).toBe(all);
});

test('the finder sorts by price, either way', async ({ page }) => {
  await page.goto('/find');
  const byPrice = page.getByRole('columnheader', { name: 'Price' });
  const prices = async () => {
    const cells = await results(page).getByRole('row').locator('td:nth-child(3)').allInnerTexts();
    return cells.filter((c) => c.includes('$')).map(amount);
  };

  await byPrice.getByRole('button').click();
  await expect(byPrice).toHaveAttribute('aria-sort', 'ascending');
  const up = await prices();
  expect(up.length).toBeGreaterThan(50);
  expect(up).toEqual([...up].sort((a, b) => a - b));

  await byPrice.getByRole('button').click();
  await expect(byPrice).toHaveAttribute('aria-sort', 'descending');
  const down = await prices();
  expect(down).toEqual([...down].sort((a, b) => b - a));
});

test('products picked in the finder are compared', async ({ page }) => {
  await page.goto('/find');
  const rows = results(page).getByRole('row');
  const names: string[] = [];
  for (const i of [0, 1]) {
    names.push(await rows.nth(i).getByRole('link').first().innerText());
    await rows
      .nth(i)
      .getByRole('checkbox', { name: /^Compare / })
      .check();
  }
  await page.getByRole('link', { name: 'Compare them' }).click();

  await expect(page).toHaveURL('/compare');
  const comparison = page.getByRole('region', { name: 'Comparison' });
  for (const name of names) {
    await expect(comparison.getByRole('link', { name, exact: true })).toBeVisible();
  }
});
