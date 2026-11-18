import { expect, test, type Page } from '@playwright/test';

const NOW = new Date('2026-11-17T15:20:00Z'); // Tue 10:20 Toronto

async function open(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.clock.setFixedTime(NOW);
  await page.goto('/');
  await expect(page.getByTestId('timegrid')).toBeVisible();
  return errors;
}
async function at(page: Page, date: string, hour: number, min = 0) {
  const b = (await page.locator(`.tg-col[data-date="${date}"]`).boundingBox())!;
  const cb = (await page.locator('.tg-cols').boundingBox())!;
  return { x: b.x + b.width / 2, y: cb.y + (hour * 60 + min) * (52 / 60) };
}
const scrollTo = (page: Page, hour: number) => page.locator('.tg').evaluate((el, h) => { el.scrollTop = h * 52; }, hour);
const sample = async (page: Page) => { await page.getByRole('button', { name: 'Add sample events' }).first().click(); };
const hm = (ms: number) => ms; // readability
void hm;

/** Viewport box of a jelly block and of a fixed event, to check that they never overlap. */
async function noOverlap(page: Page, jelly: string, ev: string) {
  // blocks glide to their place (a CSS transition), so wait for them to settle
  await expect.poll(async () => {
    const j = (await page.locator('.jelly', { hasText: jelly }).boundingBox())!;
    const e = (await page.locator('.ev-slot', { hasText: ev }).boundingBox())!;
    return j.y + j.height <= e.y + 1 || j.y >= e.y + e.height - 1;
  }).toBe(true);
}

test.describe('focus: a new event is ready to type', () => {
  test('the keyboard shortcut, the New button and a click on the grid all put the cursor in the title', async ({ page }) => {
    await open(page);
    await page.keyboard.press('c');
    await expect(page.getByLabel('Title')).toBeFocused();
    await page.keyboard.type('Typed straight away');
    await page.keyboard.press('Enter');
    await expect(page.locator('.ev', { hasText: 'Typed straight away' })).toBeVisible();

    await page.getByRole('button', { name: 'New', exact: true }).click();
    await expect(page.getByLabel('Title')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'New event' })).toHaveCount(0);

    await scrollTo(page, 9);
    const a = await at(page, '2026-11-19', 14);
    await page.mouse.click(a.x, a.y);
    await expect(page.getByLabel('Title')).toBeFocused();
    await page.keyboard.type('From a click');
    await page.keyboard.press('Enter');
    await expect(page.locator('.ev', { hasText: 'From a click' })).toBeVisible();
  });

  test('a drag on the grid and a month cell focus the title too; Esc cancels', async ({ page }) => {
    await open(page);
    await scrollTo(page, 9);
    const a = await at(page, '2026-11-18', 13);
    const b = await at(page, '2026-11-18', 14, 30);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 5 });
    await page.mouse.up();
    await expect(page.getByLabel('Title')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'New event' })).toHaveCount(0);
    await page.keyboard.press('m');
    await expect(page.getByTestId('monthview')).toBeVisible();
    await page.locator('.mv-cell').nth(10).click({ position: { x: 20, y: 70 } });
    await expect(page.getByLabel('Title')).toBeFocused();
  });

  test('prefilled titles arrive selected', async ({ page }) => {
    await open(page);
    await sample(page);
    await page.locator('.jelly', { hasText: 'Write proposal' }).click();
    await page.getByRole('button', { name: 'Lock in as event' }).click();
    const t = page.getByLabel('Title');
    await expect(t).toBeFocused();
    await expect(t).toHaveValue('Write proposal');
    expect(await t.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, 'Write proposal'.length]);
  });
});

