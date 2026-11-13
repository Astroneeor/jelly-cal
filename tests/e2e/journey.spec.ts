import { expect, test } from '@playwright/test';
import { addAnchor, addTask, anchor, block, closeLedger, downloadText, expectNoOverlap, narrow, openDay, openLedger, PPM, startDay, status } from './helpers';

/**
 * ACCEPTANCE.md E2E: create a study/gym day, move gym, inspect the delta, undo, reload, export/import.
 * Runs against the production build with real IndexedDB, on desktop and phone viewports.
 * Expected times are worked by hand from ADR-0001 (day 07:00–23:00, now 08:20, break floor 10 min).
 */
test('create a study/gym day by hand, move gym, inspect the delta, keep, undo, redo, reload, export and import elsewhere', async ({ page, browser }, info) => {
  const errors = await openDay(page);
  await startDay(page, 'Blank day');
  await expect(page.getByTestId('empty-day')).toContainText('No fixed points yet');
  await expect(page.locator('.now')).toHaveText('now 08:20');

  // Fixed points move nothing else, so they are saved at once, each with an Undo.
  await addAnchor(page, 'Lunch', '12:30', '13:15');
  await expect(status(page)).toContainText('Added Lunch. Nothing else moved.');
  await addAnchor(page, 'Gym', '17:00', '18:00');
  await expect(anchor(page, 'Gym')).toContainText('17:00–18:00');
  await expect(page.getByTestId('empty-day')).toHaveCount(0);

  // Essay is pinned to Lunch → Gym (3 h 45). Target 2 h plus all 1 h 45 of spare: it fills the gap.
  await addTask(page, { name: 'Essay draft', target: 120, min: 60, max: 240, gap: 'Lunch → Gym' });
  await expect(block(page, 'Essay draft')).toContainText('13:15–17:00');
  // Reading goes to the first gap that holds it and stretches to its 1 h 30 maximum.
  await addTask(page, { name: 'Reading', target: 60, min: 30, max: 90 });
  await expect(block(page, 'Reading')).toContainText('08:20–09:50');
  await expect(block(page, 'Reading')).toContainText('at max');

  // A priority-1 task takes the morning first. Reading has to move, so this one is a preview, not a save.
  await addTask(page, { name: 'Problem set', target: 150, min: 90, max: 210, priority: '1', split: 30 });
  await expect(status(page)).toContainText('Preview');
  await expect(status(page)).toContainText('Added “Problem set”. 1 block would adjust. Nothing is saved yet.');
  await expect(block(page, 'Reading')).toContainText('11:15–12:30');
  await expect(block(page, 'Reading')).toContainText('−15 min');
  await status(page).getByRole('button', { name: 'Keep change' }).click();
  await expect(status(page)).toContainText('1 block adjusted');
  // Share it out (ADR-0001 as amended in QA 04): Problem set is splittable and under its 3 h 30 maximum, so the
  // empty evening after Gym is shared with it: 2 h 45 in the morning plus 45 min at 18:00 reaches the maximum.
  await expect(block(page, 'Problem set').nth(0)).toContainText('08:20–11:05');
  await expect(block(page, 'Problem set').nth(1)).toContainText('18:00–18:45');
  await expect(page.getByTestId('block-break')).toHaveText('break · 10 min');
  await expectNoOverlap(page);

  // Move Gym 30 minutes earlier from the keyboard and read what would change before keeping it.
  await anchor(page, 'Gym').focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowUp');
  await expect(status(page)).toContainText('Gym 17:00 → 16:30. 2 blocks would adjust. Nothing is saved yet.');
  await expect(anchor(page, 'Gym')).toContainText('16:30–17:30');
  await expect(anchor(page, 'Gym')).toContainText('−30 min start');
  await expect(block(page, 'Essay draft')).toContainText('13:15–16:30');
  await expect(block(page, 'Essay draft')).toContainText('−30 min');
  await expect(page.locator('.ghost--anchor')).toHaveCount(1);
  await expect.poll(async () => (await block(page, 'Essay draft').boundingBox())!.height).toBeCloseTo(195 * PPM, 0);
  await openLedger(page);
  const changes = page.getByTestId('ledger-changes');
  await expect(changes).toContainText('You moved it from 17:00 to 16:30.');
  await expect(changes.locator('li').filter({ hasText: 'Essay draft' })).toContainText('Plus 1 h 15 of the 1 h 15 spare in Lunch → Gym');
  // Gym, Essay, and Problem set's evening piece (18:00 → 17:30, right after the moved Gym). Reading is untouched.
  await expect(changes.locator('li')).toHaveCount(3);
  await expect(changes.locator('li').filter({ hasText: 'Reading' })).toHaveCount(0);
  await closeLedger(page);

  // Nothing is saved while the preview is open: a reload shows the day as it was.
  await page.reload();
  await expect(anchor(page, 'Gym')).toContainText('17:00–18:00');
  await expect(page.locator('.now')).toHaveText('now 08:20');

  await anchor(page, 'Gym').focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await expect(status(page)).toContainText('Gym 17:00 → 16:30. 2 blocks adjusted.');
  await expect(page.locator('.ghost')).toHaveCount(0);
  await expectNoOverlap(page);

  // Undo, then redo.
  await status(page).getByRole('button', { name: 'Undo' }).click();
  await expect(anchor(page, 'Gym')).toContainText('17:00–18:00');
  await expect(block(page, 'Essay draft')).toContainText('13:15–17:00');
  await openLedger(page);
  await page.getByTestId('ledger-history').getByRole('button', { name: 'Redo' }).click();
  await expect(anchor(page, 'Gym')).toContainText('16:30–17:30');
  await expect(page.getByTestId('save-status')).toContainText('Saved in this browser');

  // Reload: the kept day comes back from IndexedDB, and Undo still works from the stored revisions.
  await page.reload();
  await expect(anchor(page, 'Gym')).toContainText('16:30–17:30');
  await expect(block(page, 'Essay draft')).toContainText('13:15–16:30');
  await expect(block(page, 'Problem set').nth(0)).toContainText('08:20–11:05');
  await openLedger(page);
  await page.getByTestId('ledger-history').getByRole('button', { name: 'Undo' }).click();
  await expect(anchor(page, 'Gym')).toContainText('17:00–18:00');
  await page.getByTestId('ledger-history').getByRole('button', { name: 'Redo' }).click();
  await expect(anchor(page, 'Gym')).toContainText('16:30–17:30');

  // Export, then import into a browser profile that has never seen this day.
  const exported = await downloadText(page, 'Export day');
  const file = JSON.parse(exported) as { format: string; doc: { anchors: { title: string; startMin: number }[]; tasks: unknown[]; allocations: unknown[]; revision: number } };
  expect(file.format).toBe('jelly-timeline/schedule');
  expect(file.doc.anchors.find((a) => a.title === 'Gym')!.startMin).toBe(570);

  const elsewhere = await browser.newContext({ viewport: page.viewportSize(), timezoneId: 'America/Toronto', locale: 'en-GB', baseURL: info.project.use.baseURL!, acceptDownloads: true });
  const other = await elsewhere.newPage();
  const otherErrors = await openDay(other);
  await expect(other.getByTestId('start-day')).toBeVisible();
  await other.getByTestId('import-json-empty').setInputFiles({ name: 'day.json', mimeType: 'application/json', buffer: Buffer.from(exported) });
  await expect(anchor(other, 'Gym')).toContainText('16:30–17:30');
  await expect(block(other, 'Essay draft')).toContainText('13:15–16:30');
  await expect(block(other, 'Reading')).toContainText('11:15–12:30');
  const again = JSON.parse(await downloadText(other, 'Export day')) as typeof file;
  expect({ ...again.doc, revision: 0 }).toEqual({ ...file.doc, revision: 0 });
  // And it is really stored there, not just on screen.
  await other.reload();
  await expect(anchor(other, 'Gym')).toContainText('16:30–17:30');
  await elsewhere.close();

  expect(errors).toEqual([]);
  expect(otherErrors).toEqual([]);
});

