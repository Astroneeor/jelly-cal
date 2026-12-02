#!/usr/bin/env node
// Jellytime v2 container check (DEPLOY.md "Smoke test", deploy/SECURITY-HEADERS.md).
// Builds the real Dockerfile (or uses --image <tag>) and runs it the way the homelab does: read-only root fs,
// all caps dropped, no-new-privileges, a /tmp tmpfs, no published ports, no database (dummy env with random
// throwaway values; /readyz is expected to say 503). Then checks:
//   nonroot USER + uid, HEALTHCHECK present and healthy, /healthz, /readyz, the exact CSP and security headers,
//   cache headers, SPA fallback, JSON 404 under /api, no secret patterns / source maps / manifests in /app/dist.
// Usage: node scripts/container-smoke.mjs [--image <tag>] [--prefix <name>] [--keep-image]
// Containers/images are named <prefix>-* (default jellytime-smoke) and removed at the end, even on failure.
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, dflt) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : dflt; };
const PREFIX = arg('--prefix', 'jellytime-smoke');
const GIVEN_IMAGE = arg('--image', '');
const KEEP = process.argv.includes('--keep-image');
const TAG = GIVEN_IMAGE || `${PREFIX}:test`;
const CNAME = `${PREFIX}-run`;
const SITE_KEY = '1x00000000000000000000AA'; // Cloudflare's documented always-passes TEST site key (public)

