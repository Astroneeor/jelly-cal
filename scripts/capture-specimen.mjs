// Captures real screenshots of the built specimen with headless Chromium.
// Usage: npm run build && node scripts/capture-specimen.mjs
// Writes docs/specimen/*.png and docs/specimen/capture.json (viewport, state, measured facts).
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { preview } from 'vite';

const OUT = 'docs/specimen';

/** Hash of everything the specimen renders from. validate-design.mjs recomputes it, so stale screenshots fail the gate. */
export function specimenSourceHash() {
  const files = ['specimen.html', 'src/ui/tokens.css', 'src/fixtures/studyGymDay.ts', ...readdirSync('src/specimen').sort().map((f) => `src/specimen/${f}`)];
  const h = createHash('sha256');
  for (const f of files) h.update(f).update('\0').update(readFileSync(f)).update('\0');
  return h.digest('hex');
}
if (process.argv[1]?.endsWith('capture-specimen.mjs')) await main();

async function main() {
mkdirSync(OUT, { recursive: true });
const server = await preview({ preview: { host: '127.0.0.1', port: 4183, strictPort: true } });
const url = 'http://127.0.0.1:4183/specimen.html';
const browser = await chromium.launch();
const shots = [];

async function shoot(name, { width, height, reducedMotion = 'no-preference', zoom = 1, fullPage = false, act }) {
  const ctx = await browser.newContext({ viewport: { width: Math.round(width / zoom), height: Math.round(height / zoom) }, deviceScaleFactor: zoom, reducedMotion });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url);
  if (act) await act(page);
  await page.waitForTimeout(900); // let the spring settle
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage });
  const facts = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    sans: getComputedStyle(document.body).fontFamily.split(',')[0].trim(),
    jellyDuration: getComputedStyle(document.querySelector('[data-testid="block-al-essay"]')).transitionDuration,
  }));
  shots.push({ file: `${name}.png`, viewport: `${width}x${height}`, zoom, reducedMotion, fullPage, errors, ...facts });
  await ctx.close();
}

const previewGym = async (page) => {
  await page.getByRole('button', { name: /^Gym/ }).focus();
  await page.keyboard.press('ArrowUp');
  await page.getByTestId('block-al-essay').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.mouse.wheel(0, -90);
};

await shoot('desktop-1440-base', { width: 1440, height: 900 });
await shoot('desktop-1440-full', { width: 1440, height: 900, fullPage: true });
await shoot('desktop-1440-preview', {
  width: 1440, height: 900,
  act: previewGym,
});
await shoot('desktop-1440-preview-reduced-motion', {
  width: 1440, height: 900, reducedMotion: 'reduce',
  act: previewGym,
});
await shoot('phone-390-base', { width: 390, height: 844 });
await shoot('phone-390-full', { width: 390, height: 844, fullPage: true });
await shoot('phone-390-preview', { width: 390, height: 844, act: previewGym });
await shoot('phone-390-drawer', { width: 390, height: 844, act: async (p) => { await p.getByRole('button', { name: /^Essay draft/ }).click(); } });
await shoot('tablet-768-base', { width: 768, height: 1024 });
await shoot('desktop-1440-zoom-200', { width: 1440, height: 900, zoom: 2 });
await shoot('desktop-1440-states', { width: 1440, height: 900, act: async (p) => { await p.locator('.sheet').scrollIntoViewIfNeeded(); } });

writeFileSync(`${OUT}/capture.json`, JSON.stringify({ capturedWith: `chromium headless ${browser.version()}`, url: '/specimen.html', sourceHash: specimenSourceHash(), shots }, null, 2) + '\n');
await browser.close();
await server.close();
const bad = shots.filter((s) => s.errors.length || s.scrollWidth > s.clientWidth);
if (bad.length) { console.error('capture found problems:', JSON.stringify(bad, null, 2)); process.exit(1); }
console.log(`captured ${shots.length} screenshots to ${OUT}`);
}
