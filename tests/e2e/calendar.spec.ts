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

/** Viewport position of a time in a day column. */
async function at(page: Page, date: string, hour: number, min = 0) {
  const b = (await page.locator(`.tg-col[data-date="${date}"]`).boundingBox())!;
  const cb = (await page.locator('.tg-cols').boundingBox())!;
  return { x: b.x + b.width / 2, y: cb.y + (hour * 60 + min) * (52 / 60) };
}

async function scrollTo(page: Page, hour: number) {
  await page.locator('.tg').evaluate((el, h) => { el.scrollTop = h * 52; }, hour);
}

test('shows the week view with a current-time line and the Google setup state when no client id is configured', async ({ page }) => {
  const errors = await open(page);
  await expect(page.locator('.tg-dayhead')).toHaveCount(7);
  await expect(page.locator('.nowline')).toHaveCount(1);
  await expect(page.getByText('Connect Google Calendar').first()).toBeVisible();
  await expect(page.getByText('Google sync is not set up in this build')).toBeVisible();
  expect(errors).toEqual([]);
});

test('creates an event by dragging on the grid, and it survives a reload', async ({ page }) => {
  await open(page);
  await scrollTo(page, 9);
  const a = await at(page, '2026-11-18', 13);
  const b = await at(page, '2026-11-18', 14, 30);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 6 });
  await page.mouse.up();
  await page.getByLabel('Title').fill('Planning chat');
  await page.getByRole('button', { name: 'Create' }).click();
  const ev = page.locator('.ev', { hasText: 'Planning chat' });
  await expect(ev).toBeVisible();
  await expect(ev).toContainText('13:00 – 14:30');
  await page.reload();
  await expect(page.locator('.ev', { hasText: 'Planning chat' })).toBeVisible();
});

test('drags an event to a new day and time and resizes it by its bottom edge', async ({ page }) => {
  await open(page);
  await scrollTo(page, 9);
  const a = await at(page, '2026-11-18', 15);
  await page.mouse.click(a.x, a.y);
  await page.getByLabel('Title').fill('Move me');
  await page.getByRole('button', { name: 'Create' }).click();
  const ev = page.locator('.ev', { hasText: 'Move me' });
  await expect(ev).toContainText('15:00 – 16:00');
  const box = (await ev.boundingBox())!;
  const to = await at(page, '2026-11-19', 17);
  await page.mouse.move(box.x + box.width / 2, box.y + 14);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y + 14, { steps: 8 });
  await page.mouse.up();
  const moved = page.locator('.ev', { hasText: 'Move me' });
  await expect(moved).toContainText('17:00 – 18:00');
  const mb = (await moved.boundingBox())!;
  await page.mouse.move(mb.x + mb.width / 2, mb.y + mb.height - 2);
  await page.mouse.down();
  await page.mouse.move(mb.x + mb.width / 2, mb.y + mb.height + 50, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator('.ev', { hasText: 'Move me' })).toContainText('17:00 – 19:00');
});

test('lays out overlapping events side by side', async ({ page }) => {
  await open(page);
  for (const name of ['One', 'Two']) {
    await page.keyboard.press('c');
    await page.getByLabel('Title').fill(name);
    await page.getByLabel('Start date').fill('2026-11-20');
    await page.getByLabel('End date').fill('2026-11-20');
    await page.getByLabel('Start time').fill('09:00');
    await page.getByLabel('End time').fill('10:00');
    await page.getByRole('button', { name: 'Create' }).click();
  }
  const boxes = [(await page.locator('.ev-slot', { hasText: 'One' }).boundingBox())!, (await page.locator('.ev-slot', { hasText: 'Two' }).boundingBox())!].sort((p, q) => p.x - q.x);
  const [left, right] = boxes as [typeof boxes[0], typeof boxes[0]];
  expect(Math.abs(left.width - right.width)).toBeLessThan(2);
  expect(right.x).toBeGreaterThanOrEqual(left.x + left.width - 2);
});

