import { expect, test, type Page } from '@playwright/test';

/** Behaviour of the stage-02 design specimen (fixture-driven; no solver or persistence behind it). */
const PPM = 1.25;
const gym = (page: Page) => page.getByRole('button', { name: /^Gym/ });
const status = (page: Page) => page.getByRole('status');
const boxOf = async (page: Page, id: string) => (await page.getByTestId(id).boundingBox())!;

async function overlapCheck(page: Page) {
  const boxes = await page.locator('.ribbon .block').evaluateAll((els) =>
    els.map((e) => { const r = e.getBoundingClientRect(); return { id: (e as HTMLElement).dataset.testid ?? 'free', top: r.top, bottom: r.bottom }; }).sort((a, b) => a.top - b.top));
  expect(boxes.length).toBe(13); // 4 anchors, 7 allocations, 1 break, 1 free interval
  for (let i = 1; i < boxes.length; i++) {
    expect(boxes[i]!.top, `${boxes[i]!.id} overlaps ${boxes[i - 1]!.id}`).toBeGreaterThanOrEqual(boxes[i - 1]!.bottom - 0.5);
  }
}

/**
 * Settled geometry must never overlap. While the spring runs, staggered neighbours can
 * cross by a pixel or two (recorded in DESIGN-DECISIONS.md), so this waits for rest.
 * It cannot pass on a layout that stays overlapped.
 */
async function expectNoOverlap(page: Page) {
  await expect(async () => overlapCheck(page)).toPass({ timeout: 3000 });
}

