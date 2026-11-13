import { expect, test } from '@playwright/test';

test('scaffold shell renders from the production build', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Jelly Timeline' })).toBeVisible();
  await expect(page.getByTestId('baseline-status')).toContainText('01-discover');
  expect(errors).toEqual([]);
});
