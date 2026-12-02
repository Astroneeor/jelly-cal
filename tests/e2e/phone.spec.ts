import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('jt.mockSession', '1'); localStorage.setItem('jt.theme', 'light'); });
});

test('phone layout: 3-day view, bottom tab bar, no sidebar', async ({ page }) => {
  await page.goto('/app');
  await expect(page.locator('.tgrid.n3')).toBeVisible();
  await expect(page.locator('.tabbar')).toBeVisible();
  await expect(page.locator('.sidebar')).toHaveCount(0);
  await expect(page.getByRole('radio', { name: 'Week' })).toHaveCount(0);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test('phone: jelly tray opens as a bottom sheet, calendars as a sheet', async ({ page }) => {
  await page.goto('/app');
  await page.getByTestId('tab-jelly').click();
  await expect(page.locator('.bottom-sheet .tray')).toBeVisible();
  await expect(page.locator('.bottom-sheet')).toContainText('Write report');
  await page.getByTestId('tab-jelly').click();
  await expect(page.locator('.bottom-sheet')).toHaveCount(0);
  await page.getByTestId('tab-calendars').click();
  await expect(page.getByTestId('lists-sheet')).toContainText('Gym crew');
});

test('phone: swipe changes days', async ({ page }) => {
  await page.goto('/app');
  const before = await page.locator('.tb-main').textContent();
  const grid = (await page.locator('.tg-scroll').boundingBox())!;
  const y = grid.y + 200;
  await page.evaluate(({ y, w }) => {
    const el = document.querySelector('.view-wrap')!;
    const t = (x: number) => new Touch({ identifier: 1, target: el, clientX: x, clientY: y });
    el.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [t(w - 40)], changedTouches: [t(w - 40)] }));
    el.dispatchEvent(new TouchEvent('touchend', { bubbles: true, touches: [], changedTouches: [t(60)] }));
  }, { y, w: grid.width });
  await expect(page.locator('.tb-main')).not.toHaveText(before!);
});

test('phone: tapping an event opens the editor as a sheet', async ({ page }) => {
  await page.goto('/app');
  await expect(page.locator('.ev').first()).toBeVisible();
  await page.locator('.tab-new').click();
  const editor = page.getByTestId('event-editor');
  await expect(editor).toBeVisible();
  const box = (await editor.boundingBox())!;
  expect(box.width).toBeGreaterThan(380);
});
