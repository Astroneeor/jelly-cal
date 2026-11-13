// Captures real screenshots of the built planner (not the specimen) with headless Chromium.
// Usage: npm run build && node scripts/capture-app.mjs   (port 4183, loopback only)
// Writes docs/app/*.png and docs/app/capture.json. Clock and zone are fixed so captures are repeatable.
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { preview } from 'vite';

const OUT = 'docs/app';
mkdirSync(OUT, { recursive: true });
const server = await preview({ preview: { host: '127.0.0.1', port: 4183, strictPort: true } });
const browser = await chromium.launch();
const shots = [];
try {
  for (const [label, width, height] of [['desktop-1440', 1440, 900], ['phone-390', 390, 844]]) {
    const ctx = await browser.newContext({ viewport: { width, height }, timezoneId: 'America/Toronto', locale: 'en-GB', reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.clock.setFixedTime(new Date('2026-11-12T13:20:00Z'));
    await page.goto('http://127.0.0.1:4183/#2026-11-12');
    await page.getByTestId('start-day').waitFor();
    await page.screenshot({ path: `${OUT}/${label}-start.png` });
    shots.push({ file: `${label}-start.png`, width, height, state: 'no day yet: template chooser', errors: [...errors] });
    await page.getByTestId('start-day').getByText('Study day with gym', { exact: true }).click();
    await page.getByRole('button', { name: 'Start this day' }).click();
    await page.getByTestId('ribbon').waitFor();
    await page.screenshot({ path: `${OUT}/${label}-day.png` });
    shots.push({ file: `${label}-day.png`, width, height, state: 'study/gym template day, now 08:20', errors: [...errors] });
    const gym = page.locator('.ribbon .block--anchor .block-hit').filter({ has: page.locator('.block-title', { hasText: /^Gym$/ }) });
    await gym.focus();
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowUp');
    await gym.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: `${OUT}/${label}-preview.png` });
    shots.push({ file: `${label}-preview.png`, width, height, state: 'preview: Gym 17:00 -> 16:30 before keeping', errors: [...errors] });
    for (let i = 0; i < 26; i++) await page.keyboard.press('ArrowDown');
    await gym.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: `${OUT}/${label}-collision.png` });
    shots.push({ file: `${label}-collision.png`, width, height, state: 'preview: Gym dragged onto Dinner (collision, cannot keep)', errors: [...errors] });
    const sw = await page.evaluate(() => document.documentElement.scrollWidth);
    shots.at(-1).scrollWidth = sw;
    await ctx.close();
  }
} finally {
  await browser.close();
  await new Promise((r) => server.httpServer.close(r));
}
writeFileSync(`${OUT}/capture.json`, JSON.stringify({ capturedWith: 'playwright chromium headless', shots }, null, 2) + '\n');
console.log(`captured ${shots.length} screenshots into ${OUT}`);
