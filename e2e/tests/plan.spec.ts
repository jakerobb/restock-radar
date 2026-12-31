import { test, expect, amount, openRow, choose } from './test';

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

  await openRow(page, 'Cloud Gateway Fiber');
  await plan.getByRole('button', { name: 'Remove Cloud Gateway Fiber from the plan' }).click();
  await expect(row).toHaveCount(0);
});

test('the plan is kept in this browser', async ({ page }) => {
  await page.goto('/p/us/ucg-fiber');
  await page.getByRole('button', { name: 'Add Cloud Gateway Fiber to the plan' }).click();
  await expect(page.getByRole('link', { name: 'In plan (1)' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('link', { name: 'In plan (1)' })).toBeVisible();
});

test('a third-party switch powered by PoE needs a PoE port in the plan, and takes no outlet', async ({ page }) => {
  await page.goto('/plan');
  const checks = page.getByRole('region', { name: 'Does it add up?' });
  const dialog = page.getByRole('dialog');
  await choose(page, 'Add to the plan', 'Add third-party gear');
  await dialog.getByRole('textbox', { name: /^Name/ }).fill('Desk switch');
  await dialog.getByLabel('Powered by').selectOption('PoE');
  await dialog.getByLabel('Own draw, watts').fill('4');
  await dialog.getByLabel('Mounting').selectOption('Desktop or shelf');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Plan' })).toContainText('powered by PoE (4 W)');
  await expect(checks).toContainText('nothing in the plan supplies PoE');

  await choose(page, 'Add to the plan', 'Add third-party gear');
  await dialog.getByRole('textbox', { name: /^Name/ }).fill('Closet switch');
  await dialog.getByRole('group', { name: 'Ports 1' }).getByLabel('PoE out').selectOption('PoE+');
  await dialog.getByLabel('PoE budget, watts').fill('60');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(checks).toContainText('Devices draw up to 4 W of the 60 W supplied.');
  await expect(checks).toContainText('The rack requires 1 AC outlet:Closet switch');
});

test('the plan menus work from the keyboard, and take the focus back', async ({ page }) => {
  await page.goto('/plan');
  const actions = page.getByRole('button', { name: 'Plan actions' });
  await actions.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Rename' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(actions).toBeFocused();
});

test('what is owned is marked for the whole plan, and leaves the total', async ({ page }) => {
  await page.goto('/p/us/ucg-fiber');
  await page.getByRole('button', { name: 'Add Cloud Gateway Fiber to the plan' }).click();
  await page.getByRole('link', { name: 'In plan (1)' }).click();
  const totals = page.getByLabel('Totals');
  await expect(totals).toContainText(/Total \$[1-9]/);
  await choose(page, 'Plan actions', 'Mark what I own');
  const dialog = page.getByRole('dialog', { name: 'Mark what you own' });
  await dialog.getByRole('checkbox', { name: 'Everything' }).check();
  await expect(dialog.getByRole('checkbox', { name: /^Cloud Gateway Fiber/ })).toBeChecked();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(totals).toContainText('Total $0');
  await page.reload();
  await expect(totals).toContainText('Total $0');
});

test('the third-party gear form fits on a phone', async ({ page }) => {
  await page.goto('/plan');
  await choose(page, 'Add to the plan', 'Add third-party gear');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('group', { name: 'Ports 1' })).toBeVisible();
  // An ordinary phone, and about the narrowest there is.
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await dialog.evaluate((d) => d.scrollWidth - d.clientWidth), `at ${width} px`).toBe(0);
  }
});

test('the plan fits on a phone, its table scrolling by itself', async ({ page }) => {
  await page.goto('/p/us/ucg-fiber');
  await page.getByRole('button', { name: 'Add Cloud Gateway Fiber to the plan' }).click();
  await expect(page.getByRole('link', { name: 'In plan (1)' })).toBeVisible();
  await page.goto('/plan');
  await expect(page.getByRole('region', { name: 'Plan' }).getByRole('row')).not.toHaveCount(0);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const over = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    // Polled, since the page is still in two columns for a moment after it gets narrow.
    await expect.poll(over, `at ${width} px`).toBeLessThanOrEqual(0);
    // The share button takes a line of its own rather than cover the last of the others (the site has one more).
    const share = page.getByRole('button', { name: 'Share this plan' });
    const box = (await share.boundingBox())!;
    for (const other of await page.getByRole('button', { name: /Add to UniFi cart|Watch this plan/ }).all()) {
      const b = (await other.boundingBox())!;
      expect(box.x >= b.x + b.width || box.y >= b.y + b.height, `at ${width} px`).toBe(true);
    }
  }
});

test('a device goes on the switch it is said to plug into, also for whoever opens the link', async ({ page }) => {
  await page.goto('/plan');
  const plan = page.getByRole('region', { name: 'Plan' });
  const checks = page.getByRole('region', { name: 'Does it add up?' });
  const dialog = page.getByRole('dialog');
  // The house switch gives PoE and the garage one doesn't.
  for (const name of ['House switch', 'Garage switch']) {
    await choose(page, 'Add to the plan', 'Add third-party gear');
    await dialog.getByRole('textbox', { name: /^Name/ }).fill(name);
    if (name === 'House switch') {
      await dialog.getByRole('group', { name: 'Ports 1' }).getByLabel('PoE out').selectOption('PoE+');
      await dialog.getByLabel('PoE budget, watts').fill('60');
    }
    await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  }
  await choose(page, 'Add to the plan', 'Add device or drop');
  await dialog.getByRole('button', { name: 'PoE camera or phone' }).click();
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();

  const pick = plan.getByRole('combobox', { name: 'What PoE device plugs into' });
  await openRow(page, 'PoE device');
  await expect(pick.locator('option:checked')).toHaveText('Automatic');
  await expect(checks).not.toContainText('left for 1 × PoE device');
  await pick.selectOption('Garage switch');
  const short = 'Garage switch has no PoE port of a high enough class, or not enough power, left for 1 × PoE device';
  await expect(checks).toContainText(short);

  await page.reload();
  await expect(plan).toContainText('plugs into Garage switch');
  await openRow(page, 'PoE device');
  await expect(pick.locator('option:checked')).toHaveText('Garage switch');

  await page.getByRole('button', { name: 'Share this plan' }).click();
  const link = await dialog.getByRole('textbox', { name: 'Link to this plan' }).inputValue();
  await page.evaluate(() => localStorage.clear()); // as somebody else, with no plan of their own
  await page.goto(new URL(link).pathname);
  await expect(page.getByText('This is a plan someone shared with you')).toBeVisible();
  await expect(plan).toContainText('plugs into Garage switch');
  await expect(checks).toContainText(short);
});
