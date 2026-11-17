#!/usr/bin/env node
// Container release check for the calendar app (DEPLOY.md). Builds the real Dockerfile twice and drives each
// image the way a deployment would:
//   local  : no build args -> Google sign-in not configured; a plain local calendar.
//   google : a fixture PUBLIC OAuth client id (never a real one). Nothing leaves the machine: every request to a
//            foreign host is aborted in the browser, which still proves the CSP allowed the request to be made.
// For each image: nonroot user, read-only root fs + dropped caps, Docker HEALTHCHECK reaches healthy, /healthz and
// /readyz, the exact CSP and security headers, SPA fallback, asset caching, no secrets in any served file, and a
// headless-Chromium journey (week grid, create, reload, recurring-delete scope dialog, month view, 12/24h, ICS export
// and re-import through a blob download, phone layout) with zero page errors, console errors or CSP violations.
// Also proves the build-time guard refuses a bad Google client id and a service-role key.
//
// Host safety: no ports are published (the browser talks to the container's bridge IP), no volumes, no pulls (both
// base images are pinned by digest and already local), containers and images are named jelly-timeline-smoke-* and
// removed at the end, even on failure. Results go to docs/deploy/container-smoke-calendar.json.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'docs/deploy/container-smoke-calendar.json');
const GOOGLE_ID = '000000000000-smokefixture.apps.googleusercontent.com';
const GSI = 'https://accounts.google.com/gsi/client';
const VARIANTS = [
  { name: 'local', args: {} },
  { name: 'google', args: { VITE_GOOGLE_CLIENT_ID: GOOGLE_ID } },
];
/** The policy the Caddyfile must serve, whitespace-normalised. Google sign-in needs its script, a frame, XHR and a popup-friendly COOP. */
const WANT_CSP = "default-src 'self'; script-src 'self' https://accounts.google.com/gsi/client; style-src 'self' https://accounts.google.com/gsi/style; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' https://www.googleapis.com https://accounts.google.com; frame-src https://accounts.google.com; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

