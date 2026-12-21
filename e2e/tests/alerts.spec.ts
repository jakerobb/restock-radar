import { test, expect } from './test';

// The alerts page, which only the public site has. The subscriber service (worker/) isn't
// behind the site here, or behind a preview's; its own tests cover it.

test('the alerts page says there are none, and how to get some', { tag: '@site' }, async ({ page }) => {
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Alerts' }).click();
  await expect(page).toHaveURL('/alerts');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Alerts');
  await expect(page.getByRole('heading', { name: 'You have no alerts yet' })).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Alerts for new products' })).not.toBeChecked();
});

test('a recovery link brings its alerts to this browser', { tag: '@site' }, async ({ page }) => {
  const products = page.waitForResponse((r) => r.url().endsWith('/products.json'));
  await page.goto('/catalog');
  const listed: { id: string; region: string; slug: string }[] = (await (await products).json()).products;
  const product = listed.find((p) => p.region === 'us' && p.slug === 'ucg-fiber')?.id;
  expect(product).toBeDefined();

  // What the service would answer for the link's ID.
  const id = 'e2e'.padEnd(32, 'a');
  const at = '2026-01-01T00:00:00Z';
  await page.route('**/api/v1/subscriber', async (route) => {
    expect(route.request().headers()['authorization']).toBe(`Bearer ${id}`);
    await route.fulfill({
      json: {
        created_at: at,
        limits: { targets: 10, subscriptions: 100, plans: 10 },
        targets: [],
        subscriptions: [
          {
            id: 's1',
            product,
            sku: null,
            region: 'us',
            events: {
              restock: true,
              price_drop: false,
              sold_out: false,
              other_status: false,
              price_increase: false,
              date_change: false,
            },
            price_drop_min: null,
            paused: false,
            created_at: at,
            updated_at: at,
          },
        ],
        plans: [],
        new_products: null,
      },
    });
  });
  await page.goto(`/alerts#id=${id}`);
  // The ID is a secret, so it leaves the address at once.
  await expect(page).toHaveURL('/alerts');
  await page.getByRole('button', { name: 'Use them here' }).click();
  const mine = page.getByRole('region', { name: 'Your alerts', exact: true });
  await expect(mine.getByRole('listitem')).toHaveCount(1);
  await expect(mine.getByRole('link', { name: 'Cloud Gateway Fiber' })).toBeVisible();

  await page.reload();
  await expect(mine.getByRole('listitem')).toHaveCount(1);
});
