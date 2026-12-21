import { test, expect, amount } from './test';

test('every list has recommendations, each totalling its products', async ({ page }) => {
  await page.goto('/recommendations');
  const lists = page.getByRole('navigation', { name: 'Recommendations for' }).getByRole('link');
  await expect(lists).toHaveCount(3);
  for (const list of await lists.all()) {
    await list.click();
    await expect(list).toHaveAttribute('aria-current', 'page');
    const cards = page.getByRole('main').getByRole('region');
    await expect(cards.first()).toBeVisible();
    for (const card of await cards.all()) {
      let sum = 0;
      for (const row of await card
        .getByRole('row')
        .filter({ has: page.getByRole('cell') })
        .all()) {
        const cells = row.getByRole('cell');
        // On sale, the price it was comes first, struck out. A base price and surcharge can follow the price. A
        // product the store doesn't sell has none.
        const [was] = await cells.nth(3).locator('s').allInnerTexts();
        const cost = (await cells.nth(3).innerText()).replace(was ?? '', '');
        if (cost.includes('$')) {
          sum += parseInt(await cells.nth(0).innerText()) * amount(cost);
        }
      }
      const total = amount(
        await card
          .getByRole('paragraph')
          .filter({ hasText: /^Total/ })
          .innerText(),
      );
      expect(total, await card.getByRole('heading', { level: 2 }).innerText()).toBeCloseTo(sum, 2);
    }
  }
});

test('a recommendation goes into the plan whole', async ({ page }) => {
  await page.goto('/recommendations');
  const card = page.getByRole('main').getByRole('region').nth(1);
  await expect(card).toBeVisible();
  const products = [...new Set(await card.getByRole('table').getByRole('link').allInnerTexts())];
  expect(products.length).toBeGreaterThan(1);
  await card.getByRole('button', { name: 'Add to Plan' }).click();
  await card.getByRole('link', { name: 'View plan' }).click();

  const plan = page.getByRole('region', { name: 'Plan', exact: true });
  for (const name of products) {
    await expect(plan.getByRole('link', { name, exact: true }).first()).toBeVisible();
  }
});
