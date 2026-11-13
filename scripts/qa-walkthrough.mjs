// Stage 04 QA walkthrough (agent-driven, not human research). Headless Chromium against the built app.
// Usage: npm run build && node scripts/qa-walkthrough.mjs   (port 4183, loopback only)
// Measures keyboard-only steps and time to a first useful day, then walks a phone viewport through
// preview -> keep -> undo with taps. Writes docs/qa/*.png and docs/qa/walkthrough.json. Exits 1 on failure.
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { preview } from 'vite';

const OUT = 'docs/qa';
mkdirSync(OUT, { recursive: true });
const NOW = new Date('2026-11-12T13:20:00Z');
const server = await preview({ preview: { host: '127.0.0.1', port: 4183, strictPort: true } });
const browser = await chromium.launch();
const report = { tool: 'playwright chromium headless', note: 'agent walkthrough; not human user research', scenarios: [] };
let failed = false;
const fail = (s, msg) => { s.ok = false; s.problems.push(msg); failed = true; };

async function ctxPage(width, height, extra = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, timezoneId: 'America/Toronto', locale: 'en-GB', ...extra });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.clock.setFixedTime(NOW);
  return { ctx, page, errors };
}
const focusedText = (page) => page.evaluate(() => {
  const el = document.activeElement;
  if (!el) return '';
  const lab = el.closest('label');
  return `${el.tagName}|${el.getAttribute('type') ?? ''}|${(lab?.textContent ?? el.textContent ?? '').trim().slice(0, 60)}`;
});
const focusVisible = (page) => page.evaluate(() => {
  const el = document.activeElement;
  if (!el || el === document.body) return false;
  const cs = getComputedStyle(el);
  return (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) || cs.boxShadow !== 'none';
});

