// Captures Jellytime v2 screenshots from a MockApi build (VITE_API_MOCK=1) at every target width, light and dark.
// Usage: node scripts/capture-v2.mjs [baseUrl] [filter]
//   baseUrl defaults to http://127.0.0.1:5292 (npm run preview:mock). filter limits to shots whose name contains it.
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const BASE = process.argv[2] ?? 'http://127.0.0.1:5292';
const FILTER = process.argv[3] ?? '';
const OUT = process.env.CAPTURE_OUT ?? 'docs/v2/screens';
mkdirSync(OUT, { recursive: true });

const WIDTHS = [
  { w: 360, h: 760, phone: true }, { w: 390, h: 844, phone: true }, { w: 768, h: 1024 }, { w: 1024, h: 768 }, { w: 1440, h: 900 }, { w: 1920, h: 1080 },
];
// A fixed clock keeps screenshots stable: Tuesday 1 Dec 2026, 11:20 in Toronto.
const NOW = Date.parse('2026-12-01T16:20:00Z');

async function shot(browser, { name, path, w, h, phone, theme, prep, signedIn = true }) {
  if (FILTER && !`${name}-${w}-${theme}`.includes(FILTER)) return;
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, colorScheme: theme, timezoneId: 'America/Toronto', locale: 'en-CA', hasTouch: !!phone, isMobile: !!phone });
  await ctx.addInitScript(([now, theme, signedIn]) => {
    const O = Date;
    // eslint-disable-next-line no-global-assign
    Date = class extends O { constructor(...a) { super(...(a.length ? a : [now + (performance.now())])); } static now() { return now + performance.now(); } };
    localStorage.setItem('jt.theme', theme);
    if (signedIn) localStorage.setItem('jt.mockSession', '1'); else localStorage.removeItem('jt.mockSession');
  }, [NOW, theme, signedIn]);
  const page = await ctx.newPage();
  await page.goto(BASE + path);
  await page.waitForTimeout(900);
  if (prep) await prep(page);
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}/${name}-${w}-${theme}.png` });
  await ctx.close();
}

const browser = await chromium.launch();
try {
  for (const theme of ['light', 'dark']) {
    for (const v of WIDTHS) {
      await shot(browser, { name: 'calendar', path: '/app', ...v, theme });
    }
    for (const v of [WIDTHS[1], WIDTHS[4]]) {
      await shot(browser, { name: 'home', path: '/', ...v, theme, signedIn: false });
      await shot(browser, { name: 'signin', path: '/signin', ...v, theme, signedIn: false });
      await shot(browser, { name: 'month', path: '/app', ...v, theme, prep: async (p) => { await p.keyboard.press('m'); } });
      await shot(browser, { name: 'agenda', path: '/app', ...v, theme, prep: async (p) => { await p.keyboard.press('a'); } });
      await shot(browser, { name: 'settings', path: '/settings', ...v, theme });
      await shot(browser, { name: 'connect', path: '/connect?mock=notconnected', ...v, theme });
      await shot(browser, { name: 'privacy', path: '/privacy', ...v, theme, signedIn: false });
      await shot(browser, { name: 'editor', path: '/app', ...v, theme, prep: async (p) => { const ev = p.locator('.ev').filter({ hasText: 'Design review' }).first(); await ev.evaluate((el) => el.scrollIntoView({ block: 'center' })); await p.waitForTimeout(300); const b = await ev.boundingBox(); await p.mouse.click(b.x + 12, b.y + 10); } });
      await shot(browser, { name: 'offline', path: '/app?mock=offline', ...v, theme });
      await shot(browser, { name: 'reconnect', path: '/app?mock=reconnect', ...v, theme });
      await shot(browser, { name: 'syncerror', path: '/app?mock=syncerror', ...v, theme });
      await shot(browser, { name: 'syncpartial', path: '/app?mock=syncpartial', ...v, theme });
    }
    // the dense day (today in the demo has 13 events, overlaps and 15-minute check-ins), and the full-title hover card
    for (const v of [WIDTHS[4], WIDTHS[5]]) {
      await shot(browser, { name: 'day', path: '/app', ...v, theme, prep: async (p) => { await p.keyboard.press('d'); } });
    }
    await shot(browser, { name: 'hover', path: '/app', ...WIDTHS[4], theme, prep: async (p) => { const ev = p.locator('.ev').filter({ hasText: 'Interview' }).first(); await ev.evaluate((el) => el.scrollIntoView({ block: 'center' })); await p.waitForTimeout(300); await ev.hover(); await p.waitForTimeout(700); } });
    for (const v of [WIDTHS[1]]) {
      await shot(browser, { name: 'tray-sheet', path: '/app', ...v, theme, prep: async (p) => { await p.getByTestId('tab-jelly').click(); } });
      await shot(browser, { name: 'day', path: '/app', ...v, theme, prep: async (p) => { await p.keyboard.press('d'); } });
    }
  }
} finally {
  await browser.close();
}
