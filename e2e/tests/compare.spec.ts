import type { Page } from '@playwright/test';
import { test, expect } from './test';

const comparison = (page: Page) => page.getByRole('region', { name: 'Comparison' });

/** Adds the first product suggested for what is typed, and gives its name. */
async function add(page: Page, text: string): Promise<string> {
  const box = page.getByRole('combobox', { name: 'Add a product' });
  await box.fill(text);
  await expect(page.getByRole('listbox', { name: 'Suggestions' }).getByRole('option').first()).toBeVisible();
  const before = await comparison(page)
    .getByRole('button', { name: /^Remove / })
    .count();
  await box.press('Enter');
  const remove = comparison(page).getByRole('button', { name: /^Remove / });
  await expect(remove).toHaveCount(before + 1);
  return (await remove.last().getAttribute('aria-label'))!.replace('Remove ', '');
}

test('products are compared side by side, and kept in this browser', async ({ page }) => {
  await page.goto('/compare');
  expect(await add(page, 'cloud gateway fiber')).toBe('Cloud Gateway Fiber');
  await expect(page.getByText('Choose one more product')).toBeVisible();
  const other = await add(page, 'cloud gateway');
  expect(other).not.toBe('Cloud Gateway Fiber');
  await expect(page.getByText('Choose one more product')).toHaveCount(0);

  await page.reload();
  await expect(comparison(page).getByRole('link', { name: 'Cloud Gateway Fiber', exact: true })).toBeVisible();
  await comparison(page)
    .getByRole('button', { name: `Remove ${other}`, exact: true })
    .click();
  await expect(comparison(page).getByRole('link', { name: other, exact: true })).toHaveCount(0);
});

test('only the differences can be shown', async ({ page }) => {
  await page.goto('/compare');
  await add(page, 'cloud gateway fiber');
  await add(page, 'cloud gateway');
  // The published specifications come in after the rest; these two gateways both have them.
  const lines = comparison(page)
    .getByRole('row')
    .filter({ has: page.getByRole('rowheader') });
  await expect.poll(() => lines.count()).toBeGreaterThan(30);
  const all = await lines.count();

  await comparison(page).getByRole('checkbox', { name: 'Show only the differences' }).check();
  await expect.poll(() => lines.count()).toBeLessThan(all);
  for (const line of await lines.all()) {
    const cells = await line.getByRole('cell').allInnerTexts();
    expect(new Set(cells).size, `${await line.getByRole('rowheader').innerText()}: ${cells.join(' | ')}`).toBe(2);
  }
});

test("a shared comparison opens for somebody else, and isn't theirs until they save it", async ({ page }) => {
  await page.goto('/compare');
  const names = [await add(page, 'cloud gateway fiber'), await add(page, 'cloud gateway')];
  await page.getByRole('button', { name: 'Share this comparison' }).click();
  const link = await page.getByRole('textbox', { name: 'Link to this comparison' }).inputValue();

  // As good as somebody else's browser: nothing kept in this one.
  await page.evaluate(() => localStorage.clear());
  await page.goto(link);
  await expect(page.getByText('This is a comparison someone shared with you.')).toBeVisible();
  for (const name of names) {
    await expect(comparison(page).getByRole('link', { name, exact: true })).toBeVisible();
  }
  await expect(comparison(page).getByRole('button', { name: /^Remove / })).toHaveCount(0);

  await page.getByRole('button', { name: 'Save as my comparison' }).click();
  await expect(page).toHaveURL('/compare');
  await expect(comparison(page).getByRole('button', { name: /^Remove / })).toHaveCount(names.length);
});