test('keyboard navigation, views, and delete with undo', async ({ page }) => {
  await open(page);
  await expect(page.locator('.bar-title')).toContainText('Nov 16 – 22, 2026');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.bar-title')).toContainText('Nov 23 – 29, 2026');
  await page.keyboard.press('t');
  await expect(page.locator('.bar-title')).toContainText('Nov 16 – 22, 2026');
  await page.keyboard.press('m');
  await expect(page.getByTestId('monthview')).toBeVisible();
  await expect(page.locator('.bar-title')).toContainText('November 2026');
  await page.keyboard.press('a');
  await expect(page.getByTestId('agendaview')).toBeVisible();
  await page.keyboard.press('d');
  await expect(page.locator('.tg-dayhead')).toHaveCount(1);
  await page.keyboard.press('w');
  await page.getByRole('button', { name: 'Add sample events' }).first().click();
  await page.locator('.ev', { hasText: 'Lunch' }).click();
  await page.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).last().click();
  await expect(page.locator('.ev', { hasText: 'Lunch' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('.ev', { hasText: 'Lunch' })).toBeVisible();
});

test('a jelly block moves out of the way when an event is created in its space', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Add sample events' }).first().click();
  const jelly = page.locator('.jelly', { hasText: 'Write proposal' });
  await expect(jelly).toBeVisible();
  const before = (await jelly.boundingBox())!.height;
  await page.keyboard.press('c');
  await page.getByLabel('Title').fill('Interruption');
  await page.getByLabel('Start date').fill('2026-11-17');
  await page.getByLabel('End date').fill('2026-11-17');
  await page.getByLabel('Start time').fill('11:00');
  await page.getByLabel('End time').fill('12:00');
  await page.getByRole('button', { name: 'Create' }).click();
  await page.waitForTimeout(800);
  const after = await page.locator('.jelly', { hasText: 'Write proposal' }).boundingBox();
  const wall = (await page.locator('.ev-slot', { hasText: 'Interruption' }).boundingBox())!;
  expect(before).toBeGreaterThan(0);
  // The jelly block moved out of the way: it no longer overlaps the new event.
  expect(after === null || after.y + after.height <= wall.y + 1 || after.y >= wall.y + wall.height - 1).toBe(true);
});

test('daily recurring events appear on every visible day from their start', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Add sample events' }).first().click();
  await expect(page.locator('.ev', { hasText: 'Morning practice' })).toHaveCount(6);
});

test('editor time fields follow the 12/24 hour setting, not the browser locale', async ({ page }) => {
  await open(page);
  await page.keyboard.press('c');
  await expect(page.getByLabel('Start time')).toHaveValue(/^\d\d:\d\d$/); // 24-hour (the locale is en-GB here)
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('radio', { name: '12-hour' }).click();
  await page.keyboard.press('Escape');
  await page.keyboard.press('c');
  await expect(page.getByLabel('Start time')).toHaveValue(/^\d{1,2}:\d\d (AM|PM)$/);
  await page.getByLabel('Title').fill('Twelve hour');
  await page.getByLabel('Start date').fill('2026-11-19');
  await page.getByLabel('End date').fill('2026-11-19');
  await page.getByLabel('Start time').fill('3pm');
  await page.getByLabel('End time').click();
  await page.getByRole('option', { name: '4:30 PM' }).click();
  await expect(page.getByLabel('End time')).toHaveValue('4:30 PM');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.locator('.ev', { hasText: 'Twelve hour' })).toContainText('3 PM – 4:30 PM');
  await page.locator('.ev', { hasText: 'Twelve hour' }).click();
  await expect(page.getByLabel('Start time')).toHaveValue('3:00 PM');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Edit event' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('radio', { name: '24-hour' }).click();
  await page.keyboard.press('Escape');
  await page.locator('.ev', { hasText: 'Twelve hour' }).click();
  await expect(page.getByLabel('Start time')).toHaveValue('15:00');
});