const WANT_CSP = "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; style-src 'self'; img-src 'self' data: blob: https://lh3.googleusercontent.com; font-src 'self'; connect-src 'self'; frame-src https://challenges.cloudflare.com; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const WANT_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()',
};
const FORBIDDEN = [
  [/GOCSPX-[\w-]{10,}/, 'Google OAuth client secret'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key'],
  [/eyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/, 'JWT'],
  [/sb_secret_[\w-]+/, 'Supabase secret key'],
  [/service_role/i, 'service_role'],
  [/SUPABASE_SERVICE_ROLE_KEY|SUPABASE_JWT_SECRET|TOKEN_ENC_KEY|TURNSTILE_SECRET|GOOGLE_CLIENT_SECRET|DATABASE_URL/, 'server secret variable name'],
  [/googleapis\.com/, 'browser code referencing googleapis.com'],
];

const failures = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? ` -- ${String(detail).slice(0, 300)}` : ''}`);
  if (!ok) failures.push(name);
};
const docker = (args) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const tryDocker = (args) => spawnSync('docker', args, { encoding: 'utf8' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  tryDocker(['rm', '-f', CNAME]);
  if (!GIVEN_IMAGE) {
    const t0 = Date.now();
    const b = spawnSync('docker', ['build', '-q', '--build-arg', `VITE_TURNSTILE_SITE_KEY=${SITE_KEY}`, '-t', TAG, '.'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20 });
    check(`docker build (${Math.round((Date.now() - t0) / 1000)}s)`, b.status === 0, b.stderr.slice(-600));
    if (b.status !== 0) return;
  }
  const img = JSON.parse(docker(['image', 'inspect', TAG]))[0];
  console.log(`image ${TAG}: ${Math.round(img.Size / 1e6)} MB, user ${img.Config.User}`);
  check('image declares a nonroot USER', img.Config.User && !/^(0|root)(:|$)/.test(img.Config.User), img.Config.User);
  check('image has a HEALTHCHECK on /healthz', (img.Config.Healthcheck?.Test ?? []).join(' ').includes('/healthz'));
  check('no secret-looking env baked into the image', !(img.Config.Env || []).some((e) => /KEY|SECRET|PASSWORD|TOKEN|DATABASE/i.test(e.split('=')[0])), (img.Config.Env || []).map((e) => e.split('=')[0]).join(','));

  // Throwaway values, generated per run, pointing nowhere. They only let a strict env parser start the server.
  const env = {
    DATABASE_URL: 'postgres://smoke:smoke@127.0.0.1:1/smoke',
    GOTRUE_URL: 'http://127.0.0.1:1',
    SUPABASE_JWT_ISSUER: 'http://127.0.0.1:1/auth/v1',
    SUPABASE_JWT_SECRET: randomBytes(32).toString('hex'),
    SUPABASE_SERVICE_ROLE_KEY: randomBytes(32).toString('hex'),
    GOOGLE_CLIENT_ID: '000000000000-smokefixture.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: randomBytes(16).toString('hex'),
    TOKEN_ENC_KEY: randomBytes(32).toString('base64'),
    COOKIE_SECRET: randomBytes(32).toString('base64'),
    NODE_ENV: 'production',
    TURNSTILE_SECRET: randomBytes(16).toString('hex'),
    PUBLIC_ORIGIN: 'https://jelly.example.invalid',
  };
  const envArgs = Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
  docker(['run', '-d', '--name', CNAME, '--read-only', '--tmpfs', '/tmp:size=16m', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges:true', '--memory', '512m', '--pids-limit', '128', '--init', ...envArgs, TAG]);

  let health = '';
  for (let i = 0; i < 90; i++) {
    health = docker(['inspect', '-f', '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}} {{.State.Status}}', CNAME]);
    if (/^(healthy|unhealthy)|exited|dead/.test(health)) break;
    await sleep(500);
  }
  check('HEALTHCHECK healthy with read-only fs and no caps', health.startsWith('healthy'), `${health}\n${tryDocker(['logs', '--tail', '20', CNAME]).stderr}`);
  if (!health.startsWith('healthy')) return;
  const uid = docker(['exec', CNAME, 'id', '-u']);
  check('process runs as a nonroot uid', uid !== '0', `uid ${uid}`);
  check('no host ports published', docker(['port', CNAME]) === '');
  const writable = tryDocker(['exec', CNAME, 'sh', '-c', 'touch /app/x 2>/dev/null && echo yes || echo no']).stdout.trim();
  check('app files not writable', writable === 'no', writable);

  const ip = docker(['inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', CNAME]);
  const base = `http://${ip}:8080`;
  const get = (p, init) => fetch(base + p, { redirect: 'manual', ...init });

  const hz = await get('/healthz');
  check('/healthz 200', hz.status === 200, hz.status);
  const rz = await get('/readyz');
  check('/readyz 503 without a database (and does not crash)', rz.status === 503, rz.status);

  const home = await get('/');
  const html = await home.text();
  check('/ serves the SPA shell', home.status === 200 && /<div id="root">/.test(html), home.status);
  const csp = (home.headers.get('content-security-policy') ?? '').replace(/\s+/g, ' ').trim();
  check('CSP is exactly the SECURITY-HEADERS.md policy', csp === WANT_CSP, csp);
  for (const [h, v] of Object.entries(WANT_HEADERS)) check(`header ${h}`, home.headers.get(h) === v, home.headers.get(h));
  check('no Server / X-Powered-By header', !home.headers.get('server') && !home.headers.get('x-powered-by'), `${home.headers.get('server')} ${home.headers.get('x-powered-by')}`);
  check('shell Cache-Control no-cache', /no-cache/.test(home.headers.get('cache-control') ?? ''), home.headers.get('cache-control'));
  check('no inline <script> in index.html', ![...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)].some((m) => m[2].trim() !== ''));

  const deep = await get('/settings');
  check('SPA fallback for /settings', deep.status === 200 && /<div id="root">/.test(await deep.text()), deep.status);
  const priv = await get('/privacy');
  check('/privacy answers 200 (verification needs it public)', priv.status === 200, priv.status);
  const terms = await get('/terms');
  check('/terms answers 200', terms.status === 200, terms.status);
  const api404 = await get('/api/definitely-not-a-route');
  check('/api unknown route is not the SPA shell', api404.status !== 200 && !/<div id="root">/.test(await api404.text()), api404.status);
  check('/api responses are no-store + carry the CSP', /no-store/.test(api404.headers.get('cache-control') ?? '') && !!api404.headers.get('content-security-policy'), api404.headers.get('cache-control'));
  const me = await get('/api/me');
  check('/api/me without a token is 401', me.status === 401, me.status);
  const authz = await get('/auth/v1/authorize?provider=google');
  check('/auth/v1/authorize without the Turnstile pass is 403', authz.status === 403, authz.status);
  const adm = await get('/auth/v1/admin/users');
  check('/auth/v1/admin is not proxied (allowlist)', adm.status === 403 || adm.status === 404, adm.status);
  const rest = await get('/rest/v1/');
  check('/rest/v1 is not exposed', rest.status === 404 || rest.status === 403, rest.status);

  const assets = [...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]))];
  if (assets.length) {
    const a = await get(assets[0]);
    check('hashed assets cached immutable', a.status === 200 && /immutable/.test(a.headers.get('cache-control') ?? ''), a.headers.get('cache-control'));
  } else check('index.html references /assets/*', false);

  const files = docker(['exec', CNAME, 'find', '/app/dist', '-type', 'f']).split('\n').filter(Boolean);
  check('no source maps, env files or manifests in /app/dist', !files.some((f) => /\.map$|\.env|package(-lock)?\.json$/.test(f)), files.filter((f) => /\.map$|\.env|package/.test(f)).join(','));
  const hits = [];
  for (const f of files) {
    if (!/\.(js|css|html|json|txt|md|svg|webmanifest)$/.test(f)) continue;
    const body = docker(['exec', CNAME, 'cat', f]);
    for (const [re, label] of FORBIDDEN) if (re.test(body)) hits.push(`${f}: ${label}`);
  }
  check(`no secret patterns in ${files.length} shipped files`, hits.length === 0, hits.join('; '));
  const traversal = await get('/..%2f..%2fserver/package.json');
  check('no path traversal out of STATIC_DIR', !(await traversal.text()).includes('"dependencies"'), traversal.status);
}

try {
  await main();
} catch (e) {
  failures.push(`crash: ${e.message}`);
  console.error(e);
} finally {
  tryDocker(['rm', '-f', CNAME]);
  if (!GIVEN_IMAGE && !KEEP) tryDocker(['rmi', TAG]);
}
console.log(failures.length ? `\ncontainer smoke: FAIL (${failures.length})\n- ${failures.join('\n- ')}` : '\ncontainer smoke: PASS');
process.exit(failures.length ? 1 : 0);
