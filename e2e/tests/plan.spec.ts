import { test, expect, amount } from './test';

test('a product added to the plan is priced there, and can be removed', async ({ page }) => {
  await page.goto('/p/us/ucg-fiber');
  await page.getByRole('button', { name: 'Add Cloud Gateway Fiber to the plan' }).click();
  await expect(page.getByRole('link', { name: 'In plan (1)' })).toBeVisible();

  await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: /^Plan/ }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Build plan');

  const plan = page.getByRole('region', { name: 'Plan' });
  const row = plan.getByRole('row').filter({ has: page.getByRole('link', { name: 'Cloud Gateway Fiber' }) });
  await expect(row).toHaveCount(1);
  const cells = row.getByRole('cell');
  const each = amount(await cells.nth(1).innerText());
  expect(amount(await cells.nth(3).innerText())).toBe(each);

  await row.getByRole('spinbutton', { name: 'Quantity of Cloud Gateway Fiber' }).fill('2');
  await expect(cells.nth(3)).toContainText(`$${(each * 2).toLocaleString('en-US')}`);

  await row.getByRole('button', { name: 'Remove Cloud Gateway Fiber from the plan' }).click();
  await expect(row).toHaveCount(0);
});

test('the plan is kept in this browser', async ({ page }) => {
  await page.goto('/p/us/ucg-fiber');
  await page.getByRole('button', { name: 'Add Cloud Gateway Fiber to the plan' }).click();
  await expect(page.getByRole('link', { name: 'In plan (1)' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('link', { name: 'In plan (1)' })).toBeVisible();
});