test.describe('Delete and Backspace', () => {
  test('delete the open or selected event, with Undo; never while typing', async ({ page }) => {
    await open(page);
    await page.keyboard.press('c');
    await page.keyboard.type('Doomed');
    await page.keyboard.press('Enter');
    const ev = page.locator('.ev', { hasText: 'Doomed' });
    await expect(ev).toBeVisible();

    // clicking selects it and opens it; focus is on the card, so Backspace in the title field only edits text
    await ev.click();
    await expect(page.getByRole('dialog', { name: 'Edit event' })).toBeFocused();
    await page.getByLabel('Title').click();
    await page.keyboard.press('Backspace');
    await expect(page.getByLabel('Title')).toHaveValue('Doome');
    await expect(page.getByRole('dialog', { name: 'Edit event' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(ev).toBeVisible();

    // with the event selected and nothing focused in a field, Delete removes it
    await ev.click();
    await page.getByRole('dialog', { name: 'Edit event' }).focus();
    await page.keyboard.press('Delete');
    await expect(page.locator('.ev', { hasText: 'Doomed' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Undo' }).last().click();
    await expect(page.locator('.ev', { hasText: 'Doomed' })).toBeVisible();

    // selected (after Esc closed the editor) and Backspace
    await page.locator('.ev', { hasText: 'Doomed' }).click();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Backspace');
    await expect(page.locator('.ev', { hasText: 'Doomed' })).toHaveCount(0);
  });

  test('recurring events ask which events to delete', async ({ page }) => {
    await open(page);
    await sample(page);
    const ev = page.locator('.ev', { hasText: 'Morning practice' }).first();
    await ev.click();
    await page.getByRole('dialog', { name: 'Edit event' }).focus();
    await page.keyboard.press('Delete');
    await expect(page.getByRole('dialog', { name: /Delete recurring event/ })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.locator('.ev', { hasText: 'Morning practice' }).first()).toBeVisible();
  });

  test('view and navigation keys do not fire while typing', async ({ page }) => {
    await open(page);
    await page.keyboard.press('c');
    await page.keyboard.type('dwmt');
    await expect(page.getByLabel('Title')).toHaveValue('dwmt');
    await page.keyboard.press('Escape');
    await expect(page.locator('.tg-dayhead')).toHaveCount(7);
    await page.keyboard.press('d');
    await expect(page.locator('.tg-dayhead')).toHaveCount(1);
  });

  test('a jelly block deletes with Delete and comes back with Undo', async ({ page }) => {
    await open(page);
    await sample(page);
    const read = page.locator('.jelly').filter({ has: page.locator('.jelly-title', { hasText: /^Read$/ }) });
    await read.click();
    await page.getByRole('dialog', { name: 'Edit jelly block' }).focus();
    await page.keyboard.press('Delete');
    await expect(read).toHaveCount(0);
    await page.getByRole('button', { name: 'Undo' }).last().click();
    await expect(read).toHaveCount(1);
  });
});

test.describe('jelly blocks: fixed length, pin, tray', () => {
  test('a block has one fixed length and no plus/minus controls', async ({ page }) => {
    await open(page);
    await sample(page);
    const j = page.locator('.jelly', { hasText: 'Write proposal' });
    expect(Math.round((await j.boundingBox())!.height)).toBe(Math.round(90 * 52 / 60));
    await j.click();
    const dlg = page.getByRole('dialog', { name: 'Edit jelly block' });
    await expect(dlg.getByLabel('Duration in minutes')).toHaveValue('90');
    await expect(dlg.getByText(/minimum|maximum/i)).toHaveCount(0);
    await dlg.getByLabel('Duration in minutes').fill('45');
    await dlg.getByRole('button', { name: 'Save' }).click();
    await expect.poll(async () => Math.round((await page.locator('.jelly', { hasText: 'Write proposal' }).boundingBox())!.height)).toBe(Math.round(45 * 52 / 60));
    // an event dropped into its space moves it, it never shrinks
    await page.keyboard.press('c');
    await page.getByLabel('Title').fill('Interruption');
    await page.getByLabel('Start date').fill('2026-11-17');
    await page.getByLabel('End date').fill('2026-11-17');
    await page.getByLabel('Start time').fill('10:30');
    await page.getByLabel('End time').fill('11:30');
    await page.getByRole('button', { name: 'Create' }).click();
    await page.waitForTimeout(700);
    expect(Math.round((await page.locator('.jelly', { hasText: 'Write proposal' }).boundingBox())!.height)).toBe(Math.round(45 * 52 / 60));
    await noOverlap(page, 'Write proposal', 'Interruption');
  });

  test('dragging pins a block (also to another day); a later event bumps it to the nearest gap; unpin returns it to auto', async ({ page }) => {
    await open(page);
    await sample(page);
    await scrollTo(page, 9);
    const j = page.locator('.jelly', { hasText: 'Write proposal' });
    const box = (await j.boundingBox())!;
    const to = await at(page, '2026-11-18', 16);
    await page.mouse.move(box.x + box.width / 2, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y + 10, { steps: 8 });
    await expect(page.getByTestId('jelly-ghost')).toBeVisible();
    await page.mouse.up();
    const col = page.locator('.tg-col[data-date="2026-11-18"]');
    const pinned = col.locator('.jelly', { hasText: 'Write proposal' });
    await expect(pinned).toHaveClass(/jelly--pinned/);
    await expect(pinned.getByLabel('Pinned')).toBeVisible();
    const pb = (await pinned.boundingBox())!;
    expect(Math.abs(pb.y - to.y)).toBeLessThan(3);

    // an event lands on the pinned spot: the block slides to a free gap instead of overlapping
    await page.keyboard.press('c');
    await page.getByLabel('Title').fill('Squatter');
    await page.getByLabel('Start date').fill('2026-11-18');
    await page.getByLabel('End date').fill('2026-11-18');
    await page.getByLabel('Start time').fill('16:30');
    await page.getByLabel('End time').fill('17:30');
    await page.getByRole('button', { name: 'Create' }).click();
    const bumped = col.locator('.jelly', { hasText: 'Write proposal' });
    await expect(bumped).toHaveClass(/jelly--bumped/);
    await noOverlap(page, 'Write proposal', 'Squatter');
    // the nearest gap is before the event, still the same day
    await expect.poll(async () => (await bumped.boundingBox())!.y < (await page.locator('.ev-slot', { hasText: 'Squatter' }).boundingBox())!.y).toBe(true);

    await bumped.click();
    await page.getByRole('button', { name: 'Unpin' }).click();
    await expect(col.locator('.jelly--pinned')).toHaveCount(0);
    await expect(col.locator('.jelly', { hasText: 'Write proposal' })).toBeVisible();
  });

  test('a block that fits nowhere waits in the Unscheduled tray, and dragging it onto the grid pins it', async ({ page }) => {
    await open(page);
    await sample(page);
    await expect(page.getByTestId('jelly-tray')).toHaveCount(0);
    await page.getByLabel('Add jelly task').fill('Marathon 600m');
    await page.keyboard.press('Enter');
    const chip = page.locator('[data-testid="tray-chip"]', { hasText: 'Marathon' });
    await expect(chip).toBeVisible();
    await expect(chip).toContainText(/No (single gap|free time)/);
    await expect(page.locator('.jelly', { hasText: 'Marathon' })).toHaveCount(0);

    await scrollTo(page, 5);
    const cb = (await chip.boundingBox())!;
    const to = await at(page, '2026-11-21', 6);
    await page.mouse.move(cb.x + 20, cb.y + 10);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y + 10, { steps: 8 });
    await page.mouse.up();
    await expect(page.getByTestId('jelly-tray')).toHaveCount(0);
    const placed = page.locator('.tg-col[data-date="2026-11-21"] .jelly', { hasText: 'Marathon' });
    await expect(placed).toHaveClass(/jelly--pinned/);
    expect(Math.round((await placed.boundingBox())!.height)).toBe(520);
  });

  test('a custom window keeps a block in its hours', async ({ page }) => {
    await open(page);
    await sample(page);
    const j = page.locator('.jelly', { hasText: 'Evening reading' });
    await expect(j).toBeVisible();
    await j.click();
    await expect(page.getByLabel('Time window')).toHaveValue('custom');
    await page.getByLabel('Time window').selectOption('anytime');
    await page.getByRole('button', { name: 'Save' }).click();
    // anytime: the first gap after now that fits 30 minutes is 12:00-12:30, not the 18:00 custom window
    await expect.poll(async () => {
      const y = (await page.locator('.jelly', { hasText: 'Evening reading' }).boundingBox())!.y;
      return Math.abs(y - (await at(page, '2026-11-17', 12)).y) < 3;
    }).toBe(true);
  });
});

test.describe('extra time zones', () => {
  test('add a zone in settings: a labelled gutter column with its own hours, persisted; remove it again', async ({ page }) => {
    const errors = await open(page);
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByLabel('Search time zones').fill('london');
    await page.getByRole('listbox', { name: 'Matching time zones' }).getByRole('option', { name: /London/ }).click();
    await page.getByLabel('Search time zones').fill('tokyo');
    await page.getByRole('listbox', { name: 'Matching time zones' }).getByRole('option', { name: /Tokyo/ }).click();
    await expect(page.locator('.set-zones li')).toHaveCount(2);
    // reorder: Tokyo first
    await page.getByRole('button', { name: 'Move Tokyo earlier' }).click();
    await expect(page.locator('.set-zones li').first()).toHaveAttribute('data-zone', 'Asia/Tokyo');
    await page.keyboard.press('Escape');

    const zones = page.locator('.tg-gutter');
    await expect(zones).toHaveCount(3);
    expect(await zones.evaluateAll((els) => els.map((e) => e.getAttribute('data-zone')))).toEqual(['Asia/Tokyo', 'Europe/London', 'America/Toronto']);
    await expect(page.locator('.tg-corner[data-zone="Europe/London"]')).toContainText('London');
    // 10:00 in Toronto (EST) is 15:00 in London and 00:00 (+1 day) in Tokyo
    await expect(page.locator('.tg-gutter[data-zone="America/Toronto"] .tg-hour').nth(9)).toHaveText('10:00');
    await expect(page.locator('.tg-gutter[data-zone="Europe/London"] .tg-hour').nth(9)).toHaveText('15:00');
    await expect(page.locator('.tg-gutter[data-zone="Asia/Tokyo"] .tg-hour').nth(9)).toContainText('00:00');
    await page.keyboard.press('d');
    await expect(page.locator('.tg-gutter')).toHaveCount(3);

    await page.reload();
    await expect(page.locator('.tg-gutter')).toHaveCount(3);

    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('button', { name: 'Remove Tokyo' }).click();
    await page.getByRole('button', { name: 'Remove London' }).click();
    await page.keyboard.press('Escape');
    await expect(page.locator('.tg-gutter')).toHaveCount(1);
    expect(errors).toEqual([]);
  });

  test('event hover shows the time in each zone', async ({ page }) => {
    await open(page);
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByLabel('Search time zones').fill('london');
    await page.getByRole('listbox', { name: 'Matching time zones' }).getByRole('option', { name: /London/ }).click();
    await page.keyboard.press('Escape');
    await page.keyboard.press('c');
    await page.getByLabel('Title').fill('Global call');
    await page.keyboard.press('Enter');
    const title = await page.locator('.ev', { hasText: 'Global call' }).getAttribute('title');
    expect(title).toContain('Global call');
    expect(title).toMatch(/UTC\+0/);
    expect(title).toMatch(/UTC-5/);
  });
});