test.describe('import and export', () => {
  test('exports ICS and a JSON backup, and a fresh browser profile restores from both', async ({ page, browser }) => {
    await open(page);
    await page.getByRole('button', { name: 'Add sample events' }).first().click();
    await page.getByRole('button', { name: 'Settings' }).click();
    const [ics] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Calendar (.ics)' }).click()]);
    expect(ics.suggestedFilename()).toMatch(/^jelly-calendar-\d{4}-\d{2}-\d{2}\.ics$/);
    const icsText = (await import('node:fs')).readFileSync((await ics.path())!, 'utf8');
    expect(icsText).toContain('BEGIN:VCALENDAR');
    expect(icsText).toContain('SUMMARY:Morning practice');
    expect(icsText).toContain('RRULE:FREQ=DAILY');
    const [bak] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Backup (.json)' }).click()]);
    const bakPath = (await bak.path())!;

    const fresh = await browser.newContext({ timezoneId: 'America/Toronto', locale: 'en-GB', viewport: { width: 1440, height: 900 }, baseURL: 'http://127.0.0.1:4183' });
    const p2 = await fresh.newPage();
    await p2.clock.setFixedTime(NOW);
    await p2.goto('/');
    await expect(p2.getByText('Nothing here yet')).toBeVisible();
    await p2.getByRole('button', { name: 'Settings' }).click();
    await p2.getByLabel('Import file').setInputFiles({ name: 'export.ics', mimeType: 'text/calendar', buffer: Buffer.from(icsText) });
    await expect(p2.getByRole('status').filter({ hasText: 'Imported' })).toContainText('Imported 9 events');
    await p2.keyboard.press('Escape');
    await p2.locator('.tg').evaluate((el) => { el.scrollTop = 5 * 52; });
    await expect(p2.locator('.ev', { hasText: 'Morning practice' })).toHaveCount(6);
    await expect(p2.locator('.tg-ad-cell .chip', { hasText: 'Trip' })).toHaveCount(1);
    // the same file again replaces, it does not duplicate
    await p2.getByRole('button', { name: 'Settings' }).click();
    await p2.getByLabel('Import file').setInputFiles({ name: 'export.ics', mimeType: 'text/calendar', buffer: Buffer.from(icsText) });
    await expect(p2.getByRole('status').filter({ hasText: 'Imported' })).toContainText('9 replaced');
    await p2.keyboard.press('Escape');
    await expect(p2.locator('.ev', { hasText: 'Morning practice' })).toHaveCount(6);
    // a foreign file with problems reports them
    await p2.getByRole('button', { name: 'Settings' }).click();
    const foreign = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:q@x', 'DTSTART:20261119T150000Z', 'DTEND:20261119T160000Z', 'SUMMARY:From elsewhere', 'END:VEVENT', 'BEGIN:VEVENT', 'UID:r@x', 'DTSTART:20261119T150000Z', 'DTEND:20261119T140000Z', 'SUMMARY:Broken', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    await p2.getByLabel('Import file').setInputFiles({ name: 'other.ics', mimeType: 'text/calendar', buffer: Buffer.from(foreign) });
    await expect(p2.getByRole('status').filter({ hasText: 'Imported 1 event' })).toContainText('Broken');
    await fresh.close();

    const fresh2 = await browser.newContext({ timezoneId: 'America/Toronto', locale: 'en-GB', viewport: { width: 1440, height: 900 }, baseURL: 'http://127.0.0.1:4183' });
    const p3 = await fresh2.newPage();
    await p3.clock.setFixedTime(NOW);
    await p3.goto('/');
    await p3.getByRole('button', { name: 'Settings' }).click();
    await p3.getByLabel('Import file').setInputFiles(bakPath);
    await expect(p3.getByRole('status').filter({ hasText: 'Imported' })).toContainText('flexible tasks');
    await p3.keyboard.press('Escape');
    await expect(p3.locator('.jelly', { hasText: 'Write proposal' })).toBeVisible();
    await p3.getByRole('button', { name: 'Settings' }).click();
    await p3.getByLabel('Import file').setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{"format":"nope"}') });
    await expect(p3.getByRole('status').filter({ hasText: 'not a Jelly Calendar backup' })).toBeVisible();
    await fresh2.close();
  });
});