test('pointer: dragging a fixed point previews the day; dragging it onto another is a named collision that cannot be kept', async ({ page }) => {
  await openDay(page);
  await startDay(page, 'Study day with gym');
  await expectNoOverlap(page);
  const tasksOnDay = async () => {
    const placed = await page.locator('.ribbon .block--flex').evaluateAll((els) => [...new Set(els.map((e) => (e as HTMLElement).dataset.task))].length);
    return placed + (await page.getByTestId('ledger-unscheduled').locator('.waiting-item').count());
  };
  expect(await tasksOnDay()).toBe(5);

  const grip = page.locator('.ribbon .block--anchor').filter({ hasText: 'Gym' }).locator('.grip');
  const dragBy = async (minutes: number) => {
    await grip.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const g = (await grip.boundingBox())!;
    await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
    await page.mouse.down();
    await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2 + (minutes * PPM) / 2, { steps: 4 });
    await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2 + minutes * PPM, { steps: 4 });
    await page.mouse.up();
  };

  await dragBy(-30);
  await expect(status(page)).toContainText('Gym 17:00 → 16:30');
  await expect(status(page)).toContainText('Nothing is saved yet');
  await expect(anchor(page, 'Gym')).toContainText('16:30–17:30');
  await expect(block(page, 'Essay draft')).toContainText('−20 min');
  await expect(block(page, 'Reading')).toContainText('+30 min');
  // Ending a drag is not a selection, and on a phone it does not throw the drawer over the ribbon.
  await expect(anchor(page, 'Gym')).toHaveAttribute('aria-pressed', 'false');
  if (narrow(page)) await expect(page.locator('.ledger-toggle')).toHaveAttribute('aria-expanded', 'false');
  await expectNoOverlap(page);

  // On through Dinner (19:00–19:45): 16:30 + 2 h 10 = 18:40–19:40.
  await dragBy(130);
  await expect(status(page)).toContainText('Gym 17:00 → 18:40');
  await expect(status(page)).toContainText('Fixed points cannot overlap');
  await expect(status(page).getByRole('button', { name: 'Keep change' })).toBeDisabled();
  await expect(page.getByTestId('collision')).toContainText('Dinner overlaps Gym by 40 min. Nothing was moved or removed.');
  await expect(anchor(page, 'Gym')).toBeVisible();
  await expect(anchor(page, 'Dinner')).toBeVisible();
  await expect(anchor(page, 'Dinner')).toContainText('19:00–19:45');
  // The two colliding anchors are drawn side by side: neither covers the other.
  const [g, d] = [(await anchor(page, 'Gym').boundingBox())!, (await anchor(page, 'Dinner').boundingBox())!];
  expect(g.x + g.width).toBeLessThanOrEqual(d.x + 1);
  // No task disappeared: each is still on the ribbon or listed as unscheduled.
  await openLedger(page);
  expect(await tasksOnDay()).toBe(5);
  await closeLedger(page);
  // Enter on the anchor must not keep a collision either.
  await anchor(page, 'Gym').focus();
  await page.keyboard.press('Enter');
  await expect(status(page)).toContainText('Not kept: Dinner overlaps Gym by 40 min');

  await page.keyboard.press('Escape');
  await expect(anchor(page, 'Gym')).toContainText('17:00–18:00');
  await expect(page.getByTestId('collision')).toHaveCount(0);
  await expect(page.locator('.chip--delta')).toHaveCount(0);
  await expectNoOverlap(page);
  await page.reload();
  await expect(anchor(page, 'Gym')).toContainText('17:00–18:00');
});

