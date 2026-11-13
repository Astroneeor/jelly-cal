#!/usr/bin/env node
// Stage 06 container release check (DEPLOY.md). Builds the real Dockerfile twice and drives each
// image the way a deployment would:
//   guest : no build args -> sync off, CSP connect-src 'self' only.
//   sync  : fixture PUBLIC values (https://jelly-sync.invalid + a fake anon key, same as the
//           sync-build e2e project). Nothing leaves the machine: every request to that host is
//           aborted in the browser, which also proves the CSP allowed it.
// For each image: nonroot user, read-only root fs + dropped caps, Docker HEALTHCHECK reaches
// healthy, /healthz and /readyz, security headers, SPA fallback, asset caching, no secrets in any
// served file, and a headless-Chromium journey (start a day, move Gym, keep, reload) with zero
// page errors, console errors or CSP violations.
// Also proves the build-time guard refuses a service-role JWT and a non-origin URL.
//
// Host safety: no ports are published (the browser talks to the container's bridge IP), no
// volumes, no pulls (both base images are pinned by digest and already local), containers and
// images are named jelly-timeline-smoke-* and removed at the end, even on failure.
import { execFileSync, spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'docs/deploy/container-smoke.json');
const SYNC_HOST = 'jelly-sync.invalid';
const VARIANTS = [
  { name: 'guest', args: {} },
  { name: 'sync', args: { VITE_SUPABASE_URL: `https://${SYNC_HOST}`, VITE_SUPABASE_ANON_KEY: 'public-anon-key-for-tests' } },
];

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
guard('guest build (both empty) accepted', {}, true);
guard('fixture public pair accepted', VARIANTS[1].args, true);
guard('anon-role JWT accepted', { VITE_SUPABASE_URL: 'https://example-project.supabase.co', VITE_SUPABASE_ANON_KEY: fakeJwt('anon') }, true);
guard('service_role JWT refused', { VITE_SUPABASE_URL: 'https://example-project.supabase.co', VITE_SUPABASE_ANON_KEY: fakeJwt('service_role') }, false);
guard('sb_secret_ key refused', { VITE_SUPABASE_URL: 'https://example-project.supabase.co', VITE_SUPABASE_ANON_KEY: 'sb_secret_abc' }, false);
guard('URL with path refused (would break CSP)', { VITE_SUPABASE_URL: 'https://x.supabase.co/rest; script-src *', VITE_SUPABASE_ANON_KEY: 'k' }, false);
guard('plain http to a public host refused', { VITE_SUPABASE_URL: 'http://x.supabase.co', VITE_SUPABASE_ANON_KEY: 'k' }, false);
guard('trailing slash refused (CSP value must equal the bare origin)', { VITE_SUPABASE_URL: 'https://x.supabase.co/', VITE_SUPABASE_ANON_KEY: 'k' }, false);
guard('trailing newline refused (would land raw in the CSP header)', { VITE_SUPABASE_URL: 'https://x.supabase.co\n', VITE_SUPABASE_ANON_KEY: 'k' }, false);
guard('only one of the pair refused', { VITE_SUPABASE_URL: 'https://x.supabase.co' }, false);

// ---- 2. per-image checks -----------------------------------------------------------------------
const FORBIDDEN = [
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
  const envCsp = (img.Config.Env || []).find((e) => e.startsWith('JELLY_CSP_CONNECT=')) ?? '';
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
    check(scope, '/ serves the app shell', home.status === 200 && html.includes('<div id="root"></div>') && /assets\/main-[\w-]+\.js/.test(html), home.status);
    check(scope, 'CSP: scripts self only, no inline, frame-ancestors none', /script-src 'self';/.test(csp) && !/unsafe-inline|unsafe-eval/.test(csp) && /frame-ancestors 'none'/.test(csp) && /object-src 'none'/.test(csp), csp);
    const connect = /connect-src ([^;]*)/.exec(csp)?.[1].trim() ?? '';
    const wantConnect = v.args.VITE_SUPABASE_URL ? `'self' ${v.args.VITE_SUPABASE_URL}` : "'self'";
    check(scope, `CSP connect-src is exactly ${wantConnect}`, connect === wantConnect, `${connect} (${envCsp})`);
    check(scope, 'nosniff, no-referrer, DENY framing, COOP', h.get('x-content-type-options') === 'nosniff' && h.get('referrer-policy') === 'no-referrer' && h.get('x-frame-options') === 'DENY' && h.get('cross-origin-opener-policy') === 'same-origin');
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
    const bundleHasKey = await Promise.all(files.filter((f) => f.endsWith('.js')).map(async (f) => (await (await get(f.replace(/^\/srv/, ''))).text()).includes('public-anon-key-for-tests')));
    if (v.name === 'sync') check(scope, 'the public anon key IS in the sync bundle (expected: it is public)', bundleHasKey.some(Boolean));
    else check(scope, 'guest bundle carries no sync key', !bundleHasKey.some(Boolean));

    await browserJourney(scope, base, v.name === 'sync');
  } finally {
    const logs = tryDocker(['logs', cname]);
    results.variants.at(-1).containerLogTail = `${logs.stdout}${logs.stderr}`.split('\n').slice(-5).join('\n');
    tryDocker(['rm', '-f', cname]);
  }
}