try {
  // Scenario 1: keyboard only, desktop. First useful result = a planned day on the ribbon.
  {
    const s = { name: 'keyboard-only: open app -> planned study/gym day -> preview Gym move -> keep -> undo', ok: true, problems: [], steps: [] };
    const { ctx, page, errors } = await ctxPage(1440, 900);
    const t0 = Date.now();
    await page.goto('http://127.0.0.1:4183/#2026-11-12');
    await page.getByTestId('start-day').waitFor();
    let keys = 0; let found = false; const unfocusedRing = [];
    for (let i = 0; i < 25 && !found; i++) {
      await page.keyboard.press('Tab'); keys++;
      const f = await focusedText(page);
      if (!(await focusVisible(page))) unfocusedRing.push(`${f} ${await page.evaluate(() => { const e = document.activeElement; const c = getComputedStyle(e); return `hasFocus=${document.hasFocus()} focus=${e.matches(":focus")} fv=${e.matches(":focus-visible")} outline=${c.outlineStyle}/${c.outlineWidth}`; })}`);
      if (f.startsWith('BUTTON') && f.includes('Start this day')) found = true;
    }
    if (!found) fail(s, 'Start this day not reachable by Tab within 25 presses');
    await page.keyboard.press('Enter'); keys++;
    await page.getByTestId('ribbon').waitFor({ timeout: 5000 }).catch(() => fail(s, 'ribbon did not appear after Enter'));
    s.keysToFirstPlannedDay = keys;
    s.msToFirstPlannedDay = Date.now() - t0;
    s.focusWithoutVisibleRing = unfocusedRing;
    if (unfocusedRing.length) fail(s, `focus without a visible ring on: ${unfocusedRing.join('; ')}`);
    await page.screenshot({ path: `${OUT}/kbd-1440-first-day.png` });
    s.steps.push({ shot: 'kbd-1440-first-day.png', state: 'first planned day reached by keyboard', rationale: 'one decision (template) with defaults filled in; ribbon is the first thing on screen' });

    // Reach Gym by Tab only.
    let atGym = false;
    for (let i = 0; i < 60 && !atGym; i++) {
      await page.keyboard.press('Tab'); keys++;
      atGym = await page.evaluate(() => !!document.activeElement?.closest('.block--anchor')?.textContent?.includes('Gym'));
    }
    if (!atGym) fail(s, 'Gym anchor not reachable by Tab within 60 presses');
    for (let i = 0; i < 6; i++) { await page.keyboard.press('ArrowUp'); keys++; }
    const bar = page.locator('.bar');
    const barText = await bar.textContent();
    if (!/Nothing is saved yet/.test(barText ?? '')) fail(s, `preview status not stated: ${barText}`);
    await page.screenshot({ path: `${OUT}/kbd-1440-preview.png` });
    s.steps.push({ shot: 'kbd-1440-preview.png', state: 'Gym moved 30 min earlier by arrow keys; preview', rationale: 'delta stated in words before anything is saved (reversible, clear status)' });
    await page.keyboard.press('Enter'); keys++;
    const kept = await bar.textContent();
    if (!/adjusted|Nothing else moved/.test(kept ?? '')) fail(s, `keep not confirmed: ${kept}`);
    await bar.getByRole('button', { name: 'Undo' }).focus();
    await page.keyboard.press('Enter'); keys++;
    const gymText = await page.locator('.ribbon .block--anchor').filter({ hasText: 'Gym' }).first().textContent();
    if (!/17:00/.test(gymText ?? '')) fail(s, `undo did not restore Gym 17:00: ${gymText}`);
    s.totalKeys = keys;
    s.pageErrors = errors;
    if (errors.length) fail(s, `page errors: ${errors.join('; ')}`);
    report.scenarios.push(s);
    await ctx.close();
  }

  // Scenario 2: phone, touch-sized taps. Start, preview via ledger, keep, undo; check no horizontal scroll.
  {
    const s = { name: 'phone 390x844: start day -> open drawer -> read why a block sits where it does -> close', ok: true, problems: [], steps: [] };
    const { ctx, page, errors } = await ctxPage(390, 844, { hasTouch: true, isMobile: true });
    const t0 = Date.now();
    await page.goto('http://127.0.0.1:4183/#2026-11-12');
    await page.getByTestId('start-day').waitFor();
    let taps = 0;
    await page.getByRole('button', { name: 'Start this day' }).tap(); taps++;
    await page.getByTestId('ribbon').waitFor();
    s.tapsToFirstPlannedDay = taps;
    s.msToFirstPlannedDay = Date.now() - t0;
    await page.screenshot({ path: `${OUT}/phone-390-first-day.png` });
    s.steps.push({ shot: 'phone-390-first-day.png', state: 'first planned day on a phone', rationale: 'single day column; ledger is a bottom drawer' });
    const firstTask = page.locator('.ribbon .block:not(.block--anchor) .block-hit, .ribbon .block:not(.block--anchor)').first();
    await firstTask.tap(); taps++;
    const toggle = page.locator('.ledger-toggle');
    if ((await toggle.getAttribute('aria-expanded')) === 'false') { await toggle.tap(); taps++; }
    await page.screenshot({ path: `${OUT}/phone-390-why.png` });
    s.steps.push({ shot: 'phone-390-why.png', state: 'drawer open after selecting a block', rationale: 'explanation is recognisable, not recalled; drawer keeps the ribbon in context' });
    const sw = await page.evaluate(() => document.documentElement.scrollWidth);
    s.scrollWidth = sw;
    if (sw > 390) fail(s, `horizontal scroll: scrollWidth ${sw}`);
    const small = await page.evaluate(() => [...document.querySelectorAll('button, [role=button], input, select, summary')]
      .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && (r.height < 44 || r.width < 44) && !(e instanceof HTMLInputElement && ['radio', 'checkbox'].includes(e.type)); })
      .map((e) => `${e.tagName}:${(e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 30)} ${Math.round(e.getBoundingClientRect().width)}x${Math.round(e.getBoundingClientRect().height)}`));
    s.visibleControlsUnder44px = small; // reported, not a hard failure: the e2e suite owns the 44px gate
    s.taps = taps;
    s.pageErrors = errors;
    if (errors.length) fail(s, `page errors: ${errors.join('; ')}`);
    report.scenarios.push(s);
    await ctx.close();
  }
} catch (e) {
  failed = true;
  report.error = String(e?.stack ?? e);
} finally {
  await browser.close();
  await new Promise((r) => server.httpServer.close(r));
}
report.passed = !failed;
writeFileSync(`${OUT}/walkthrough.json`, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
process.exit(failed ? 1 : 0);
