import type { Page } from '@playwright/test';
import { test, expect } from './test';

// The plan page's finders, each suggesting products that would do and adding one. Which they
// suggest depends on the day's stock, so the tests take the first and check what it did.

/** Opens the plan with only the Cloud Gateway Fiber in it. */
async function planWithGateway(page: Page) {
  await page.goto('/p/us/ucg-fiber');
  await page.getByRole('button', { name: 'Add Cloud Gateway Fiber to the plan' }).click();
  await page.getByRole('link', { name: 'In plan (1)' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Build plan');
}

/** The plan's quantity boxes, one a product. */
const quantities = (page: Page) => page.getByRole('region', { name: 'Plan', exact: true }).getByRole('spinbutton');

/** Takes a finder's first suggestion, and waits for it to be in the plan. */
async function takeFirst(page: Page, finder: string) {
  const card = page.getByRole('region', { name: finder });
  const before = await quantities(page).count();
  await card
    .getByRole('button', { name: /^Add .+ to the plan$/ })
    .first()
    .click();
  await expect.poll(() => quantities(page).count()).toBeGreaterThan(before);
}

/** The line of "Does it add up?" that a check gives. */
const check = (page: Page, label: string) =>
  page.getByRole('region', { name: 'Does it add up?' }).getByRole('listitem').filter({ hasText: label });

test('an access point is found for a plan', async ({ page }) => {
  await planWithGateway(page);
  await page.getByRole('button', { name: 'Find an access point' }).click();
  await takeFirst(page, 'Access points to add');
  await expect(page.getByRole('region', { name: 'Access points to add' })).toHaveCount(0);
});

test('a switch is found that leaves the ports asked for free', async ({ page }) => {
  await planWithGateway(page);
  await page.getByRole('button', { name: 'Find a switch' }).click();
  const finder = page.getByRole('region', { name: 'Switches that would cover it' });
  await expect(finder.getByText(/^The plan already has/)).toBeVisible();

  const ports = finder.getByRole('form', { name: 'Add a requirement' });
  await ports.getByRole('combobox', { name: 'At least', exact: true }).selectOption('1 GbE');
  await ports.getByRole('textbox', { name: 'How many' }).fill('12');
  await ports.getByRole('button', { name: 'Add' }).click();
  await takeFirst(page, 'Switches that would cover it');
});

test('a camera is found for a plan, then an NVR to record it', async ({ page }) => {
  await planWithGateway(page);
  await page.getByRole('button', { name: 'Find a camera' }).click();
  await takeFirst(page, 'Cameras to add');
  // The gateway was recording it.
  await expect(page.getByRole('button', { name: 'Find an NVR' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Remove Cloud Gateway Fiber from the plan' }).click();
  await page.getByRole('button', { name: 'Find an NVR' }).click();
  await takeFirst(page, 'NVRs');
  await expect(check(page, 'Protect controller')).toContainText('capacity');
  await expect(page.getByRole('button', { name: 'Find an NVR' })).toHaveCount(0);
});