async function browserJourney(scope, base, syncBuild) {
  // Deployed, the app is served over HTTPS (Cloudflare) or loopback (compose binds 127.0.0.1), both
  // "potentially trustworthy" origins. The smoke run talks to the bridge IP over plain HTTP, so tell
  // Chromium to treat exactly that origin as secure; otherwise it (correctly) ignores COOP and logs it.
  const browser = await chromium.launch({ args: [`--unsafely-treat-insecure-origin-as-secure=${base}`] });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: 'America/Toronto', locale: 'en-GB' });
    const page = await ctx.newPage();
    const errors = [];
    const attempts = [];
    const foreign = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
    await page.addInitScript(() => {
      window.__csp = [];
      document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
    });
    const origin = new URL(base).host;
    await page.route('**/*', (route) => {
      const u = new URL(route.request().url());
      if (u.hostname === SYNC_HOST) { attempts.push(u.pathname); return route.abort('internetdisconnected'); }
      if (u.host !== origin) { foreign.push(u.href); return route.abort('blockedbyclient'); }
      return route.continue();
    });
    await page.clock.setFixedTime(new Date('2026-11-12T13:20:00Z'));
    await page.goto(`${base}/#2026-11-12`);
    await page.getByRole('heading', { level: 1, name: 'Thursday' }).waitFor();
    await page.getByTestId('start-day').getByText('Study day with gym', { exact: true }).click();
    await page.getByRole('button', { name: 'Start this day' }).click();
    await page.getByTestId('ribbon').waitFor();
    const gym = page.locator('.ribbon .block--anchor .block-hit').filter({ has: page.locator('.block-title', { hasText: /^Gym$/ }) });
    await gym.focus();
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowUp');
    const bar = page.locator('.bar');
    const preview = (await bar.textContent()) ?? '';
    check(scope, 'browser: moving Gym shows a preview delta', preview.includes('Gym 17:00 → 16:30'), preview.slice(0, 120));
    await bar.getByRole('button', { name: 'Keep change' }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="save-status"]')?.textContent?.includes('change 2'));
    await page.reload();
    await page.getByTestId('ribbon').waitFor();
    const gymText = (await gym.textContent()) ?? '';
    check(scope, 'browser: kept change survives reload (IndexedDB in the served origin)', gymText.includes('16:30–17:30'), gymText);
    const syncText = (await page.getByTestId('sync-status').textContent()) ?? '';
    if (syncBuild) {
      const ledger = page.locator('.ledger');
      await ledger.getByLabel('Email').fill('guest@example.test');
      await ledger.getByLabel('Password').fill('not-a-real-password');
      await ledger.getByRole('button', { name: 'Sign in', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('[data-testid="sync-status"]')?.getAttribute('data-state') === 'offline');
      check(scope, 'browser: sync is offered and the planner survives the API being unreachable', !syncText.includes('Sync is off'), syncText);
      check(scope, 'browser: CSP let the app reach the configured Supabase origin', attempts.length > 0, `${attempts.length} attempts`);
    } else {
      check(scope, 'browser: guest build says sync is off', syncText.includes('Sync is off in this build'), syncText);
      check(scope, 'browser: guest build never contacts a sync host', attempts.length === 0, attempts.join(','));
    }
    const csp = await page.evaluate(() => window.__csp);
    check(scope, 'browser: zero CSP violations', csp.length === 0, csp.join('; '));
    // Aborting the fixture sync host makes Chromium log failed-resource errors; those are the simulated outage, not app faults.
    const real = errors.filter((e) => !(syncBuild && /Failed to load resource|ERR_INTERNET_DISCONNECTED/.test(e)));
    check(scope, 'browser: zero page errors / console errors', real.length === 0, real.join(' | '));
    check(scope, 'browser: no third-party requests', foreign.length === 0, foreign.join(','));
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
