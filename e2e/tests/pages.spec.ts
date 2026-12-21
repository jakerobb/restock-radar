import { test, expect } from './test';

// Every page in the navigation bar opens from it and shows its heading. The
// test fixture fails any of them that logs an error on the way.
const pages = [
  { link: 'Finder', heading: 'Product finder', path: '/find' },
  { link: 'Compare', heading: 'Compare', path: '/compare' },
  { link: /^Plan/, heading: 'Build plan', path: '/plan' },
  { link: 'Events', heading: 'Events', path: '/events' },
  { link: 'Recommendations', heading: 'Recommendations', path: '/recommendations' },
  { link: 'Status', heading: 'Status', path: '/status' },
  { link: 'About', heading: 'About', path: '/about' },
  { link: 'Catalog', heading: 'Catalog', path: '/catalog' },
  { link: 'Home', heading: 'Restock Radar', path: '/' },
];

test('every page opens from the navigation bar', async ({ page }) => {
  await page.goto('/about');
  const nav = page.getByRole('navigation', { name: 'Pages' });
  for (const p of pages) {
    await nav.getByRole('link', { name: p.link }).click();
    await expect(page).toHaveURL(p.path);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(p.heading);
  }
});

test('a page opened directly by its address loads', async ({ page }) => {
  for (const p of pages) {
    await page.goto(p.path);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(p.heading);
  }
});

test('the server is healthy', { tag: '@server' }, async ({ request }) => {
  const res = await request.get('/health');
  expect(res.ok()).toBe(true);
});
