import { expect, test } from '@playwright/test';

// Runs against the VITE_GOOGLE_MOCK=1 build: an in-memory fake stands in for Google. It checks the UI wiring
// (connect, calendar list, show/hide, create and delete routed to Google); it says nothing about live Google.
test('connect, show Google and local events together, create/delete in Google, hide a Google calendar', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-17T15:20:00Z'));
  await page.goto('/');
  await page.getByRole('button', { name: 'Connect Google Calendar' }).click();
  await expect(page.getByText('Work (demo Google)')).toBeVisible();
  await page.locator('.tg').evaluate((el) => { el.scrollTop = 12 * 52; });
  await expect(page.locator('.ev', { hasText: 'Design review' })).toBeVisible();
  await page.keyboard.press('c');
  await page.getByLabel('Title').fill('Lunch');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.locator('.ev', { hasText: 'Lunch' })).toBeVisible();

  await page.keyboard.press('c');
  await page.getByLabel('Title').fill('Created in Google');
  await page.getByLabel('Calendar', { exact: true }).selectOption({ label: 'Work (demo Google) (Google)' });
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.locator('.ev', { hasText: 'Created in Google' })).toBeVisible();
  await page.locator('.ev', { hasText: 'Created in Google' }).click();
  await page.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).last().click();
  await expect(page.locator('.ev', { hasText: 'Created in Google' })).toHaveCount(0);

  await page.getByLabel('Work (demo Google)', { exact: true }).uncheck({ force: true });
  await expect(page.locator('.ev', { hasText: 'Design review' })).toHaveCount(0);
  await expect(page.locator('.ev', { hasText: 'Lunch' })).toBeVisible();
});

const SCOPE = /recurring event/i;
async function connect(page: import('@playwright/test').Page) {
  await page.clock.setFixedTime(new Date('2026-11-17T15:20:00Z'));
  await page.goto('/');
  await page.getByRole('button', { name: 'Connect Google Calendar' }).click();
  await expect(page.getByText('Work (demo Google)')).toBeVisible();
  await page.locator('.tg').evaluate((el) => { el.scrollTop = 12 * 52; });
}
const day = (page: import('@playwright/test').Page, date: string) => page.locator(`.tg-col[data-date="${date}"]`);

test('edit a repeating Google event: this event, then all events, through instance ids', async ({ page }) => {
  await connect(page);
  await day(page, '2026-11-17').locator('.ev', { hasText: 'Weekly review' }).click();
  await expect(page.getByText('Part of a repeating Google event')).toBeVisible();
  await page.getByLabel('Title').fill('Review (just today)');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('dialog', { name: SCOPE }).getByRole('button', { name: 'Save' }).click(); // this event
  await expect(day(page, '2026-11-17').locator('.ev', { hasText: 'Review (just today)' })).toHaveCount(1);
  await page.keyboard.press('ArrowRight');
  await page.locator('.tg').evaluate((el) => { el.scrollTop = 12 * 52; });
  await expect(day(page, '2026-11-24').locator('.ev', { hasText: 'Weekly review' })).toHaveCount(1);

  await day(page, '2026-11-24').locator('.ev', { hasText: 'Weekly review' }).click();
  await page.getByLabel('Title').fill('Review (all)');
  await page.getByLabel('Start time').fill('17:00');
  await page.getByLabel('End time').fill('17:30');
  await page.getByRole('button', { name: 'Save' }).click();
  const dlg = page.getByRole('dialog', { name: SCOPE });
  await dlg.getByText('All events').click();
  await dlg.getByRole('button', { name: 'Save' }).click();
  await expect(day(page, '2026-11-24').locator('.ev', { hasText: 'Review (all)' })).toContainText('17:00 – 17:30');
  await page.keyboard.press('ArrowRight');
  await expect(day(page, '2026-12-01').locator('.ev', { hasText: 'Review (all)' })).toHaveCount(1);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect(day(page, '2026-11-17').locator('.ev', { hasText: 'Review (just today)' })).toHaveCount(1); // the exception survived
});

test('this and following splits a Google series; delete asks the same question', async ({ page }) => {
  await connect(page);
  await page.keyboard.press('ArrowRight');
  await page.locator('.tg').evaluate((el) => { el.scrollTop = 12 * 52; });
  await day(page, '2026-11-24').locator('.ev', { hasText: 'Weekly review' }).click();
  await page.getByLabel('Title').fill('Retro');
  await page.getByRole('button', { name: 'Save' }).click();
  const dlg = page.getByRole('dialog', { name: SCOPE });
  await dlg.getByText('This and following events').click();
  await dlg.getByRole('button', { name: 'Save' }).click();
  await expect(day(page, '2026-11-24').locator('.ev', { hasText: 'Retro' })).toHaveCount(1);
  await page.keyboard.press('ArrowRight');
  await expect(day(page, '2026-12-01').locator('.ev', { hasText: 'Retro' })).toHaveCount(1);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect(day(page, '2026-11-17').locator('.ev', { hasText: 'Weekly review' })).toHaveCount(1);

  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await day(page, '2026-12-01').locator('.ev', { hasText: 'Retro' }).click();
  await page.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('dialog', { name: SCOPE }).getByText('This and following events').click();
  await page.getByRole('dialog', { name: SCOPE }).getByRole('button', { name: 'Delete' }).click();
  await expect(day(page, '2026-12-01').locator('.ev', { hasText: 'Retro' })).toHaveCount(0);
  await page.keyboard.press('ArrowLeft');
  await expect(day(page, '2026-11-24').locator('.ev', { hasText: 'Retro' })).toHaveCount(1);
});

test('move an event from one Google calendar to another (events.move)', async ({ page }) => {
  await connect(page);
  await page.keyboard.press('c');
  await page.getByLabel('Title').fill('Wanders');
  await page.getByLabel('Calendar', { exact: true }).selectOption({ label: 'Work (demo Google) (Google)' });
  await page.getByRole('button', { name: 'Create' }).click();
  const ev = page.locator('.ev', { hasText: 'Wanders' });
  await expect(ev).toBeVisible();
  const before = await ev.evaluate((e) => getComputedStyle(e).getPropertyValue('--ev').trim());
  await ev.click();
  await page.getByLabel('Calendar', { exact: true }).selectOption({ label: 'Home (demo Google) (Google)' });
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('dialog', { name: 'Edit event' })).toHaveCount(0);
  const after = await page.locator('.ev', { hasText: 'Wanders' }).evaluate((e) => getComputedStyle(e).getPropertyValue('--ev').trim());
  expect(after).not.toBe(before);
  await page.getByLabel('Work (demo Google)', { exact: true }).uncheck({ force: true });
  await expect(page.locator('.ev', { hasText: 'Wanders' })).toBeVisible(); // it lives in Home now
  await page.getByLabel('Home (demo Google)', { exact: true }).uncheck({ force: true });
  await expect(page.locator('.ev', { hasText: 'Wanders' })).toHaveCount(0);
});
