// Stage 05 polish evidence: real screenshots of the built planner across a state matrix and four sizes.
// Usage: npm run build && node scripts/capture-polish.mjs docs/polish/after   (port 4183, loopback only)
// Clock, zone and locale are fixed so a "before" and "after" run are comparable shot for shot.
// Each shot records page errors, horizontal overflow and visible controls smaller than 44px, so a run is
// also a check: it exits 1 on any page error or horizontal scroll.
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { preview } from 'vite';

const OUT = process.argv[2] ?? 'docs/polish/after';
mkdirSync(OUT, { recursive: true });
const NOW = new Date('2026-11-12T13:20:00Z'); // 08:20 Toronto
const SIZES = [
  ['desktop-1440', 1440, 900, 1],
  ['tablet-768', 768, 1024, 1],
  ['phone-390', 390, 844, 3],
  // 200% browser zoom of a 1440x900 window: 720x450 CSS px at device scale 2.
  ['zoom200-1440', 720, 450, 2],
];

const server = await preview({ preview: { host: '127.0.0.1', port: 4183, strictPort: true } });
const browser = await chromium.launch();
const shots = [];
let failed = false;

async function measure(page) {
  return page.evaluate(() => {
    const vw = window.innerWidth;
    const small = [];
    for (const el of document.querySelectorAll('button, a[href], input:not(.sr-only), select, label.btn, summary')) {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      if (r.width === 0 || r.height === 0 || s.visibility === 'hidden') continue;
      if (el.matches('input[type=radio], input[type=checkbox]')) continue; // their labels are the target
      if (r.height < 43.5) small.push(`${el.tagName.toLowerCase()}:${(el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 24)} ${Math.round(r.height)}px`);
    }
    return { scrollWidth: document.documentElement.scrollWidth, viewportWidth: vw, smallControls: small };
  });
}

async function shot(page, label, name, state, errors, opts = {}) {
  const file = `${label}-${name}.png`;
  await page.waitForTimeout(80);
  await page.screenshot({ path: `${OUT}/${file}`, fullPage: !!opts.fullPage });
  const m = await measure(page);
  const rec = { file, state, errors: [...errors], ...m };
  if (errors.length || m.scrollWidth > m.viewportWidth) failed = true;
  shots.push(rec);
}

const gymOf = (page) => page.locator('.ribbon .block--anchor .block-hit').filter({ has: page.locator('.block-title', { hasText: /^Gym$/ }) });
const narrowOf = (w) => w < 1100;

async function openFresh(ctx, init) {
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  if (init) await page.addInitScript(init);
  await page.clock.setFixedTime(NOW);
  await page.goto('http://127.0.0.1:4183/#2026-11-12');
  return { page, errors };
}
async function start(page, template) {
  await page.getByTestId('start-day').getByText(template, { exact: true }).click();
  await page.getByRole('button', { name: 'Start this day' }).click();
  await page.getByTestId('ribbon').waitFor();
}

try {
  for (const [label, width, height, dsf] of SIZES) {
    const mk = (reducedMotion = 'reduce') => browser.newContext({ viewport: { width, height }, deviceScaleFactor: dsf, hasTouch: label.startsWith('phone'), isMobile: label.startsWith('phone'), timezoneId: 'America/Toronto', locale: 'en-GB', reducedMotion });

    // Main journey: start, day, preview, collision, selected block (why), quick capture.
    {
      const ctx = await mk();
      const { page, errors } = await openFresh(ctx);
      await page.getByTestId('start-day').waitFor();
      await shot(page, label, 'start', 'no day yet: template chooser', errors);
      await start(page, 'Study day with gym');
      await shot(page, label, 'day', 'study/gym template day, now 08:20', errors);
      const gym = gymOf(page);
      await gym.focus();
      for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowUp');
      await gym.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await shot(page, label, 'preview', 'preview: Gym 17:00 -> 16:30 before keeping', errors);
      for (let i = 0; i < 26; i++) await page.keyboard.press('ArrowDown');
      await gym.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await shot(page, label, 'collision', 'preview: Gym dragged onto Dinner (collision, cannot keep)', errors);
      await page.keyboard.press('Escape');
      const essay = page.locator('.ribbon .block--flex .block-hit').first();
      await essay.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await essay.click();
      await shot(page, label, 'selected', 'a flexible block selected: why it sits here', errors);
      if (narrowOf(width)) await page.locator('.ledger-toggle').click(); // close the drawer
      if (narrowOf(width)) await page.locator('.ledger-toggle').click(); // reopen to reach capture controls
      const cap = page.locator('#capture');
      await cap.fill('Call the bank');
      await cap.press('Enter');
      await shot(page, label, 'captured', 'quick capture added: lands in Unscheduled', errors);
      await ctx.close();
    }
    // Empty day (blank template) and the add-fixed-point dialog with a validation problem.
    {
      const ctx = await mk();
      const { page, errors } = await openFresh(ctx);
      await start(page, 'Blank day');
      await shot(page, label, 'empty', 'blank day: no fixed points yet', errors);
      await page.getByRole('button', { name: 'Add fixed point' }).first().click();
      await page.getByRole('dialog').getByRole('button', { name: 'Add', exact: true }).click();
      await shot(page, label, 'dialog-error', 'add fixed point submitted empty: problems listed', errors);
      await ctx.close();
    }
    // Storage blocked: memory-only planner.
    {
      const ctx = await mk();
      const { page, errors } = await openFresh(ctx, () => { Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true }); });
      await page.getByTestId('start-day').waitFor();
      await shot(page, label, 'storage-blocked', 'storage blocked (no IndexedDB): not saving warning', errors);
      await ctx.close();
    }
    // Unreadable day: a record saved by a newer format.
    {
      const ctx = await mk();
      const { page, errors } = await openFresh(ctx);
      await start(page, 'Study day with gym');
      await page.evaluate(() => new Promise((resolve, reject) => {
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
      await page.getByTestId('unreadable').waitFor();
      await shot(page, label, 'unreadable', 'stored day from a newer format: cannot be read, import offered', errors);
      await ctx.close();
    }
  }
} finally {
  await browser.close();
  await new Promise((r) => server.httpServer.close(r));
}
writeFileSync(`${OUT}/capture.json`, JSON.stringify({ capturedWith: 'playwright chromium headless', now: NOW.toISOString(), zone: 'America/Toronto', shots }, null, 2) + '\n');
console.log(`captured ${shots.length} screenshots into ${OUT}`);
for (const s of shots) if (s.errors.length || s.scrollWidth > s.viewportWidth) console.log(`PROBLEM ${s.file}: errors=${JSON.stringify(s.errors)} scrollWidth=${s.scrollWidth}/${s.viewportWidth}`);
process.exit(failed ? 1 : 0);