test('why-this-moved, quick capture, explicit placement and the three modes', async ({ page }) => {
  await openDay(page);
  await startDay(page, 'Study day with gym');

  await block(page, 'Essay draft').locator('.block-hit').click();
  const why = page.getByTestId('ledger-why');
  await expect(why).toContainText('Why “Essay draft” sits here');
  await expect(why).toContainText('You assigned this to Lunch → Gym. Its 2 h target fits in Lunch → Gym.');
  await expect(why).toContainText('(weight 2 of 3)');
  await expect(page.getByTestId('ledger-bounds')).toContainText('can be 1 h to 3 h · target 2 h');

  // Capture never reflows the day: it waits in Unscheduled until it is given a place.
  const essayBefore = (await block(page, 'Essay draft').boundingBox())!.height;
  await openLedger(page);
  await page.getByLabel('Quick capture').fill('Email supervisor');
  await page.getByLabel('Quick capture').press('Enter');
  await expect(status(page)).toContainText('Captured “Email supervisor”. Nothing else moved.');
  const waiting = page.getByTestId('ledger-unscheduled');
  await expect(waiting.locator('.count')).toHaveText('1');
  await expect(waiting).toContainText('Email supervisor');
  await expect(waiting).toContainText('needs a gap');
  expect((await block(page, 'Essay draft').boundingBox())!.height).toBe(essayBefore);
  await expect(why).toContainText('Choose a gap for it');

  // Give it a place: this would take time from others, so it is previewed first.
  await why.getByRole('button', { name: 'Let it go anywhere' }).click();
  await expect(status(page)).toContainText('“Email supervisor” may go anywhere');
  await expect(page.getByTestId('ledger-changes')).toContainText('would be placed');
  await status(page).getByRole('button', { name: 'Keep change' }).click();
  await expect(waiting.locator('.count')).toHaveText('0');
  await expect(block(page, 'Email supervisor')).toBeVisible();
  await expectNoOverlap(page);

  // Target fit: blocks return to their targets and the spare time is labelled free.
  await page.getByText('Keep targets', { exact: true }).click();
  await expect(status(page)).toContainText('Spare time: keep targets');
  await status(page).getByRole('button', { name: 'Keep change' }).click();
  await closeLedger(page);
  await block(page, 'Essay draft').locator('.block-hit').click();
  await expect(page.getByTestId('ledger-bounds')).toContainText('2 h today');
  await expect(page.locator('[data-testid="block-free"]').filter({ hasText: 'Free' }).first()).toBeVisible();
  await expectNoOverlap(page);

  // Overflow: a task whose whole target cannot fit is listed, never shortened.
  await closeLedger(page);
  await addTask(page, { name: 'Lab report', target: 200, min: 60, max: 240, gap: 'Lunch → Gym' });
  await openLedger(page);
  await expect(block(page, 'Lab report')).toBeVisible(); // target mode shortens it toward its minimum
  await page.getByText('Overflow list', { exact: true }).click();
  await expect(page.getByTestId('ledger-changes')).toContainText('would not fit');
  await status(page).getByRole('button', { name: 'Keep change' }).click();
  await expect(waiting).toContainText('Lab report');
  await expect(waiting).toContainText('no room after higher-priority work');
  await expect(block(page, 'Lab report')).toHaveCount(0);
  await page.reload();
  await openLedger(page);
  await expect(page.getByTestId('ledger-unscheduled')).toContainText('Lab report');
  await expect(page.getByText('Overflow list', { exact: true }).locator('xpath=..').locator('input')).toBeChecked();
});

