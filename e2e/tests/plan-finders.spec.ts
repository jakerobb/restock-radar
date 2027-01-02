import type { Page } from '@playwright/test';
import { test, expect, openRow, openSettings, choose } from './test';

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
  await choose(page, 'Add to the plan', 'Find an access point');
  await takeFirst(page, 'Access points to add');
  await expect(page.getByRole('region', { name: 'Access points to add' })).toHaveCount(0);
});

test('enough access points are found to cover an area', async ({ page }) => {
  await planWithGateway(page);
  await choose(page, 'Add to the plan', 'Find an access point');
  // More than any one access point covers.
  await page.getByRole('spinbutton', { name: 'Area to cover, in ft²' }).fill('20000');
  await takeFirst(page, 'Access points to add');
  await expect.poll(async () => Number(await quantities(page).last().inputValue())).toBeGreaterThan(1);

  // Asked again, the plan has enough.
  await choose(page, 'Add to the plan', 'Find an access point');
  await page.getByRole('spinbutton', { name: 'Area to cover, in ft²' }).fill('20000');
  await expect(page.getByRole('region', { name: 'Access points to add' })).toContainText('covers the area already');
});

test('a third-party access point counts toward the area, also for whoever opens the link', async ({ page }) => {
  await page.goto('/plan');
  const plan = page.getByRole('region', { name: 'Plan', exact: true });
  const dialog = page.getByRole('dialog');
  await choose(page, 'Add to the plan', 'Add third-party gear');
  await dialog.getByLabel('What it is').selectOption('Access point');
  await dialog.getByRole('textbox', { name: /^Name/ }).fill('Hall AP');
  await dialog.getByLabel('One covers, ft²').fill('2000');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  const summary = 'PoE+ (up to 25.5 W); indoor; covers 2,000 ft²';
  await expect(plan).toContainText(summary);

  await choose(page, 'Add to the plan', 'Find an access point');
  const finder = page.getByRole('region', { name: 'Access points to add' });
  await finder.getByRole('spinbutton', { name: 'Area to cover, in ft²' }).fill('3000');
  await expect(finder).toContainText('Counted from the plan: Hall AP. That leaves about 1,500 ft² to cover.');
  await finder.getByLabel('Where it goes').selectOption('Outdoors');
  await expect(finder).not.toContainText('Counted from the plan');

  await page.getByRole('button', { name: 'Share this plan' }).click();
  const link = await dialog.getByRole('textbox', { name: 'Link to this plan' }).inputValue();
  await page.evaluate(() => localStorage.clear()); // as somebody else, with no plan of their own
  await page.goto(new URL(link).pathname);
  await expect(page.getByText('This is a plan someone shared with you')).toBeVisible();
  await expect(plan).toContainText(summary);
});

test('a switch is found that leaves the ports asked for free', async ({ page }) => {
  await planWithGateway(page);
  await choose(page, 'Add to the plan', 'Find a switch');
  const finder = page.getByRole('region', { name: 'Switches that would cover it' });
  await expect(finder.getByText(/^The plan already has/)).toBeVisible();

  const ports = finder.getByRole('form', { name: 'Add a requirement' });
  await ports.getByRole('combobox', { name: 'At least', exact: true }).selectOption('1 GbE');
  await ports.getByRole('textbox', { name: 'How many' }).fill('12');
  await ports.getByRole('button', { name: 'Add' }).click();
  await takeFirst(page, 'Switches that would cover it');
});

test('a gateway slower than the internet connection is warned about', async ({ page }) => {
  await planWithGateway(page);
  await openSettings(page);
  const speed = page.getByRole('spinbutton', { name: 'Internet speed' });
  await speed.fill('100');
  await expect(check(page, 'Internet speed:')).toContainText('enough for your 100 Mbps connection');
  // As it is typed: a number, then its unit.
  await speed.fill('99.5');
  await page.getByRole('combobox', { name: 'Unit of the internet speed' }).selectOption('Gbps');
  await expect(check(page, 'Internet speed:')).toContainText('slower than your 99.5 Gbps connection');
  await expect(page.getByRole('button', { name: 'Find a gateway' })).toBeVisible();
});

