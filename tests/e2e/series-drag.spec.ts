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
const sample = (page: Page) => page.getByRole('button', { name: 'Add sample events' }).first().click();
const scrollTo = (page: Page, hour: number) => page.locator('.tg').evaluate((el, h) => { el.scrollTop = h * 52; }, hour);
const col = (page: Page, date: string) => page.locator(`.tg-col[data-date="${date}"]`);
async function at(page: Page, date: string, hour: number, min = 0) {
  const b = (await col(page, date).boundingBox())!;
  const cb = (await page.locator('.tg-cols').boundingBox())!;
  return { x: b.x + b.width / 2, y: cb.y + (hour * 60 + min) * (52 / 60) };
}
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
}
const centre = async (loc: ReturnType<Page['locator']>) => { const b = (await loc.boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
const scopeDialog = (page: Page) => page.getByRole('dialog', { name: /recurring event/i });

test.describe('recurring events', () => {
  test('edit "this event" changes one occurrence only', async ({ page }) => {
    await open(page);
    await sample(page);
    await scrollTo(page, 5);
    await col(page, '2026-11-19').locator('.ev', { hasText: 'Morning practice' }).click();
    await page.getByLabel('Title').fill('Practice (long)');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(scopeDialog(page)).toBeVisible();
    await expect(scopeDialog(page).getByRole('radio', { name: 'This event' })).toBeChecked();
    await scopeDialog(page).getByRole('button', { name: 'Save' }).click();
    await expect(col(page, '2026-11-19').locator('.ev', { hasText: 'Practice (long)' })).toHaveCount(1);
    await expect(col(page, '2026-11-18').locator('.ev', { hasText: 'Morning practice' })).toHaveCount(1);
    await expect(col(page, '2026-11-20').locator('.ev', { hasText: 'Morning practice' })).toHaveCount(1);
    await page.reload();
    await scrollTo(page, 5);
    await expect(col(page, '2026-11-19').locator('.ev', { hasText: 'Practice (long)' })).toHaveCount(1);
  });

  test('edit "this and following" splits the series; "all events" renames the rest', async ({ page }) => {
    await open(page);
    await sample(page);
    await scrollTo(page, 5);
    await col(page, '2026-11-19').locator('.ev', { hasText: 'Morning practice' }).click();
    await page.getByLabel('Title').fill('Evening practice');
    await page.getByLabel('Start time').fill('18:00');
    await page.getByLabel('End time').fill('18:45');
    await page.getByRole('button', { name: 'Save' }).click();
    await scopeDialog(page).getByText('This and following events').click();
    await scopeDialog(page).getByRole('button', { name: 'Save' }).click();
    await scrollTo(page, 5);
    await expect(col(page, '2026-11-18').locator('.ev', { hasText: 'Morning practice' })).toHaveCount(1);
    await expect(col(page, '2026-11-19').locator('.ev', { hasText: 'Morning practice' })).toHaveCount(0);
    await scrollTo(page, 14);
    for (const d of ['2026-11-19', '2026-11-20', '2026-11-22']) await expect(col(page, d).locator('.ev', { hasText: 'Evening practice' })).toContainText('18:00 – 18:45');
    // rename all events of the new series from a later day
    await col(page, '2026-11-21').locator('.ev', { hasText: 'Evening practice' }).click();
    await page.getByLabel('Title').fill('Dusk practice');
    await page.getByRole('button', { name: 'Save' }).click();
    await scopeDialog(page).getByText('All events').click();
    await scopeDialog(page).getByRole('button', { name: 'Save' }).click();
    for (const d of ['2026-11-19', '2026-11-22']) await expect(col(page, d).locator('.ev', { hasText: 'Dusk practice' })).toHaveCount(1);
    await scrollTo(page, 5);
    await expect(col(page, '2026-11-17').locator('.ev', { hasText: 'Morning practice' })).toHaveCount(1);
  });

  test('delete offers the same three choices, with undo', async ({ page }) => {
    await open(page);
    await sample(page);
    await scrollTo(page, 5);
    await col(page, '2026-11-19').locator('.ev', { hasText: 'Morning practice' }).click();
    await page.getByRole('button', { name: 'Delete' }).click();
    await expect(scopeDialog(page)).toContainText('Delete recurring event');
    await scopeDialog(page).getByRole('button', { name: 'Delete' }).click(); // default: this event
    await expect(col(page, '2026-11-19').locator('.ev', { hasText: 'Morning practice' })).toHaveCount(0);
    await expect(col(page, '2026-11-20').locator('.ev', { hasText: 'Morning practice' })).toHaveCount(1);
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(col(page, '2026-11-19').locator('.ev', { hasText: 'Morning practice' })).toHaveCount(1);
    await col(page, '2026-11-20').locator('.ev', { hasText: 'Morning practice' }).click();
    await page.getByRole('button', { name: 'Delete' }).click();
    await scopeDialog(page).getByText('This and following events').click();
    await scopeDialog(page).getByRole('button', { name: 'Delete' }).click();
    await expect(col(page, '2026-11-20').locator('.ev', { hasText: 'Morning practice' })).toHaveCount(0);
    await expect(col(page, '2026-11-19').locator('.ev', { hasText: 'Morning practice' })).toHaveCount(1);
  });

  test('dragging a recurring occurrence asks which events to move', async ({ page }) => {
    await open(page);
    await sample(page);
    await scrollTo(page, 5);
    const from = await centre(col(page, '2026-11-19').locator('.ev', { hasText: 'Morning practice' }));
    await drag(page, from, { x: from.x, y: from.y + 2 * 52 }); // two hours down
    await expect(scopeDialog(page)).toContainText('Move recurring event');
    await scopeDialog(page).getByRole('button', { name: 'Move' }).click();
    await expect(col(page, '2026-11-19').locator('.ev', { hasText: 'Morning practice' })).toContainText('08:00');
    await expect(col(page, '2026-11-18').locator('.ev', { hasText: 'Morning practice' })).toContainText('06:00');
  });
});

test.describe('month view', () => {
  test('drag an event to another day keeps its time; click an empty day creates', async ({ page }) => {
    await open(page);
    await sample(page);
    await page.keyboard.press('m');
    const lunch = page.locator('.mv-cell[data-date="2026-11-17"] .mv-chip', { hasText: 'Lunch' });
    await expect(lunch).toContainText('12:30');
    const to = await centre(page.locator('.mv-cell[data-date="2026-11-24"]'));
    await drag(page, await centre(lunch), to);
    await expect(page.locator('.mv-cell[data-date="2026-11-17"] .mv-chip', { hasText: 'Lunch' })).toHaveCount(0);
    const moved = page.locator('.mv-cell[data-date="2026-11-24"] .mv-chip', { hasText: 'Lunch' });
    await expect(moved).toContainText('12:30');
    await page.reload();
    await page.keyboard.press('m');
    await expect(page.locator('.mv-cell[data-date="2026-11-24"] .mv-chip', { hasText: 'Lunch' })).toHaveCount(1);

    const cell = (await page.locator('.mv-cell[data-date="2026-11-27"]').boundingBox())!;
    await page.mouse.click(cell.x + cell.width - 12, cell.y + cell.height - 12);
    await page.getByLabel('Title').fill('Day off');
    await expect(page.getByLabel('Start date')).toHaveValue('2026-11-27');
    await page.getByRole('button', { name: 'Create' }).click();
    await expect(page.locator('.mv-cell[data-date="2026-11-27"] .mv-chip', { hasText: 'Day off' })).toHaveCount(1);
  });

  test('a multi-day all-day event is one continuous bar in the same row of each day', async ({ page }) => {
    await open(page);
    await sample(page);
    await page.keyboard.press('m');
    const a = page.locator('.mv-cell[data-date="2026-11-20"] .mv-chip', { hasText: 'Trip' });
    const b = page.locator('.mv-cell[data-date="2026-11-21"] .mv-chip[aria-label="Trip"]');
    await expect(a).toHaveCount(1);
    await expect(a).toHaveClass(/mv-chip--r/);
    await expect(b).toHaveClass(/mv-chip--l/);
    const ya = (await a.boundingBox())!.y;
    const yb = (await b.boundingBox())!.y;
    expect(Math.abs(ya - yb)).toBeLessThan(1.5);
  });

  test('a timed event that crosses midnight shows on both days in week and month views', async ({ page }) => {
    await open(page);
    await page.keyboard.press('c');
    await page.getByLabel('Title').fill('Night shift');
    await page.getByLabel('Start date').fill('2026-11-18');
    await page.getByLabel('Start time').fill('22:00');
    await page.getByLabel('End date').fill('2026-11-19');
    await page.getByLabel('End time').fill('02:00');
    await page.getByRole('button', { name: 'Create' }).click();
    const first = col(page, '2026-11-18').locator('.ev', { hasText: 'Night shift' });
    const second = col(page, '2026-11-19').locator('.ev', { hasText: 'Night shift' });
    await scrollTo(page, 0);
    await expect(second).toHaveCount(1);
    const sb = (await second.boundingBox())!;
    const cb = (await page.locator('.tg-cols').boundingBox())!;
    expect(Math.abs(sb.y - cb.y)).toBeLessThan(2); // starts at midnight
    expect(Math.abs(sb.height - 2 * 52)).toBeLessThan(3); // two hours
    await scrollTo(page, 18);
    const fb = (await first.boundingBox())!;
    expect(Math.abs(fb.height - 2 * 52)).toBeLessThan(3); // 22:00 to midnight
    await page.keyboard.press('m');
    await expect(page.locator('.mv-cell[data-date="2026-11-18"] .mv-chip', { hasText: 'Night shift' })).toHaveCount(1);
    await expect(page.locator('.mv-cell[data-date="2026-11-19"] .mv-chip--l')).toHaveCount(1);
  });
});

test.describe('all-day and timed', () => {
  test('drag an all-day event onto the time grid and back to the all-day row', async ({ page }) => {
    await open(page);
    await sample(page);
    await scrollTo(page, 8);
    const trip = page.locator('.tg-ad-cell .chip', { hasText: 'Trip' });
    await expect(trip).toHaveCount(1);
    const to = await at(page, '2026-11-18', 11, 10);
    await drag(page, await centre(trip), to);
    const timed = col(page, '2026-11-18').locator('.ev', { hasText: 'Trip' });
    await expect(timed).toContainText('11:00 – 12:00');
    await expect(page.locator('.tg-ad-cell .chip', { hasText: 'Trip' })).toHaveCount(0);

    const ad = page.locator('.tg-ad-cell').nth(3); // Thursday
    await drag(page, await centre(timed), await centre(ad));
    await expect(page.locator('.tg-ad-cell').nth(3).locator('.chip', { hasText: 'Trip' })).toHaveCount(1);
    await expect(col(page, '2026-11-18').locator('.ev', { hasText: 'Trip' })).toHaveCount(0);
    await page.reload();
    await expect(page.locator('.tg-ad-cell').nth(3).locator('.chip', { hasText: 'Trip' })).toHaveCount(1);
  });
});