test('files: bad imports change nothing, a good import is one Undo away, calendar export and import report what they skipped', async ({ page }) => {
  await openDay(page);
  await startDay(page, 'Study day with gym');
  const exported = await downloadText(page, 'Export day');
  const input = page.getByTestId('import-json');
  const report = page.getByTestId('file-report');
  const give = (text: string) => input.setInputFiles({ name: 'day.json', mimeType: 'application/json', buffer: Buffer.from(text) });

  await give('{"format": "jelly-timeline/schedule", "doc": {');
  await expect(report).toContainText('not JSON');
  await give(exported.replaceAll('"schemaVersion": 1', '"schemaVersion": 7'));
  await expect(report).toContainText('newer version (format 7)');
  const broken = JSON.parse(exported) as { doc: { anchors: { startMin: number; endMin: number }[]; tasks: { minMin: number; targetMin: number }[] } };
  broken.doc.anchors[0]!.endMin = broken.doc.anchors[0]!.startMin;
  broken.doc.tasks[0]!.minMin = broken.doc.tasks[0]!.targetMin + 5;
  await give(JSON.stringify(broken));
  await expect(report).toContainText('has problems, so nothing was changed');
  await expect(report.locator('li')).toHaveCount(3);
  await expect(page.locator('.ribbon .block--anchor')).toHaveCount(4);
  await expect(page.getByTestId('save-status')).toContainText('change 1');

  const fewer = JSON.parse(exported) as { doc: { anchors: { title: string }[] } };
  fewer.doc.anchors = fewer.doc.anchors.filter((a) => a.title !== 'Dinner');
  await give(JSON.stringify(fewer));
  await expect(report).toContainText('3 fixed points, 5 tasks');
  await expect(page.locator('.ribbon .block--anchor')).toHaveCount(3);
  await status(page).getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('.ribbon .block--anchor')).toHaveCount(4);

  const ics = await downloadText(page, 'Export calendar (.ics)');
  expect(ics).toContain('BEGIN:VCALENDAR');
  expect(ics).toContain('SUMMARY:Gym');
  expect(ics).toContain('DTSTART:20261112T220000Z'); // 17:00 in Toronto, as an instant
  expect(ics.split('\r\n').filter((l) => l === 'BEGIN:VEVENT').length).toBeGreaterThanOrEqual(9);

  // One readable event inside the day, one all-day and one floating time: only the first is imported.
  const calendar = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN',
    'BEGIN:VEVENT', 'UID:dentist-1', 'SUMMARY:Dentist', 'DTSTART:20261112T200000Z', 'DTEND:20261112T203000Z', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:holiday-1', 'SUMMARY:Reading week', 'DTSTART;VALUE=DATE:20261112', 'DTEND;VALUE=DATE:20261113', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:float-1', 'SUMMARY:Call', 'DTSTART:20261112T100000', 'DTEND:20261112T103000', 'END:VEVENT',
    'END:VCALENDAR', ''].join('\r\n');
  await page.getByTestId('import-ics').setInputFiles({ name: 'cal.ics', mimeType: 'text/calendar', buffer: Buffer.from(calendar) });
  await expect(report).toContainText('1 event from the calendar file');
  // Stage 05: a partly successful import is information, not a failure (QA 04 copy finding).
  await expect(report).toHaveClass(/problems--info/);
  await expect(report.locator('li').filter({ hasText: 'Not imported' })).toHaveCount(2);
  await expect(status(page)).toContainText('Imported 1 calendar event');
  await expect(anchor(page, 'Dentist')).toContainText('15:00–15:30');
  // Dentist splits Lunch → Gym. Essay was pinned to that gap, which no longer exists: it is reported, not moved (ADR-0003).
  await expect(page.getByTestId('ledger-changes').locator('li').filter({ hasText: 'Essay draft' })).toContainText('would not fit');
  await status(page).getByRole('button', { name: 'Keep change' }).click();
  await expect(page.getByTestId('ledger-unscheduled')).toContainText('Essay draft');
  await expect(page.getByTestId('ledger-unscheduled')).toContainText('needs a gap');
  await expect(page.getByRole('button', { name: 'Google Calendar' })).toBeDisabled();
  await expect(page.getByText('Google Calendar needs OAuth')).toBeVisible();
});