test('a gateway is checked for a port for the internet connection', async ({ page }) => {
  await planWithGateway(page);
  await openSettings(page);
  await page.getByRole('combobox', { name: 'Comes in on' }).selectOption('SFP (fiber)');
  await expect(check(page, 'Internet port:')).toContainText('10 GbE SFP+ port for your SFP connection');
});

test('RJ45 modules are found for copper devices on an SFP+ switch', async ({ page }) => {
  await page.goto('/p/us/usw-aggregation');
  await page.getByRole('button', { name: 'Add Switch Aggregation to the plan' }).click();
  await page.getByRole('link', { name: 'In plan (1)' }).click();
  await expect(check(page, 'RJ45 modules:')).toHaveCount(0);

  const dialog = page.getByRole('dialog');
  await choose(page, 'Add to the plan', 'Add device or drop');
  await dialog.getByRole('button', { name: 'NAS' }).click();
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(check(page, 'RJ45 modules:')).toContainText('the plan has none');

  await check(page, 'RJ45 modules:').getByRole('button', { name: 'Find RJ45 modules' }).click();
  await expect(page.getByRole('region', { name: 'RJ45 modules' }).getByRole('heading')).toBeInViewport();
  await takeFirst(page, 'RJ45 modules');
  await expect(check(page, 'RJ45 modules:')).toContainText('the plan has one');
  await expect(page.getByRole('button', { name: 'Find RJ45 modules' })).toHaveCount(0);
  // The store's specs for a module give the checks nothing to read, which is no reason to be unsure.
  await expect(check(page, 'Tech specs:')).toHaveCount(0);
});

test('a camera is found for a plan, then an NVR to record it', async ({ page }) => {
  await planWithGateway(page);
  await choose(page, 'Add to the plan', 'Find a camera');
  await takeFirst(page, 'Cameras to add');
  // The gateway was recording it.
  await expect(page.getByRole('button', { name: 'Find an NVR' })).toHaveCount(0);

  await openRow(page, 'Cloud Gateway Fiber');
  await page.getByRole('button', { name: 'Remove Cloud Gateway Fiber from the plan' }).click();
  await page.getByRole('button', { name: 'Find an NVR' }).click();
  await takeFirst(page, 'NVRs');
  await expect(check(page, 'Protect controller')).toContainText('capacity');
  await expect(page.getByRole('button', { name: 'Find an NVR' })).toHaveCount(0);
});

test('two gateways of a model become a shadow mode pair, and a WAN switch is found for it', async ({ page }) => {
  await page.goto('/p/us/udm-se');
  await page.getByRole('button', { name: /^Add Dream Machine .+ to the plan$/ }).click();
  await page.getByRole('link', { name: 'In plan (1)' }).click();
  await expect(check(page, 'Shadow mode:')).toHaveCount(0);
  await quantities(page).fill('2');
  await expect(check(page, 'Shadow mode:')).toContainText('back each other up');
  await expect(check(page, 'WAN switch:')).toContainText('recommended');

  await page.getByRole('button', { name: 'Find a WAN switch' }).click();
  await takeFirst(page, 'WAN switches');
  await expect(check(page, 'WAN switch:')).toContainText('splits your internet connection');
  await expect(page.getByRole('button', { name: 'Find a WAN switch' })).toHaveCount(0);

  // Replacing the pair offers other pairs.
  await openRow(page, /, options for Dream Machine/);
  await page.getByRole('button', { name: /^Replace Dream Machine/ }).click();
  await expect(page.getByRole('checkbox', { name: 'Shadow Mode HA Pairs only' })).toBeChecked();
  await page
    .getByRole('button', { name: /^Replace Dream Machine .+ with 2 × / })
    .first()
    .click();
  await expect(check(page, 'Shadow mode:')).toContainText('back each other up');

  // One gateway leaves the WAN switch with nothing to do.
  await quantities(page).first().fill('1');
  await expect(check(page, 'WAN switch:')).toContainText('the plan has no such pair');
});