const results = { started: new Date().toISOString(), variants: [], guard: [], failures: [] };
const check = (scope, name, ok, detail = '') => {
  const row = { scope, name, ok: Boolean(ok), ...(detail ? { detail: String(detail).slice(0, 300) } : {}) };
  (scope === 'guard' ? results.guard : results.variants.at(-1).checks).push(row);
  if (!row.ok) results.failures.push(`${scope}: ${name}${detail ? ` (${row.detail})` : ''}`);
  console.log(`${row.ok ? 'PASS' : 'FAIL'}  [${scope}] ${name}${detail && !row.ok ? ` -- ${row.detail}` : ''}`);
};
const docker = (args, opts = {}) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim();
const tryDocker = (args) => spawnSync('docker', args, { encoding: 'utf8' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 1. build-time guard (no docker needed) -------------------------------------------------
function guard(name, env, wantOk) {
  const r = spawnSync(process.execPath, [resolve(ROOT, 'deploy/check-public-config.mjs')], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
  check('guard', name, (r.status === 0) === wantOk, `exit ${r.status}: ${(r.stderr || r.stdout).trim()}`);
}
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const fakeJwt = (role) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ iss: 'supabase', role })}.c2lnbmF0dXJl`;
guard('local build (nothing set) accepted', {}, true);
guard('fixture Google client id accepted', { VITE_GOOGLE_CLIENT_ID: GOOGLE_ID }, true);
guard('Google client id with a space refused', { VITE_GOOGLE_CLIENT_ID: `${GOOGLE_ID} ` }, false);
guard('Google client id that is not an id refused', { VITE_GOOGLE_CLIENT_ID: 'GOCSPX-this-is-a-client-secret' }, false);
guard('service_role JWT refused', { VITE_SUPABASE_URL: 'https://example-project.supabase.co', VITE_SUPABASE_ANON_KEY: fakeJwt('service_role') }, false);
guard('URL with path refused (would break CSP)', { VITE_SUPABASE_URL: 'https://x.supabase.co/rest; script-src *', VITE_SUPABASE_ANON_KEY: 'k' }, false);
guard('only one of the pair refused', { VITE_SUPABASE_URL: 'https://x.supabase.co' }, false);

// ---- 2. per-image checks -----------------------------------------------------------------------
const FORBIDDEN = [
  [/GOCSPX-[\w-]{10,}/, 'Google OAuth client secret'],
  [/service_role/i, 'service_role'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key'],
  [/eyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/, 'JWT'],
  [/sb_secret_[\w-]+/, 'Supabase secret key'],
  [/SUPABASE_SERVICE_ROLE_KEY|POSTGRES_PASSWORD|DATABASE_URL/, 'server secret variable name'],
  [/GOOGLE_CLIENT_SECRET|client_secret/i, 'OAuth client secret'],
];

async function runVariant(v) {
  const tag = `jelly-timeline-smoke:${v.name}`;
  const cname = `jelly-timeline-smoke-${v.name}`;
  results.variants.push({ name: v.name, args: Object.keys(v.args), checks: [] });
  const scope = v.name;
  tryDocker(['rm', '-f', cname]);

  const buildArgs = ['build', '--pull=false', '-q', '-t', tag];
  for (const [k, val] of Object.entries(v.args)) buildArgs.push('--build-arg', `${k}=${val}`);
  const t0 = Date.now();
  const b = spawnSync('docker', [...buildArgs, '.'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20 });
  check(scope, 'docker build succeeds', b.status === 0, b.status === 0 ? `${Math.round((Date.now() - t0) / 1000)}s` : b.stderr.slice(-300));
  if (b.status !== 0) return;
  const img = JSON.parse(docker(['image', 'inspect', tag]))[0];
  results.variants.at(-1).image = { id: img.Id, sizeMB: Math.round(img.Size / 1e6), user: img.Config.User };
  check(scope, 'image declares a nonroot USER', img.Config.User && !/^(0|root)(:|$)/.test(img.Config.User), img.Config.User);
  check(scope, 'image has a HEALTHCHECK', Boolean(img.Config.Healthcheck?.Test?.length));
  check(scope, 'no secret-looking env baked into the image', !(img.Config.Env || []).some((e) => /KEY|SECRET|PASSWORD|TOKEN/i.test(e.split('=')[0])), (img.Config.Env || []).map((e) => e.split('=')[0]).join(','));

  docker(['run', '-d', '--name', cname, '--read-only', '--tmpfs', '/tmp', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true', '--memory', '128m', '--pids-limit', '64', tag]);
  try {
    let health = '';
    // Probes run every 1s during the 30s start period, so this normally settles in ~1-2s;
    // 45s leaves room for a busy host without falling through to the 30s steady-state interval.
    for (let i = 0; i < 90; i++) {
      health = docker(['inspect', '-f', '{{.State.Health.Status}}', cname]);
      if (health === 'healthy' || health === 'unhealthy') break;
      await sleep(500);
    }
    check(scope, 'Docker HEALTHCHECK reports healthy (read-only fs, caps dropped)', health === 'healthy', health);
    const uid = docker(['exec', cname, 'id', '-u']);
    check(scope, 'process runs as a nonroot uid', uid !== '0', `uid ${uid}`);
    const ip = docker(['inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', cname]);
    const base = `http://${ip}:8080`;
    const ports = docker(['port', cname]);
    check(scope, 'no host ports published by the smoke run', ports === '', ports);

    const get = (p) => fetch(base + p, { redirect: 'manual' });
    const hz = await get('/healthz');
    check(scope, '/healthz 200 "ok"', hz.status === 200 && (await hz.text()) === 'ok', hz.status);
    const rz = await get('/readyz');
    check(scope, '/readyz 200 "ready"', rz.status === 200 && (await rz.text()) === 'ready', rz.status);

    const home = await get('/');
    const html = await home.text();
    const h = home.headers;
    const csp = h.get('content-security-policy') ?? '';
    check(scope, '/ serves the app shell', home.status === 200 && html.includes('<div id="root"></div>') && /assets\/[\w.-]+\.js/.test(html), home.status);
    const norm = csp.replace(/\s+/g, ' ').trim();
    check(scope, 'CSP is exactly the calendar policy (self + Google sign-in hosts, no inline or eval, no framing)', norm === WANT_CSP, norm);
    check(scope, 'CSP has no unsafe-inline / unsafe-eval / wildcard', !/unsafe-inline|unsafe-eval|\*/.test(csp), csp);
    check(scope, 'nosniff, no-referrer, DENY framing, COOP same-origin-allow-popups (Google sign-in popup)', h.get('x-content-type-options') === 'nosniff' && h.get('referrer-policy') === 'no-referrer' && h.get('x-frame-options') === 'DENY' && h.get('cross-origin-opener-policy') === 'same-origin-allow-popups');
    check(scope, 'no Server banner', !h.get('server'), h.get('server') ?? '');
    check(scope, 'app shell is not cached long-term', /no-cache/.test(h.get('cache-control') ?? ''), h.get('cache-control'));
    const deep = await get('/some/deep/link');
    check(scope, 'unknown path falls back to the app shell', deep.status === 200 && (await deep.text()).includes('<div id="root"></div>'), deep.status);

    const assets = [...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]))];
    const first = await get(assets[0]);
    check(scope, 'hashed assets cached immutable', first.status === 200 && /immutable/.test(first.headers.get('cache-control') ?? ''), first.headers.get('cache-control'));
    // Every file shipped in /srv, not just what index.html links.
    const files = docker(['exec', cname, 'find', '/srv', '-type', 'f']).split('\n').filter(Boolean);
    results.variants.at(-1).servedFiles = files.length;
    const hits = [];
    for (const f of files) {
      const body = await (await get(f.replace(/^\/srv/, ''))).text();
      for (const [re, label] of FORBIDDEN) if (re.test(body)) hits.push(`${f}: ${label}`);
    }
    check(scope, `no secret patterns in any of ${files.length} served files`, hits.length === 0, hits.join('; '));
    check(scope, 'no source maps, env files or package manifests served', !files.some((f) => /\.map$|\.env|package(-lock)?\.json$|\.git\//.test(f)), files.join(','));
    const bundleHasId = await Promise.all(files.filter((f) => f.endsWith('.js')).map(async (f) => (await (await get(f.replace(/^\/srv/, ''))).text()).includes(GOOGLE_ID)));
    if (v.name === 'google') check(scope, 'the public Google client id IS in the google bundle (expected: it is public)', bundleHasId.some(Boolean));
    else check(scope, 'local bundle carries no Google client id', !bundleHasId.some(Boolean));

    await browserJourney(scope, base, v.name === 'google');
  } finally {
    const logs = tryDocker(['logs', cname]);
    results.variants.at(-1).containerLogTail = `${logs.stdout}${logs.stderr}`.split('\n').slice(-5).join('\n');
    tryDocker(['rm', '-f', cname]);
  }
}