test('storage blocked: the planner still works, says plainly that it is not saving, and offers export', async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true }); });
  await openDay(page);
  await expect(page.getByText('This browser is not saving.')).toBeVisible();
  await startDay(page, 'Study day with gym');
  await openLedger(page);
  await expect(page.getByTestId('storage-warning')).toContainText('This browser is not saving');
  await expect(page.getByTestId('save-status')).toHaveText('Not saved: storage is blocked.');
  await closeLedger(page);
  await anchor(page, 'Gym').focus();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await expect(anchor(page, 'Gym')).toContainText('16:55–17:55');
  const exported = await downloadText(page, 'Export day');
  expect(JSON.parse(exported).doc.anchors.find((a: { title: string }) => a.title === 'Gym').startMin).toBe(595);
  // Honest about it: after a reload there is nothing to load.
  await page.reload();
  await expect(page.getByTestId('start-day')).toBeVisible();
});

test('DST days are drawn at their real length in the day’s own zone', async ({ page }) => {
  const start = async (date: string) => {
    await openDay(page, date);
    await page.getByText('Blank day', { exact: true }).click();
    await page.getByText('Hours and time zone').click();
    await page.getByLabel('Day starts').fill('00:00');
    await page.getByLabel('Day ends').fill('00:00');
    await page.getByLabel('Time zone (IANA name)').fill('America/New_York');
    await page.getByRole('button', { name: 'Start this day' }).click();
    await expect(page.getByTestId('ribbon')).toBeVisible();
    return page.locator('.ribbon .hour span').evaluateAll((els) => els.map((e) => e.textContent ?? ''));
  };
  const fall = await start('2026-11-01');
  await expect(page.getByTestId('empty-day')).toContainText('The whole day is 25 h long');
  expect(fall).toHaveLength(26);
  expect(fall.filter((l) => l.startsWith('01:00'))).toEqual(['01:00', '01:00UTC−05:00']); // the repeated hour, with its new offset
  await expect(page.locator('.eyebrow')).toContainText('Sun, 1 Nov 2026 · America/New York');

  const spring = await start('2026-03-08');
  await expect(page.getByTestId('empty-day')).toContainText('The whole day is 23 h long');
  expect(spring).toHaveLength(24);
  expect(spring.filter((l) => l.startsWith('02:00'))).toEqual([]); // 02:00 does not exist that day
  expect(spring[2]).toBe('03:00UTC−04:00');

  // A zone this browser does not know is refused with a reason, not guessed.
  await openDay(page, '2026-03-09');
  await page.getByText('Hours and time zone').click();
  await page.getByLabel('Time zone (IANA name)').fill('Mars/Olympus');
  await page.getByRole('button', { name: 'Start this day' }).click();
  await expect(page.getByRole('alert')).toContainText('not one this browser knows');
});