test.beforeEach(async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/specimen.html');
  await expect(page.getByRole('heading', { level: 1, name: 'Thursday' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('ribbon draws the fixture day to scale, in the day zone, without overlap', async ({ page }) => {
  await expect(gym(page)).toContainText('17:00–18:00');
  await expect(page.getByRole('button', { name: /^Lecture/ })).toContainText('09:00–10:30');
  await expect(page.locator('.now')).toHaveText('now 08:20');
  await expect(page.getByTestId('block-break')).toHaveText('break · 15 min');
  await expect(page.getByTestId('block-al-cards')).toContainText('at max');
  // The now marker is read just before the block that starts at now, not after the whole day.
  const order = await page.locator('.ribbon > li:not([aria-hidden])').evaluateAll((els) => els.map((e) => e.className.split(' ')[0] + ':' + (e.textContent ?? '').slice(0, 12)));
  expect(order.indexOf('now:now 08:20')).toBe(order.findIndex((o) => o.startsWith('block:Review lectu')) - 1);
  expect((await boxOf(page, 'block-al-essay')).height).toBeCloseTo(160 * PPM, 0);
  expect((await boxOf(page, 'block-a-gym')).height).toBeCloseTo(60 * PPM, 0);
  await expectNoOverlap(page);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test('keyboard: preview a move, read the delta, cancel, then keep and undo', async ({ page }) => {
  await gym(page).focus();
  await page.keyboard.press('ArrowUp');
  await expect(status(page)).toContainText('Preview');
  await expect(status(page)).toContainText('Nothing is saved yet');
  await expect(gym(page)).toContainText('16:30–17:30');
  await expect(page.getByTestId('block-al-essay')).toContainText('−20 min');
  await expect(page.getByTestId('block-al-reading')).toContainText('+30 min');
  await expect(page.getByTestId('block-al-pset-2')).toContainText('−10 min');
  await expect(page.getByTestId('ghost-a-gym')).toBeAttached();
  await expect.poll(async () => (await boxOf(page, 'block-al-essay')).height).toBeCloseTo(140 * PPM, 0);
  await expect.poll(async () => (await boxOf(page, 'block-al-reading')).height).toBeCloseTo(90 * PPM, 0);
  await expectNoOverlap(page);

  // Escape cancels from anywhere, not only while Gym has focus.
  await page.getByRole('button', { name: /^Dinner/ }).focus();
  await page.keyboard.press('Escape');
  await expect(gym(page)).toContainText('17:00–18:00');
  await gym(page).focus();
  await expect(page.locator('.page .chip--delta')).toHaveCount(0); // .page excludes the static state sheet, which has its own deficit chip
  await expect.poll(async () => (await boxOf(page, 'block-al-essay')).height).toBeCloseTo(160 * PPM, 0);

  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await expect(status(page)).toContainText('Gym moved to 16:30');
  await expect(page.getByTestId('ghost-a-gym')).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(gym(page)).toContainText('17:00–18:00');
  await expectNoOverlap(page);
});

test('pointer: dragging the grip past halfway previews, and the day does not jump', async ({ page }) => {
  const grip = page.locator('[data-testid="block-a-gym"] .grip');
  await grip.scrollIntoViewIfNeeded();
  const before = await boxOf(page, 'block-al-cards');
  const g = (await grip.boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2 - 10, { steps: 3 });
  await expect(status(page)).not.toContainText('Preview'); // 8 min: under the halfway threshold
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2 - 32, { steps: 4 });
  await expect(status(page)).toContainText('Preview');
  await page.mouse.up();
  await expect(gym(page)).toContainText('16:30–17:30');
  // Ending a drag is not a selection: Gym is not selected and the phone drawer stays shut over the ribbon.
  await expect(gym(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('ledger-why')).not.toContainText('Gym');
  if (page.viewportSize()!.width < 1100) await expect(page.locator('.ledger-toggle')).toHaveAttribute('aria-expanded', 'false');
  // An untouched block must not shift when the preview bar appears (no layout jump under the pointer).
  // The bar lives in the ledger column / drawer, outside the ribbon's flow.
  const after = await boxOf(page, 'block-al-cards');
  expect(Math.abs(after.y - before.y)).toBeLessThan(1);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(gym(page)).toContainText('17:00–18:00');
});

test('selecting a block explains its placement; capture never reflows the day', async ({ page }) => {
  await page.getByRole('button', { name: /^Essay draft/ }).click();
  await expect(page.getByTestId('ledger-why')).toContainText('You assigned this to Lunch → Gym');
  await expect(page.getByTestId('ledger-bounds')).toHaveText('2 h 40 today · can be 1 h to 3 h · target 2 h');
  const essay = await boxOf(page, 'block-al-essay');
  const field = page.getByLabel('Quick capture');
  await field.fill('Email supervisor');
  await field.press('Enter');
  await expect(page.getByTestId('ledger-unscheduled')).toContainText('Email supervisor');
  await expect(page.getByTestId('ledger-unscheduled').locator('.count')).toHaveText('2');
  expect((await boxOf(page, 'block-al-essay')).height).toBe(essay.height);
});

test('reduced motion: geometry changes instantly and the delta is still stated', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const dur = await page.getByTestId('block-al-essay').evaluate((el) => getComputedStyle(el).transitionDuration);
  expect(dur.split(',').every((d) => parseFloat(d) === 0)).toBe(true);
  await gym(page).focus();
  await page.keyboard.press('ArrowUp');
  expect((await boxOf(page, 'block-al-essay')).height).toBeCloseTo(140 * PPM, 0);
  await expect(page.getByTestId('block-al-essay')).toContainText('−20 min');
  await expect(page.getByTestId('ghost-al-essay')).toBeAttached();
});

test('controls meet the 44px target and show a visible focus ring', async ({ page }) => {
  await gym(page).focus();
  await page.keyboard.press('ArrowUp');
  for (const name of ['Keep change', 'Cancel']) {
    const b = (await page.getByRole('button', { name }).boundingBox())!;
    expect(b.height).toBeGreaterThanOrEqual(44);
  }
  const grip = (await page.locator('[data-testid="block-a-gym"] .grip').boundingBox())!;
  expect(grip.width).toBeGreaterThanOrEqual(44);
  expect(grip.height).toBeGreaterThanOrEqual(44);
  await page.keyboard.press('Tab');
  const outline = await page.evaluate(() => getComputedStyle(document.activeElement!).outlineWidth);
  expect(parseFloat(outline)).toBeGreaterThanOrEqual(3);
});

test('composition: ribbon is the first thing on screen; narrow layouts use a bottom drawer', async ({ page }) => {
  const width = page.viewportSize()!.width;
  const ribbonTop = (await page.locator('.ribbon').boundingBox())!.y;
  expect(ribbonTop).toBeLessThan(page.viewportSize()!.height * 0.35);
  const toggle = page.locator('.ledger-toggle');
  if (width < 1100) {
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toContainText('1 unscheduled · 2 h 30 free'); // breaks are not counted as free time
    await expect(page.getByTestId('ledger-unscheduled')).toBeHidden();
    await toggle.click();
    await expect(page.getByTestId('ledger-unscheduled')).toBeVisible();
    await expect(page.getByLabel('Quick capture')).toBeVisible();
  } else {
    await expect(toggle).toBeHidden();
    await expect(page.getByTestId('ledger-unscheduled')).toBeVisible();
  }
});

for (const [label, size] of [['768px tablet', { width: 768, height: 1024 }], ['200% zoom of a 1440x900 window', { width: 720, height: 450 }]] as const) {
  test(`${label}: no horizontal scroll, drawer composition, preview still operable`, async ({ page }) => {
    await page.setViewportSize(size);
    await expect(page.locator('.ledger-toggle')).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    expect((await page.locator('.ribbon').boundingBox())!.y).toBeLessThan(size.height * 0.6);
    await gym(page).focus();
    await page.keyboard.press('ArrowUp');
    const keep = page.getByRole('button', { name: 'Keep change' });
    await expect(keep).toBeInViewport();
    await keep.click();
    await expect(status(page)).toContainText('Gym moved to 16:30');
    await expectNoOverlap(page);
  });
}
