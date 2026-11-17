// Captures calendar screenshots with headless Chromium. Usage: node scripts/capture-calendar.mjs <baseUrl> <outDir> [mock]
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const base = process.argv[2] ?? 'http://127.0.0.1:5190';
const out = process.argv[3] ?? 'docs/qa';
const mock = process.argv[4] === 'mock';
mkdirSync(out, { recursive: true });
const NOW = new Date('2026-11-17T15:20:00Z'); // 10:20 in Toronto

const browser = await chromium.launch();
async function page(w, h, touch = false) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, timezoneId: 'America/Toronto', locale: 'en-GB', deviceScaleFactor: 2, hasTouch: touch, isMobile: touch });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => console.error('pageerror', e.message));
  p.on('console', (m) => { if (m.type() === 'error') console.error('console', m.text()); });
  await p.clock.setFixedTime(NOW);
  await p.goto(base);
  await p.waitForSelector('.app');
  return p;
}

const d = await page(1440, 900);
await d.getByRole('button', { name: 'Add sample events' }).first().click();
await d.waitForTimeout(400);
if (mock) { await d.getByRole('button', { name: 'Connect Google Calendar' }).click(); await d.waitForTimeout(800); }
await d.screenshot({ path: `${out}/${process.argv[5] ?? 'cal'}-week-1440.png` });
await d.keyboard.press('m'); await d.waitForTimeout(300);
await d.screenshot({ path: `${out}/${process.argv[5] ?? 'cal'}-month-1440.png` });
await d.keyboard.press('d'); await d.waitForTimeout(300);
await d.screenshot({ path: `${out}/${process.argv[5] ?? 'cal'}-day-1440.png` });

const m = await page(390, 844, true);
await m.getByRole('button', { name: 'Add sample events' }).first().click();
await m.waitForTimeout(400);
await m.screenshot({ path: `${out}/${process.argv[5] ?? 'cal'}-phone-day-390.png` });
await m.getByRole('button', { name: 'Toggle sidebar' }).click();
await m.waitForTimeout(400);
await m.screenshot({ path: `${out}/${process.argv[5] ?? 'cal'}-phone-menu-390.png` });
await browser.close();
