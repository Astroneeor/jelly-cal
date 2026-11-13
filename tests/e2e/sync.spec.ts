import { expect, test, type Page } from '@playwright/test';
import { anchor, openDay, startDay, status } from './helpers';

/**
 * ACCEPTANCE.md: "Guest offline mode must survive API outage."
 * Runs against a second production build of the same source whose public sync keys point at
 * https://jelly-sync.invalid (port 4184, see playwright.config.ts). Every request to that host is
 * aborted here, so the outage is total and deterministic, and nothing leaves the machine.
 * This proves the planner's local-first behaviour with sync configured; it does not prove sync
 * against a real Supabase project (none exists on this host).
 */
const SYNC_HOST = 'jelly-sync.invalid';

async function cutTheApi(page: Page) {
  const attempts: string[] = [];
  const foreign: string[] = [];
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === SYNC_HOST) { attempts.push(url.pathname); return route.abort('internetdisconnected'); }
    if (url.hostname !== '127.0.0.1') { foreign.push(url.href); return route.abort('blockedbyclient'); }
    return route.continue();
  });
  return { attempts, foreign };
}

test('sync configured but the API is down: the planner works, saves locally, survives reload, and says sync is unreachable', async ({ page }) => {
  const net = await cutTheApi(page);
  const errors = await openDay(page);
  await startDay(page, 'Study day with gym');

  // Sync is offered but optional; nothing about the planner waits on it.
  const syncStatus = page.getByTestId('sync-status');
  await expect(syncStatus).not.toContainText('Sync is off in this build');
  await expect(syncStatus).toHaveAttribute('data-state', /signed-out|offline/);

  // Try to sign in while the API is down: refused plainly, nothing else affected.
  const ledger = page.locator('.ledger');
  await ledger.getByLabel('Email').fill('guest@example.test');
  await ledger.getByLabel('Password').fill('not-a-real-password');
  await ledger.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(syncStatus).toHaveAttribute('data-state', 'offline');
  await expect(syncStatus).toContainText('Sync is unreachable');
  expect(net.attempts.length).toBeGreaterThan(0); // the build really tried the configured host

  // Core journey still works during the outage: move Gym, preview, keep.
  await anchor(page, 'Gym').focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowUp');
  await expect(status(page)).toContainText('Gym 17:00 → 16:30');
  await status(page).getByRole('button', { name: 'Keep change' }).click();
  await expect(status(page)).toContainText('Gym 17:00 → 16:30. 3 blocks adjusted.');
  await expect(anchor(page, 'Gym')).toContainText('16:30–17:30');
  await expect(page.getByTestId('save-status')).toContainText('Saved in this browser · change 2');

  // Reload with the API still down: the day comes back from IndexedDB.
  await page.reload();
  await expect(anchor(page, 'Gym')).toContainText('16:30–17:30');
  await expect(page.getByTestId('save-status')).toContainText('change 2');
  // A pending preview is never persisted; only kept changes are.
  await expect(page.locator('.bar[data-phase="preview"]')).toHaveCount(0);

  expect(net.foreign, 'no request to any other host').toEqual([]);
  expect(errors, 'no uncaught page errors during the outage').toEqual([]);
});

test('sync build: the shipped JavaScript names the configured host and contains no service-role secret', async ({ page }) => {
  await cutTheApi(page);
  const scripts: string[] = [];
  page.on('response', async (r) => { if (r.url().endsWith('.js')) scripts.push(await r.text()); });
  await openDay(page);
  await startDay(page, 'Blank day');
  await expect(page.getByTestId('sync-status')).toBeVisible();
  const all = scripts.join('\n');
  expect(all).toContain(SYNC_HOST);
  expect(all).not.toMatch(/service_role/i);
});
