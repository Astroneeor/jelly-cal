import { expect, type Page } from '@playwright/test';

/** 08:20 in Toronto on Thursday 12 Nov 2026: 80 minutes into a 07:00–23:00 day. */
export const NOW = new Date('2026-11-12T13:20:00Z');
export const PPM = 1.25;

export const status = (page: Page) => page.locator('.bar');
export const block = (page: Page, title: string) => page.locator('.ribbon .block').filter({ has: page.locator('.block-title', { hasText: new RegExp(`^${title}$`) }) });
export const anchor = (page: Page, title: string) => page.locator('.ribbon .block--anchor .block-hit').filter({ has: page.locator('.block-title', { hasText: new RegExp(`^${title}$`) }) });
export const narrow = (page: Page) => page.viewportSize()!.width < 1100;

export async function openDay(page: Page, date = '2026-11-12') {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.clock.setFixedTime(NOW);
  await page.goto(`/#${date}`);
  return errors;
}

export async function startDay(page: Page, template: 'Blank day' | 'Study day with gym' | 'Work day') {
  await page.getByTestId('start-day').getByText(template, { exact: true }).click();
  await page.getByRole('button', { name: 'Start this day' }).click();
  await expect(page.getByTestId('ribbon')).toBeVisible();
}

/** On a phone the ledger is a bottom drawer; open it before touching anything inside. */
export async function openLedger(page: Page) {
  if (!narrow(page)) return;
  const toggle = page.locator('.ledger-toggle');
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
}
export async function closeLedger(page: Page) {
  if (!narrow(page)) return;
  const toggle = page.locator('.ledger-toggle');
  if ((await toggle.getAttribute('aria-expanded')) === 'true') await toggle.click();
}

export async function addAnchor(page: Page, name: string, from: string, to: string) {
  await closeLedger(page);
  await page.getByRole('button', { name: 'Add fixed point' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Name').fill(name);
  await d.getByLabel('Starts').fill(from);
  await d.getByLabel('Ends').fill(to);
  await d.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(d).toBeHidden();
}

export interface TaskSpec { name: string; target: number; min: number; max: number; priority?: string; gap?: string; split?: number }
export async function addTask(page: Page, t: TaskSpec) {
  await closeLedger(page);
  await page.getByRole('button', { name: 'Add flexible work' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Name').fill(t.name);
  await d.getByLabel('Target, min').fill(String(t.target));
  await d.getByLabel('Shortest').fill(String(t.min));
  await d.getByLabel('Longest').fill(String(t.max));
  if (t.priority) await d.getByLabel('Priority').selectOption(t.priority);
  if (t.gap) {
    await d.getByText('Only in the gaps I choose').click();
    await d.getByLabel(new RegExp(`^${t.gap}`)).check();
  }
  if (t.split) {
    await d.getByLabel('Can be split around fixed points').check();
    await d.getByLabel('Smallest piece, min').fill(String(t.split));
  }
  await d.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(d).toBeHidden();
}

/** Settled geometry: no two ribbon blocks overlap vertically (collision previews are exempt by the caller). */
export async function expectNoOverlap(page: Page) {
  await expect(async () => {
    const boxes = await page.locator('.ribbon .block').evaluateAll((els) =>
      els.map((e) => { const r = e.getBoundingClientRect(); return { id: (e as HTMLElement).dataset.testid ?? '?', top: r.top, bottom: r.bottom }; }).sort((a, b) => a.top - b.top));
    expect(boxes.length).toBeGreaterThan(0);
    for (let i = 1; i < boxes.length; i++) expect(boxes[i]!.top, `${boxes[i]!.id} overlaps ${boxes[i - 1]!.id}`).toBeGreaterThanOrEqual(boxes[i - 1]!.bottom - 0.5);
  }).toPass({ timeout: 4000 });
}

export async function downloadText(page: Page, buttonName: string): Promise<string> {
  await openLedger(page);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: buttonName }).click()]);
  const stream = await dl.createReadStream();
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}