async function browserJourney(scope, base, googleBuild) {
  // Deployed, the app is served over HTTPS (Cloudflare) or loopback, both "potentially trustworthy" origins. The smoke
  // run talks to the bridge IP over plain HTTP, so tell Chromium to treat exactly that origin as secure; otherwise it
  // (correctly) ignores COOP and logs it.
  const browser = await chromium.launch({ args: [`--unsafely-treat-insecure-origin-as-secure=${base}`] });
  try {
    const errors = [];
    const gsiAttempts = [];
    const foreign = [];
    const origin = new URL(base).host;
    const newPage = async (viewport, extra = {}) => {
      const ctx = await browser.newContext({ viewport, timezoneId: 'America/Toronto', locale: 'en-GB', acceptDownloads: true, ...extra });
      const page = await ctx.newPage();
      page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
      page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
      await page.addInitScript(() => {
        window.__csp = [];
        document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
      });
      await page.route('**/*', (route) => {
        const u = new URL(route.request().url());
        if (u.host === origin) return route.continue();
        if (u.href === GSI) { gsiAttempts.push(u.href); return route.abort('internetdisconnected'); }
        foreign.push(u.href);
        return route.abort('blockedbyclient');
      });
      await page.clock.setFixedTime(new Date('2026-11-17T15:20:00Z')); // Tue 10:20 Toronto
      await page.goto(`${base}/`);
      await page.getByTestId('timegrid').waitFor();
      return page;
    };
    const day = (page, d) => page.locator(`.tg-col[data-date="${d}"]`);

    // ---- desktop 1440
    const page = await newPage({ width: 1440, height: 900 });
    check(scope, 'browser: week view shows 7 days and the current-time line', (await page.locator('.tg-dayhead').count()) === 7 && (await page.locator('.nowline').count()) === 1);
    const gtext = (await page.locator('.gcard').textContent()) ?? '';
    check(scope, googleBuild ? 'browser: google build offers Connect Google Calendar' : 'browser: local build says Google sync is not set up', googleBuild ? /Connect Google Calendar/.test(gtext) && !/not set up/.test(gtext) : /not set up in this build/.test(gtext), gtext.slice(0, 100));

    await page.getByRole('button', { name: 'Add sample events' }).first().click();
    await page.keyboard.press('c');
    await page.getByLabel('Title').fill('Smoke event');
    await page.getByLabel('Start date').fill('2026-11-18');
    await page.getByLabel('End date').fill('2026-11-18');
    await page.getByLabel('Start time').fill('15:00');
    await page.getByLabel('End time').fill('16:30');
    await page.getByRole('button', { name: 'Create' }).click();
    await page.reload();
    await page.getByTestId('timegrid').waitFor();
    await page.locator('.tg').evaluate((el) => { el.scrollTop = 8 * 52; });
    const ev = (await day(page, '2026-11-18').locator('.ev', { hasText: 'Smoke event' }).textContent()) ?? '';
    check(scope, 'browser: a created event survives reload (IndexedDB in the served origin)', ev.includes('15:00 – 16:30'), ev);

    await page.locator('.tg').evaluate((el) => { el.scrollTop = 5 * 52; });
    await day(page, '2026-11-19').locator('.ev', { hasText: 'Morning practice' }).click();
    await page.getByRole('button', { name: 'Delete' }).click();
    const scopeText = (await page.getByRole('dialog', { name: /recurring event/i }).textContent()) ?? '';
    check(scope, 'browser: deleting a repeating event asks This / This and following / All events', ['This event', 'This and following events', 'All events'].every((t) => scopeText.includes(t)), scopeText);
    await page.getByRole('dialog', { name: /recurring event/i }).getByRole('button', { name: 'Cancel' }).click();
    await page.keyboard.press('Escape');

    await page.keyboard.press('m');
    await page.getByTestId('monthview').waitFor();
    check(scope, 'browser: month view lists events as chips', (await page.locator('.mv-cell[data-date="2026-11-18"] .mv-chip', { hasText: 'Smoke event' }).count()) === 1);
    await page.keyboard.press('w');

    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('radio', { name: '12-hour' }).click();
    await page.keyboard.press('Escape');
    await page.keyboard.press('c');
    const t12 = await page.getByLabel('Start time').inputValue();
    check(scope, 'browser: editor times follow the 12-hour setting', /^\d{1,2}:\d\d (AM|PM)$/.test(t12), t12);
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Settings' }).click();
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Calendar (.ics)' }).click()]);
    const icsPath = await dl.path();
    const ics = icsPath ? readFileSync(icsPath, 'utf8') : '';
    check(scope, 'browser: ICS export downloads under the CSP and contains the event and its repeat rule', ics.includes('BEGIN:VCALENDAR') && ics.includes('SUMMARY:Smoke event') && ics.includes('RRULE:FREQ=DAILY'), ics.slice(0, 80));
    await page.getByLabel('Import file').setInputFiles({ name: 'again.ics', mimeType: 'text/calendar', buffer: Buffer.from(ics) });
    const status = (await page.getByRole('status').filter({ hasText: 'Imported' }).textContent().catch(() => '')) ?? '';
    check(scope, 'browser: re-importing the export replaces events instead of duplicating', /replaced/.test(status), status);
    await page.keyboard.press('Escape');

    if (googleBuild) {
      await page.getByRole('button', { name: 'Connect Google Calendar' }).click();
      await page.waitForFunction(() => /Could not load the Google sign-in library|Waiting for Google/.test(document.body.innerText), null, { timeout: 8000 }).catch(() => {});
      check(scope, 'browser: connecting asks for the Google sign-in script, which the CSP allows', gsiAttempts.length >= 1, `${gsiAttempts.length} attempts`);
      check(scope, 'browser: the app stays usable when Google is unreachable', (await page.locator('.ev').count()) > 0);
    } else {
      check(scope, 'browser: local build never contacts Google', gsiAttempts.length === 0 && foreign.length === 0, [...gsiAttempts, ...foreign].join(','));
    }
    const csp = await page.evaluate(() => window.__csp);
    check(scope, 'browser: zero CSP violations (desktop)', csp.length === 0, csp.join('; '));

    // ---- phone 390
    const phone = await newPage({ width: 390, height: 844 }, { hasTouch: true, isMobile: true });
    check(scope, 'phone: day view, no horizontal scroll', (await phone.locator('.tg-dayhead').count()) === 1 && (await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)));
    await phone.getByRole('button', { name: 'Toggle sidebar' }).click();
    check(scope, 'phone: the sidebar drawer opens', await phone.locator('.mini').isVisible());
    await phone.locator('.side-scrim').click({ position: { x: 370, y: 400 } });
    await phone.getByRole('button', { name: 'New event' }).click();
    const box = await phone.getByRole('dialog', { name: 'New event' }).boundingBox();
    check(scope, 'phone: the editor is a full-width bottom sheet', !!box && box.x <= 1 && box.x + box.width >= 389, JSON.stringify(box));
    const pcsp = await phone.evaluate(() => window.__csp);
    check(scope, 'phone: zero CSP violations', pcsp.length === 0, pcsp.join('; '));

    const real = errors.filter((e) => !(googleBuild && /Failed to load resource|ERR_INTERNET_DISCONNECTED|Could not load the Google/.test(e)));
    check(scope, 'browser: zero page errors / console errors', real.length === 0, real.join(' | '));
    check(scope, 'browser: no third-party requests other than the Google sign-in script', foreign.length === 0, foreign.join(','));
  } catch (e) {
    check(scope, 'browser journey completed', false, e.message);
  } finally {
    await browser.close();
  }
}

let crashed = null;
try {
  for (const v of VARIANTS) await runVariant(v);
} catch (e) {
  crashed = e;
  results.failures.push(`crash: ${e.message}`);
} finally {
  for (const v of VARIANTS) {
    tryDocker(['rm', '-f', `jelly-timeline-smoke-${v.name}`]);
    tryDocker(['rmi', `jelly-timeline-smoke:${v.name}`]);
  }
}
results.finished = new Date().toISOString();
results.passed = results.failures.length === 0;
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(results, null, 2)}\n`);
console.log(results.passed ? `\ncontainer smoke: PASS (${results.guard.length + results.variants.reduce((n, v) => n + v.checks.length, 0)} checks)` : `\ncontainer smoke: FAIL\n${results.failures.join('\n')}`);
if (crashed) console.error(crashed);
process.exit(results.passed ? 0 : 1);
