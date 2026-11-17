import { expect, test } from '@playwright/test';

test('phone: day view, drawer, no horizontal scroll, new event sheet', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-17T15:20:00Z'));
  await page.goto('/');
  await expect(page.locator('.tg-dayhead')).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(page.getByRole('radio', { name: 'Week' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Toggle sidebar' }).click();
  await expect(page.locator('.mini')).toBeVisible();
  await page.locator('.side-scrim').click({ position: { x: 370, y: 400 } });
  await page.getByRole('button', { name: 'New event' }).click();
  const dlg = page.getByRole('dialog', { name: 'New event' });
  await expect(dlg).toBeVisible();
  const box = (await dlg.boundingBox())!;
  expect(box.x).toBeLessThanOrEqual(1);
  expect(box.x + box.width).toBeGreaterThanOrEqual(389);
  await page.getByLabel('Title').fill('Phone event');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.locator('.ev', { hasText: 'Phone event' })).toBeVisible();
});
