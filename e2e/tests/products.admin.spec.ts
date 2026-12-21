import { test, expect } from './test';

// Offline, as the local server and the previews are, adding a product can only fail: this
// checks that the form asks for the right thing and says why it couldn't.
test('adding a product asks the server, and says why it was refused', async ({ page, pageProblems }) => {
  await page.goto('/status');
  await page.getByRole('button', { name: 'Add product' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a product' });
  await dialog.getByRole('textbox', { name: 'Product slug or URL' }).fill('ucg-fiber');
  await dialog.getByRole('combobox', { name: 'Region' }).selectOption('uk');
  const request = page.waitForRequest((r) => r.method() === 'POST');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  expect((await request).postDataJSON()).toEqual({ item: 'ucg-fiber', region: 'uk' });
  await expect(dialog.getByText(/^Couldn't add that: .*offline/)).toBeVisible();

  // The refusal is the one problem this page should have had: the response, and the browser's own line about it.
  expect(pageProblems.filter((p) => !p.includes('400'))).toEqual([]);
  pageProblems.length = 0;
});
