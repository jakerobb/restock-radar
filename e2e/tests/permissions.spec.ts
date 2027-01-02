import { test, expect } from './test';

// The viewer project: somebody the proxy knows, in no group with a role.
// @local: a preview has no auth of its own (Authelia guards it), so everybody
// there is an admin.

test('the server knows the viewer and gives them no permissions', { tag: '@local' }, async ({ request }) => {
  const me = await (await request.get('/v1/me')).json();
  expect(me).toMatchObject({ mode: 'proxy', authenticated: true, permissions: [] });
});

test('a viewer is offered nothing that changes data', { tag: '@local' }, async ({ page }) => {
  await page.goto('/p/us/ucg-fiber');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Cloud Gateway Fiber');
  await expect(page.getByRole('region', { name: 'Specification', exact: true })).toBeVisible();

  await expect(page.getByRole('button', { name: 'Make corrections' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Refresh from store' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Remove the correction/ })).toHaveCount(0);

  await page.goto('/status');
  await expect(page.getByRole('region', { name: 'Overview' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Tools' })).toHaveCount(0);
});

test('without identity headers, nobody is signed in', { tag: '@local' }, async ({ baseURL }) => {
  // Not the request fixture, which sends the project's headers.
  const me = await (await fetch(`${baseURL}/v1/me`)).json();
  expect(me).toMatchObject({ authenticated: false, permissions: [] });
});
