/**
 * Stage 05 polish: each test pins a render defect seen in docs/polish/before/*.png so it cannot return.
 * Runs on the desktop (1440x900) and phone (390x844) projects.
 */
import { expect, test, type Page } from '@playwright/test';
import { anchor, closeLedger, narrow, openDay, openLedger, startDay } from './helpers';

type Box = { top: number; bottom: number; left: number; right: number };
const boxOf = (page: Page, sel: string) => page.locator(sel).evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; }));
const intersects = (a: Box, b: Box) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;

test('the now tag does not cover any block, and hour labels draw above blocks', async ({ page }) => {
  const errors = await openDay(page);
  await startDay(page, 'Study day with gym');
  const [tag] = await boxOf(page, '.ribbon .now span');
  const blocks = await boxOf(page, '.ribbon .block .block-hit');
  expect(tag).toBeTruthy();
  for (const b of blocks) expect(intersects(tag!, b), `now tag overlaps a block at ${b.top}`).toBe(false);

  // Select and preview Gym: its ring and spine used to cut the "17:00" label in half.
  const gym = anchor(page, 'Gym');
  await gym.focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowUp');
  await closeLedger(page);
  await gym.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const label = page.locator('.ribbon .hour span', { hasText: /^17:00$/ });
  const hit = await label.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const at = document.elementFromPoint(r.right - 2, r.top + r.height / 2);
    return at === el || el.contains(at);
  });
  expect(hit, 'the 17:00 label is on top at its right edge').toBe(true);
  expect(errors).toEqual([]);
});

test('a break label fits inside its band and touches neither neighbour', async ({ page }) => {
  await openDay(page);
  await startDay(page, 'Study day with gym');
  const gym = anchor(page, 'Gym');
  await gym.focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowUp'); // gives the 13:57–14:07 break from the QA 04 screenshot
  const breaks = page.getByTestId('block-break');
  expect(await breaks.count()).toBeGreaterThan(0);
  // Measured once the spring has settled (geometry in flight is not what this test is about).
  await expect(async () => {
    const blocks = await boxOf(page, '.ribbon .block--flex .block-hit, .ribbon .block--anchor .block-hit');
    for (const b of await breaks.all()) {
      const label = b.locator('.block-time');
      if (!(await label.isVisible())) continue;
      const lb = (await label.boundingBox())!;
      const band = (await b.boundingBox())!;
      expect(lb.y).toBeGreaterThanOrEqual(band.y - 1);
      expect(lb.y + lb.height).toBeLessThanOrEqual(band.y + band.height + 1);
      const l: Box = { top: lb.y, bottom: lb.y + lb.height, left: lb.x, right: lb.x + lb.width };
      for (const x of blocks) expect(intersects(l, x), `break label ${JSON.stringify(l)} overlaps a block ${JSON.stringify(x)}`).toBe(false);
    }
  }).toPass({ timeout: 4000 });
});

test('selecting a block on a phone keeps it in view above the open drawer', async ({ page }) => {
  test.skip(!narrow(page), 'drawer composition only');
  await openDay(page);
  await startDay(page, 'Study day with gym');
  for (const title of ['Review lecture notes', 'Reading', 'Flashcards']) {
    await closeLedger(page);
    const b = page.locator('.ribbon .block--flex .block-hit').filter({ has: page.locator('.block-title', { hasText: new RegExp(`^${title}$`) }) }).first();
    await b.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await b.click();
    await expect(page.locator('.ledger-toggle')).toHaveAttribute('aria-expanded', 'true');
    await expect(async () => {
      const r = (await b.boundingBox())!;
      const drawerTop = (await page.locator('.ledger').boundingBox())!.y;
      expect(r.y, `${title} top is on screen`).toBeGreaterThanOrEqual(0);
      expect(r.y + 24, `${title} title is above the drawer`).toBeLessThanOrEqual(drawerTop);
    }).toPass({ timeout: 3000 });
  }
});

test('a collision states both fixed points with their times, wherever there is room for them', async ({ page }) => {
  await openDay(page);
  await startDay(page, 'Study day with gym');
  const gym = anchor(page, 'Gym');
  await gym.focus();
  for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowDown'); // 17:00 → 18:40, onto Dinner
  await expect(page.getByTestId('collision')).toHaveCount(1);
  // On a phone the half-width blocks hide their times (they would clip beside the grip), so the bar must carry them.
  await expect(page.locator('.bar')).toContainText('Gym 18:40–19:40 overlaps Dinner 19:00–19:45 by 40 min.');
  if (!narrow(page)) {
    for (const name of ['Gym', 'Dinner']) {
      const t = (await anchor(page, name).locator('.block-time').boundingBox())!;
      expect(t.width, `${name} time is drawn at full width`).toBeGreaterThan(40);
    }
  }
  await page.keyboard.press('Escape');
});

test('the preview explains the before-lane in words', async ({ page }) => {
  await openDay(page);
  await startDay(page, 'Study day with gym');
  const gym = anchor(page, 'Gym');
  await gym.focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowUp');
  await openLedger(page);
  await expect(page.getByTestId('before-lane-note')).toContainText('dashed lane');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('before-lane-note')).toHaveCount(0);
});

test('an empty time is asked for, not reported as outside the day', async ({ page }) => {
  await openDay(page);
  await startDay(page, 'Blank day');
  await page.getByRole('button', { name: 'Add fixed point' }).first().click();
  const d = page.getByRole('dialog');
  await d.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(d.locator('.problems')).toContainText('Choose a start time.');
  await expect(d.locator('.problems')).toContainText('Choose an end time.');
  await expect(d.locator('.problems')).not.toContainText('outside this day');
  await d.getByLabel('Starts').fill('06:00'); // before a 07:00 start: that one really is outside
  await d.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(d.locator('.problems')).toContainText('The start is outside this day');
});

test('with storage blocked the warning comes before the start choices', async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true }); });
  await openDay(page);
  const warn = page.getByText('This browser is not saving.');
  await expect(warn).toBeVisible();
  const w = (await warn.boundingBox())!;
  const s = (await page.getByTestId('start-day').boundingBox())!;
  expect(w.y).toBeLessThan(s.y);
});

test('reduced motion: blocks take their new place with no transition', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openDay(page);
  await startDay(page, 'Study day with gym');
  const durations = await page.locator('.ribbon .block').evaluateAll((els) => els.map((e) => getComputedStyle(e).transitionDuration));
  expect(durations.length).toBeGreaterThan(0);
  for (const d of durations) expect(d.split(',').every((x) => parseFloat(x) === 0), `transition ${d}`).toBe(true);
});
