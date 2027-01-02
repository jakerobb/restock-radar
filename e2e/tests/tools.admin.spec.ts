import { test, expect } from './test';

// @local: a preview has nowhere to put backups.
test('the database can be backed up from the status page', { tag: '@local' }, async ({ page }) => {
  await page.goto('/status');
  await page.getByRole('tab', { name: 'Tools' }).click();
  const card = page.getByRole('region', { name: 'Database backup' });
  await card.getByRole('button', { name: 'Back up now' }).click();
  await expect(card.getByRole('status')).toHaveText(/^Saved restock-radar-\d{8}-\d{6}\.db \([\d.]+ MB\)\.$/);
});
