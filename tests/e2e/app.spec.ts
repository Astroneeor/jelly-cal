import { expect, test, type Page } from '@playwright/test';

const signedIn = async (page: Page) => {
  await page.addInitScript(() => { localStorage.setItem('jt.mockSession', '1'); localStorage.setItem('jt.theme', 'light'); });
};

/** Drag with real pointer events, in small steps so the app sees a gesture. */
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  const steps = 12;
  for (let i = 1; i <= steps; i++) await page.mouse.move(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
  await page.mouse.up();
}

const hourH = (page: Page) => page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--hour-h')) || 56);

/** Waits until the demo data has loaded (keys pressed earlier would be overwritten by the server's prefs). */
async function ready(page: Page) {
  await expect(page.locator('.ev, .chip-ev, .ag-item').first()).toBeVisible();
}

async function scrollGridTo(page: Page, hour: number) {
  await page.evaluate((h) => { const el = document.querySelector('.tg-scroll')!; el.scrollTop = h * (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--hour-h')) || 56); }, hour);
}

test.describe('public pages', () => {
  test('homepage explains the app and links to sign-in, privacy and terms', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('squishy');
    await expect(page.getByRole('heading', { name: 'What Jellytime does with your Google data' })).toBeVisible();
    await page.getByRole('link', { name: 'Privacy' }).first().click();
    await expect(page).toHaveURL(/\/privacy$/);
    await expect(page.locator('.prose h1')).toBeVisible();
    await page.goto('/terms');
    await expect(page.locator('.prose h1')).toBeVisible();
  });

  test('sign-in: Google stays disabled until the human check passes, then lands in the app', async ({ page }) => {
    await page.goto('/signin');
    const google = page.getByTestId('google-signin');
    await expect(google).toBeDisabled();
    await page.getByTestId('turnstile-mock').click();
    await expect(google).toBeEnabled();
    await google.click();
    await expect(page).toHaveURL(/\/app$/);
    await expect(page.locator('.tgrid')).toBeVisible();
  });

  test('signed-out visitors are sent from the app to sign-in', async ({ page }) => {
    await page.goto('/app');
    await expect(page).toHaveURL(/\/signin$/);
  });
});

test.describe('calendar', () => {
  test.beforeEach(async ({ page }) => { await signedIn(page); });

  test('first run: not connected goes to the connect step, connecting returns to the picker', async ({ page }) => {
    await page.goto('/app?mock=notconnected');
    await expect(page).toHaveURL(/\/connect/);
    await expect(page.getByRole('heading', { name: 'Connect Google Calendar & Tasks' })).toBeVisible();
    await expect(page.getByText('see and edit events on your calendars, see your calendar list, and read your Google Tasks')).toBeVisible();
    await page.getByTestId('connect-google').click();
    await expect(page.getByRole('heading', { name: 'Pick what to show' })).toBeVisible();
    await page.getByTestId('open-calendar').click();
    await expect(page.locator('.tgrid')).toBeVisible();
  });

  test('create an event by dragging on the grid', async ({ page }) => {
    await page.goto('/app');
    await ready(page);
    await page.keyboard.press('d');
    await expect(page.locator('.tgrid.n1')).toBeVisible();
    await scrollGridTo(page, 5);
    const col = page.locator('.tg-col').first();
    const box = (await col.boundingBox())!;
    const h = await hourH(page);
    // 06:00 to 07:00 (the grid is scrolled to 05:00), early enough to be free on any day
    const y0 = (await page.locator('.tg-scroll').boundingBox())!.y + h + 4;
    await drag(page, { x: box.x + box.width * 0.6, y: y0 }, { x: box.x + box.width * 0.6, y: y0 + h - 8 });
    const editor = page.getByTestId('event-editor');
    await expect(editor).toBeVisible();
    await editor.getByLabel('Title').fill('Pottery glaze test');
    await editor.getByTestId('editor-save').click();
    await expect(editor).toBeHidden();
    await expect(page.locator('.ev', { hasText: 'Pottery glaze test' })).toBeVisible();
  });

  test('move an event by dragging it down an hour, then undo', async ({ page }) => {
    await page.goto('/app');
    await ready(page);
    await page.keyboard.press('d');
    // a one-off event: create it first so the test does not depend on the weekday
    await page.keyboard.press('c');
    const editor = page.getByTestId('event-editor');
    await editor.getByLabel('Title').fill('Movable');
    await editor.getByLabel('Start time').fill('06:00');
    await editor.getByLabel('End time').fill('07:00');
    await editor.getByTestId('editor-save').click();
    await scrollGridTo(page, 5);
    const ev = page.locator('.ev', { hasText: 'Movable' });
    await expect(ev).not.toHaveClass(/pending/); // saved, with a real id and etag
    await expect(ev).toHaveAttribute('aria-label', /06:00–07:00/);
    const b = (await ev.boundingBox())!;
    const h = await hourH(page);
    await drag(page, { x: b.x + b.width / 2, y: b.y + 10 }, { x: b.x + b.width / 2, y: b.y + 10 + h });
    await expect(ev).toHaveAttribute('aria-label', /07:00–08:00/);
    await expect(page.getByText('Moved “Movable”')).toBeVisible();
    await page.keyboard.press('Control+z');
    await expect(ev).toHaveAttribute('aria-label', /06:00–07:00/);
  });

  test('resize an event from its bottom edge', async ({ page }) => {
    await page.goto('/app');
    await ready(page);
    await page.keyboard.press('d');
    await page.keyboard.press('c');
    const editor = page.getByTestId('event-editor');
    await editor.getByLabel('Title').fill('Stretchy');
    await editor.getByLabel('Start time').fill('06:00');
    await editor.getByLabel('End time').fill('07:00');
    await editor.getByTestId('editor-save').click();
    await scrollGridTo(page, 5);
    const ev = page.locator('.ev', { hasText: 'Stretchy' });
    await expect(ev).not.toHaveClass(/pending/); // saved, with a real id and etag
    await ev.hover();
    const handle = ev.locator('.rz.bottom');
    const b = (await handle.boundingBox())!;
    const h = await hourH(page);
    await drag(page, { x: b.x + b.width / 2, y: b.y + b.height / 2 }, { x: b.x + b.width / 2, y: b.y + b.height / 2 + h / 2 });
    await expect(ev).toHaveAttribute('aria-label', /06:00–07:30/);
  });

  test('a stale edit shows the conflict dialog with the version in Google', async ({ page }) => {
    await page.goto('/app?mock=conflict');
    await ready(page);
    await page.keyboard.press('d');
    // conflict applies to the next PATCH; create an event, then move it
    await page.keyboard.press('c');
    const editor = page.getByTestId('event-editor');
    await editor.getByLabel('Title').fill('Contested');
    await editor.getByLabel('Start time').fill('06:00');
    await editor.getByLabel('End time').fill('07:00');
    await editor.getByTestId('editor-save').click();
    await scrollGridTo(page, 5);
    const ev = page.locator('.ev', { hasText: 'Contested' }).first();
    await expect(ev).not.toHaveClass(/pending/); // saved, with a real id and etag
    const b = (await ev.boundingBox())!;
    const h = await hourH(page);
    await drag(page, { x: b.x + b.width / 2, y: b.y + 10 }, { x: b.x + b.width / 2, y: b.y + 10 + h });
    const dlg = page.getByTestId('conflict-dialog');
    await expect(dlg).toBeVisible();
    await expect(dlg.getByText('In Google now')).toBeVisible();
    await expect(dlg.getByText('Contested (moved in Google)')).toBeVisible();
    await dlg.getByTestId('conflict-mine').click();
    await expect(dlg).toBeHidden();
    await expect(page.locator('.ev', { hasText: 'Contested (moved in Google)' })).toHaveAttribute('aria-label', /07:00–08:00/);
  });

  test('moving a repeating event asks which events to change', async ({ page }) => {
    await page.goto('/app');
    await ready(page);
    await page.keyboard.press('a'); // agenda lists stand-ups without scrolling the grid
    await page.locator('.ag-item', { hasText: 'Stand-up' }).first().click();
    const editor = page.getByTestId('event-editor');
    await expect(editor.getByText(/Repeats/)).toBeVisible();
    await editor.getByLabel('Title').fill('Stand-up (short)');
    await editor.getByTestId('editor-save').click();
    const scope = page.getByTestId('scope-dialog');
    await expect(scope).toBeVisible();
    await scope.getByText('This event', { exact: true }).click();
    await scope.getByTestId('scope-ok').click();
    await expect(page.locator('.ag-item', { hasText: 'Stand-up (short)' })).toHaveCount(1);
  });

  test('quick capture adds a jelly block and pinning it creates a calendar event', async ({ page }) => {
    await page.goto('/app');
    await ready(page);
    await page.keyboard.press('d');
    const tray = page.getByTestId('tray');
    await tray.getByPlaceholder('Write report 90m').fill('Sketch mascot 45m');
    await tray.getByRole('button', { name: 'Add jelly block' }).click();
    const item = tray.locator('.tray-item', { hasText: 'Sketch mascot' });
    await expect(item).toContainText('45m');
    await item.click();
    const ed = page.getByTestId('jelly-editor');
    await expect(ed).toBeVisible();
    await ed.getByTestId('jelly-commit').click();
    await expect(ed).toBeHidden();
    await expect(page.getByText(/Pinned “Sketch mascot”/)).toBeVisible();
    await expect(page.locator('.ev', { hasText: 'Sketch mascot' })).toHaveCount(1);
    await expect(tray.locator('.tray-item', { hasText: 'Sketch mascot' })).toHaveCount(0);
  });

  test('drag a waiting Google task from the tray onto the grid', async ({ page }) => {
    await page.goto('/app');
    await ready(page);
    await page.keyboard.press('d');
    const tray = page.getByTestId('tray');
    const item = tray.locator('.tray-item', { hasText: 'Water the plants' });
    await expect(item).toBeVisible();
    await scrollGridTo(page, 8);
    const col = (await page.locator('.tg-col').first().boundingBox())!;
    await page.waitForLoadState('networkidle');
    let ib = await item.boundingBox();
    await expect.poll(async () => (ib = await item.boundingBox()) !== null).toBe(true);
    ib = ib!;
    const target = { x: col.x + col.width / 2, y: (await page.locator('.tg-scroll').boundingBox())!.y + 30 };
    await drag(page, { x: ib.x + 40, y: ib.y + ib.height / 2 }, target);
    await expect(page.locator('.jb.in-grid', { hasText: 'Water the plants' })).toBeVisible();
    await expect(tray.locator('.tray-item', { hasText: 'Water the plants' })).not.toContainText('Waiting');
  });

  test('calendar picker: selecting a hidden calendar shows its events', async ({ page }) => {
    await page.goto('/app');
    await ready(page);
    await page.keyboard.press('a');
    await expect(page.locator('.ag-item', { hasText: 'Climbing with the crew' })).toHaveCount(0);
    const gym = page.locator('.pick', { hasText: 'Gym crew' });
    await expect(gym.getByText('hidden')).toBeVisible();
    await gym.getByRole('checkbox').check();
    await expect(page.locator('.ag-item', { hasText: 'Climbing with the crew' }).first()).toBeVisible();
    await gym.getByRole('checkbox').uncheck();
    await expect(page.locator('.ag-item', { hasText: 'Climbing with the crew' })).toHaveCount(0);
  });

  test('theme toggle switches light, dark and system and is saved', async ({ page }) => {
    await page.goto('/app');
    await ready(page);
    const html = page.locator('html');
    await expect(html).toHaveAttribute('data-theme', 'light');
    await page.getByTestId('theme-toggle').click(); // light -> dark
    await expect(html).toHaveAttribute('data-theme', 'dark');
    await page.goto('/settings');
    await page.getByRole('radio', { name: 'Light' }).click();
    await expect(html).toHaveAttribute('data-theme', 'light');
    expect(await page.evaluate(() => localStorage.getItem('jt.theme'))).toBe('light');
  });

  test('view shortcuts and navigation', async ({ page }) => {
    await page.goto('/app');
    await ready(page);
    await page.keyboard.press('m');
    await expect(page.locator('.month')).toBeVisible();
    await page.keyboard.press('a');
    await expect(page.locator('.agenda')).toBeVisible();
    await page.keyboard.press('x');
    await expect(page.locator('.tgrid.n3')).toBeVisible();
    await page.keyboard.press('w');
    await expect(page.locator('.tgrid.n7')).toBeVisible();
    const t1 = await page.locator('.tb-main').textContent();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('.tb-main')).not.toHaveText(t1!);
    await page.keyboard.press('t');
    await expect(page.locator('.tb-main')).toHaveText(t1!);
    await page.keyboard.press('?');
    await expect(page.getByTestId('help-dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('help-dialog')).toBeHidden();
  });

  test('offline: shows the cached copy read-only with a banner', async ({ page }) => {
    await page.goto('/app');
    await ready(page);
    await expect(page.locator('.ev').first()).toBeVisible();
    await page.waitForTimeout(1500); // the snapshot is written shortly after data arrives
    await page.goto('/app?mock=offline');
    await expect(page.getByTestId('offline-banner')).toBeVisible();
    await expect(page.locator('.ev').first()).toBeVisible();
    await expect(page.getByTestId('new-event')).toBeDisabled();
  });

  test('needs-reconnect shows the reconnect banner and blocks writes with a message', async ({ page }) => {
    await page.goto('/app?mock=reconnect');
    await ready(page);
    await expect(page.getByTestId('reconnect-banner')).toBeVisible();
    await page.getByTestId('tray').getByPlaceholder('Write report 90m').fill('Nap 20m');
    await page.getByTestId('tray').getByRole('button', { name: 'Add jelly block' }).click();
    // own jelly does not need Google; an event write does
    await page.keyboard.press('c');
    const editor = page.getByTestId('event-editor');
    await editor.getByLabel('Title').fill('Will fail');
    await editor.getByTestId('editor-save').click();
    await expect(page.getByText('Google needs you to reconnect before changes can be saved.')).toBeVisible();
  });

  test('delete account asks for confirmation and signs out', async ({ page }) => {
    await page.goto('/settings');
    await page.getByTestId('delete-account').click();
    const dlg = page.getByTestId('confirm-dialog');
    await expect(dlg.getByTestId('confirm-ok')).toBeDisabled();
    await dlg.getByRole('textbox').fill('delete');
    await dlg.getByTestId('confirm-ok').click();
    await expect(page).toHaveURL(/\/\?home$|\/signin$|\/$/);
    expect(await page.evaluate(() => localStorage.getItem('jt.mockSession'))).toBeNull();
  });

  test('reduced motion: no wobble, drift or breathing', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/app');
    await ready(page);
    await expect(page.locator('.jb.in-grid').first()).toBeVisible();
    // nothing drifts behind the calendar at all any more
    await expect(page.locator('.backdrop, .blob')).toHaveCount(0);
    const anim = await page.evaluate(() => ({
      jelly: getComputedStyle(document.querySelector('.jb.in-grid')!).animationName,
      view: getComputedStyle(document.querySelector('.view-wrap')!).animationName,
    }));
    expect(anim.jelly).toBe('none');
    expect(anim.view).toBe('fade-in');
    // the faint blobs on the homepage hold still too
    await page.goto('/?home');
    expect(await page.evaluate(() => getComputedStyle(document.querySelector('.blob')!).animationName)).toBe('none');
  });

  test('events never drop below 11 px text and a hover shows the full title', async ({ page }) => {
    await page.goto('/app');
    await ready(page);
    const smallest = await page.evaluate(() => Math.min(...[...document.querySelectorAll('.ev *, .jb *, .chip-ev *, .tg-gutter .hr')].filter((el) => el.textContent?.trim()).map((el) => parseFloat(getComputedStyle(el).fontSize))));
    expect(smallest).toBeGreaterThanOrEqual(11);
    const ev = page.locator('.ev').first();
    await ev.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await ev.hover();
    const tip = page.getByTestId('event-tip');
    await expect(tip).toBeVisible();
    const title = (await ev.getAttribute('aria-label'))!.split(',')[0]!;
    await expect(tip).toContainText(title);
  });

  test('sync error: Google refused the calendars, a banner explains it and Retry asks again', async ({ page }) => {
    await page.goto('/app?mock=syncerror');
    await ready(page);
    const banner = page.getByTestId('sync-error-banner');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('Google refused access to your calendars.');
    await expect(banner).toContainText('Google Calendar API is enabled');
    await expect(page.locator('.pick', { hasText: 'Work' }).getByTestId('cal-sync-warning')).toBeVisible();
    const before = await page.evaluate(() => window.__jellyMock!.calls.filter((c) => c.method === 'listCalendars').length);
    await banner.getByTestId('sync-retry').click();
    await expect.poll(() => page.evaluate(() => window.__jellyMock!.calls.filter((c) => c.method === 'listCalendars').length)).toBeGreaterThan(before);
    await expect(banner).toBeVisible(); // still refused in this scenario
  });

  test('sync error on some calendars names them', async ({ page }) => {
    await page.goto('/app?mock=syncpartial');
    await ready(page);
    await expect(page.getByTestId('sync-error-banner')).toContainText("Couldn't sync Hiring and Finance.");
    await expect(page.getByTestId('cal-sync-warning')).toHaveCount(2);
  });
});
