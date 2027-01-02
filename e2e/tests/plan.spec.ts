import { test, expect, amount, openRow, choose, openAdd, closeAdd } from './test';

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
  await openAdd(page, 'Third-party gear');
  await dialog.getByRole('textbox', { name: /^Name/ }).fill('Desk switch');
  await dialog.getByLabel('Powered by').selectOption('PoE');
  await dialog.getByLabel('Own draw, watts').fill('4');
  await dialog.getByLabel('Mounting').selectOption('Desktop or shelf');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Plan' })).toContainText('powered by PoE (4 W)');
  await expect(checks).toContainText('nothing in the plan supplies PoE');

  // The form is ready for another, its name empty and the rest as it was.
  await expect(dialog.getByRole('textbox', { name: /^Name/ })).toBeFocused();
  await expect(dialog.getByRole('textbox', { name: /^Name/ })).toHaveValue('');
  await dialog.getByRole('textbox', { name: /^Name/ }).fill('Closet switch');
  await dialog.getByLabel('Powered by').selectOption('Mains');
  await dialog.getByLabel('Mounting').selectOption('1U rack-mount');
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
  await choose(page, 'Mark what I own');
  const dialog = page.getByRole('dialog', { name: 'Mark what you own' });
  await dialog.getByRole('checkbox', { name: 'Everything' }).check();
  await expect(dialog.getByRole('checkbox', { name: /^Cloud Gateway Fiber/ })).toBeChecked();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(totals).toContainText('Total $0');
  await page.reload();
  await expect(totals).toContainText('Total $0');
});

test('several products are added in a row from the keyboard, in a plan just started', async ({ page }) => {
  await page.goto('/plan');
  await choose(page, 'New plan');
  await page.keyboard.press('Enter'); // the name suggested
  const dialog = page.getByRole('dialog', { name: 'Add to the plan' });
  const added = dialog.getByRole('status', { name: 'Last added' });
  await expect(dialog.getByRole('combobox', { name: 'Search products to add' })).toBeFocused();
  await page.keyboard.type('Cloud Gateway Fiber');
  await page.keyboard.press('Enter');
  await expect(added).toHaveText('Added Cloud Gateway Fiber');
  await page.keyboard.type('Switch Aggregation'); // in place of what was typed before
  await page.keyboard.press('Enter');
  await expect(added).toHaveText('Added Switch Aggregation');
  await page.keyboard.press('Enter');
  await expect(added).toHaveText('Added Switch Aggregation (2 in the plan)');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  const plan = page.getByRole('region', { name: 'Plan', exact: true });
  await expect(plan.getByRole('spinbutton')).toHaveCount(2);
  await expect(plan.getByRole('spinbutton', { name: 'Quantity of Switch Aggregation' })).toHaveValue('2');
});

test('the Add dialog fits on a phone, with its way out at the top', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/plan');
  await page.getByRole('button', { name: 'Add to the plan', exact: true }).click();
  const dialog = page.getByRole('dialog');
  // An ordinary phone, and about the narrowest there is.
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    for (const tab of ['Products', 'Devices', 'Third-party', 'APs', 'Cameras']) {
      await dialog.getByRole('tab', { name: tab }).click();
      const panel = dialog.getByRole('tabpanel').locator('> :not([hidden])');
      expect(await panel.evaluate((d) => d.scrollWidth - d.clientWidth), `${tab} at ${width} px`).toBe(0);
    }
    const box = (await dialog.boundingBox())!;
    // All of the screen, but for the room this browser leaves for the page's scrollbar and a phone doesn't.
    expect(box).toMatchObject({ x: 0, y: 0, height: 800 });
    expect(width - box.width).toBeLessThan(20);
    const out = (await dialog.getByRole('button', { name: 'Done' }).boundingBox())!;
    expect(out.y + out.height).toBeLessThan(80);
  }
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toHaveCount(0);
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
  await openAdd(page, 'Third-party gear');
  for (const name of ['Garage switch', 'House switch']) {
    await dialog.getByRole('textbox', { name: /^Name/ }).fill(name);
    if (name === 'House switch') {
      await dialog.getByRole('group', { name: 'Ports 1' }).getByLabel('PoE out').selectOption('PoE+');
      await dialog.getByLabel('PoE budget, watts').fill('60');
    }
    await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  }
  await page.getByRole('tab', { name: 'Devices & drops' }).click();
  await dialog.getByRole('button', { name: 'PoE camera or phone' }).click();
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await closeAdd(page);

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