for (const [label, size] of [['768px tablet', { width: 768, height: 1024 }], ['200% zoom of a 1440x900 window', { width: 720, height: 450 }]] as const) {
  test(`${label}: no horizontal scroll, drawer composition, preview still operable`, async ({ page }) => {
    await page.setViewportSize(size);
    await openDay(page);
    await startDay(page, 'Study day with gym');
    await expect(page.locator('.ledger-toggle')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await anchor(page, 'Gym').focus();
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowUp');
    const keep = page.getByRole('button', { name: 'Keep change' });
    await expect(keep).toBeInViewport();
    expect((await keep.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await keep.click();
    await expect(status(page)).toContainText('Gym 17:00 → 16:30');
    await expectNoOverlap(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  });
}

test('a day this browser cannot read is replaced only by an explicit import, keeping the unreadable copy aside', async ({ page }) => {
  await openDay(page);
  await startDay(page, 'Study day with gym');
  const exported = await downloadText(page, 'Export day');
  await expect(page.getByTestId('save-status')).toContainText('change 1');
  // Simulate a record written by a newer version of the app.
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const req = indexedDB.open('jelly-timeline', 1);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const tx = req.result.transaction('schedules', 'readwrite');
      tx.objectStore('schedules').put({ schemaVersion: 9, id: 'day-2026-11-12', revision: 4 }, 'day-2026-11-12');
      tx.oncomplete = () => { req.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }));
  await page.reload();
  await expect(page.getByTestId('unreadable')).toContainText('newer version of this app (format 9)');
  await page.getByTestId('import-json-unreadable').setInputFiles({ name: 'day.json', mimeType: 'application/json', buffer: Buffer.from(exported) });
  await expect(page.getByTestId('ribbon')).toBeVisible();
  await expect(anchor(page, 'Gym')).toContainText('17:00–18:00');
  await openLedger(page);
  await expect(page.getByTestId('file-report')).toContainText('kept aside in this browser, not deleted');
  await expect(page.getByTestId('save-status')).toContainText('change 5'); // after the unreadable record's revision 4
  await page.reload();
  await expect(anchor(page, 'Gym')).toContainText('17:00–18:00');
  const kept = await page.evaluate(() => new Promise<unknown>((resolve) => {
    const req = indexedDB.open('jelly-timeline', 1);
    req.onsuccess = () => { const g = req.result.transaction('meta').objectStore('meta').get('unreadable:day-2026-11-12:4'); g.onsuccess = () => { req.result.close(); resolve(g.result); }; };
  }));
  expect(kept).toMatchObject({ schemaVersion: 9, revision: 4 });
});

test('importing another day over its existing plan says so, can be undone there, and day navigation waits for an open preview', async ({ page }) => {
  await openDay(page, '2026-11-13');
  await startDay(page, 'Work day');
  const workDay = JSON.parse(await downloadText(page, 'Export day')) as { doc: { anchors: { title: string }[] } };
  workDay.doc.anchors = workDay.doc.anchors.filter((a) => a.title !== 'School pickup');
  await closeLedger(page);
  await page.getByRole('button', { name: 'Previous day' }).click();
  await startDay(page, 'Study day with gym');

  // A preview is open: changing day would drop it, so the day controls wait.
  await anchor(page, 'Gym').focus();
  await page.keyboard.press('ArrowUp');
  await expect(status(page)).toContainText('Preview');
  await expect(page.getByRole('button', { name: 'Next day' })).toBeDisabled();
  await page.evaluate(() => { window.location.hash = '#2026-11-14'; });
  await expect(page).toHaveURL(/#2026-11-12$/);
  await expect(anchor(page, 'Gym')).toContainText('16:55–17:55');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Next day' })).toBeEnabled();

  await openLedger(page);
  await page.getByTestId('import-json').setInputFiles({ name: 'work.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(workDay)) });
  await expect(page).toHaveURL(/#2026-11-13$/);
  await expect(page.locator('.ribbon .block--anchor')).toHaveCount(2);
  await openLedger(page);
  const report = page.getByTestId('file-report');
  await expect(report).toContainText('2 fixed points, 4 tasks');
  await expect(report).toContainText('It replaced the plan you had for that day (change 1). Undo on that day brings it back.');
  await closeLedger(page);
  await page.keyboard.press('Control+z');
  await expect(page.locator('.ribbon .block--anchor')).toHaveCount(3);
  await expect(anchor(page, 'School pickup')).toBeVisible();
});
