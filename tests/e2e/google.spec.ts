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

  await page.getByLabel('Work (demo Google)').uncheck({ force: true });
  await expect(page.locator('.ev', { hasText: 'Design review' })).toHaveCount(0);
  await expect(page.locator('.ev', { hasText: 'Lunch' })).toBeVisible();
});
