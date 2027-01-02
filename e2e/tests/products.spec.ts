import type { Page } from '@playwright/test';
import { test, expect, price } from './test';

const typeFilter = 'Filter by product type';

/** The number on a product type button ("Switches 46" → 46). */
async function typeCount(page: Page, name: string): Promise<number> {
  const text = await page.getByRole('group', { name: typeFilter }).getByRole('button', { name }).innerText();
  return Number(text.replace(/\D+/g, ''));
}

/** The list's product cards, by their headings. */
function productHeadings(page: Page) {
  return page.getByRole('main').getByRole('heading', { level: 2 });
}

test('the product list shows the products it counts', { tag: '@monitor' }, async ({ page }) => {
  await page.goto('/catalog');
  const all = await typeCount(page, 'All');
  expect(all).toBeGreaterThan(50);
  await expect(productHeadings(page)).toHaveCount(all);
});

test('a product type narrows the list to that type', async ({ page }) => {
  await page.goto('/catalog');
  const all = await typeCount(page, 'All');
  const switches = await typeCount(page, 'Switches');
  expect(switches).toBeGreaterThan(0);
  expect(switches).toBeLessThan(all);

  await page.getByRole('group', { name: typeFilter }).getByRole('button', { name: 'Switches' }).click();
  await expect(productHeadings(page)).toHaveCount(switches);
});

test('the search box narrows the list', async ({ page }) => {
  await page.goto('/catalog');
  await page.getByRole('searchbox', { name: 'Search products and variants' }).fill('Cloud Gateway Fiber');
  await expect(page.getByRole('heading', { level: 2, name: /^Cloud Gateway Fiber/ })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: /^Alarm Control/ })).toHaveCount(0);
});

test('a product page shows its price and specs', { tag: '@monitor' }, async ({ page }) => {
  await page.goto('/p/us/ucg-fiber');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Cloud Gateway Fiber');

  const variants = page.getByRole('region', { name: 'Cloud Gateway Fiber' });
  await expect(variants.getByRole('cell').filter({ hasText: price }).first()).toBeVisible();
  await expect(page.getByRole('region', { name: 'At a glance' }).getByText('Ports')).toBeVisible();
  await expect(
    page.getByRole('region', { name: 'Specification', exact: true }).getByRole('heading', { level: 3 }).first(),
  ).toBeVisible();
});

test('searching from the navigation bar opens the product', async ({ page }) => {
  await page.goto('/catalog');
  await page.getByRole('combobox', { name: 'Search products' }).fill('cloud gateway fiber');
  await expect(page.getByRole('listbox', { name: 'Matching products' }).getByRole('option').first()).toContainText(
    'Cloud Gateway Fiber',
  );
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL('/p/us/ucg-fiber');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Cloud Gateway Fiber');
});

test('the home page searches as soon as you type', { tag: '@monitor' }, async ({ page }) => {
  await page.goto('/');
  const box = page.getByRole('combobox', { name: 'Search products' });
  await expect(box).toBeFocused();
  await page.keyboard.type('ucg-fiber');
  await expect(page.getByRole('listbox', { name: 'Matching products' }).getByRole('option').first()).toContainText(
    'Cloud Gateway Fiber',
  );
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL('/p/us/ucg-fiber');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Cloud Gateway Fiber');
});

test("the home page's advanced search takes what was typed to the catalog", async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('combobox', { name: 'Search products' })).toBeFocused();
  await page.keyboard.type('gateway fiber');
  // Tab leaves the box, closing its list, for the link under it; the open list has a link of its own, clicked here.
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Advanced search', exact: true })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await page.getByRole('link', { name: 'Advanced search for “gateway fiber”' }).click();
  await expect(page).toHaveURL('/catalog?q=gateway+fiber');
  await expect(page.getByRole('searchbox', { name: 'Search products and variants' })).toHaveValue('gateway fiber');
  await expect(page.getByRole('heading', { name: /Cloud Gateway Fiber/ }).first()).toBeVisible();
});

test('every store region lists products', async ({ page }) => {
  await page.goto('/catalog');
  const picker = page.getByRole('combobox', { name: 'Store region' });
  await picker.click();
  const regions = await page.getByRole('listbox', { name: 'Store region' }).getByRole('option').allInnerTexts();
  await page.keyboard.press('Escape');
  expect(regions.length).toBeGreaterThan(1);

  for (const region of regions) {
    await picker.click();
    await page.getByRole('listbox', { name: 'Store region' }).getByRole('option', { name: region }).click();
    await expect(picker).toContainText(region);
    await expect(productHeadings(page).first()).toBeVisible();
    expect(await typeCount(page, 'All'), region).toBeGreaterThan(0);
  }
});

test('the region picker switches to another store region', async ({ page }) => {
  await page.goto('/catalog');
  await expect(
    page
      .getByRole('main')
      .getByText(/\$[\d,]+/)
      .first(),
  ).toBeVisible();

  await page.getByRole('combobox', { name: 'Store region' }).click();
  await page.getByRole('listbox', { name: 'Store region' }).getByRole('option', { name: 'United Kingdom' }).click();

  await expect(page.getByRole('combobox', { name: 'Store region' })).toContainText('United Kingdom');
  await expect(
    page
      .getByRole('main')
      .getByText(/£[\d,]+/)
      .first(),
  ).toBeVisible();
  await expect(page.getByRole('main').getByText(/\$[\d,]+/)).toHaveCount(0);
});
