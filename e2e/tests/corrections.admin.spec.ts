import { test, expect } from './test';

// The admin project: the owner, with every permission.

test('the server gives the admin every permission', { tag: '@local' }, async ({ request }) => {
  const me = await (await request.get('/v1/me')).json();
  expect(me).toMatchObject({ mode: 'proxy', authenticated: true, roles: ['admin'] });
  expect(me.permissions).toEqual(
    expect.arrayContaining([
      'backups:write',
      'overrides:write',
      'categories:pin',
      'products:refresh',
      'watchlist:write',
    ]),
  );
});

test('a correction to a spec shows on the product, and can be removed', async ({ page }) => {
  const label = 'Max. WAN Port Count';
  await page.goto('/p/us/ucg-fiber');
  const corrections = page.getByRole('region', { name: 'Corrections to the published specification' });
  const spec = page.getByRole('region', { name: 'Specification', exact: true });

  await spec.getByRole('button', { name: 'Make corrections' }).click();
  await spec.getByRole('button', { name: `Correct ${label}`, exact: true }).click();
  const form = spec.getByRole('form', { name: `Correct ${label}` });
  await form.getByRole('textbox', { name: 'Value' }).fill('7');
  await form.getByRole('textbox', { name: 'Reason' }).fill('end-to-end test');
  await form.getByRole('button', { name: 'Save correction' }).click();
  await expect(form).toHaveCount(0);

  const remove = corrections.getByRole('button', { name: `Remove the correction to ${label}` });
  await expect(remove).toBeVisible();
  await remove.click();
  await expect(remove).toHaveCount(0);
});
