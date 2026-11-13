import { expect, test } from '@playwright/test';

// Replaces the stage-01 scaffold smoke test: index.html is now the planner, not the placeholder shell.
test('the planner loads from the production build with no page errors and offers to start a day', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('/#2026-11-12');
  await expect(page.getByRole('heading', { level: 1, name: 'Thursday' })).toBeVisible();
  await expect(page.getByTestId('start-day')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start this day' })).toBeVisible();
  expect(errors).toEqual([]);
  // No third-party requests: everything comes from this origin.
  const foreign = (await page.evaluate(() => performance.getEntriesByType('resource').map((r) => r.name))).filter((u) => !u.startsWith('http://127.0.0.1:4183/'));
  expect(foreign).toEqual([]);
});
