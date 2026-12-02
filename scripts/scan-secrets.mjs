#!/usr/bin/env node
// Release hygiene (v1 stage 06, extended for v2 server secrets). Scans (1) every git-tracked file, (2) every untracked-but-not-ignored
// file (what a careless `git add` would pick up), (3) the staged diff, and (4) dist/ if present,
// for secrets, credentials, env files and private material. Exits 1 on any hit.
// Rules are pattern-based: a pass means "no known secret shape", not a proof of absence.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 64 << 20 });
const RULES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key block'],
  [/eyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/, 'JWT (anon or service key)'],
  [/sb_secret_[\w-]{8,}/, 'Supabase secret key'],
  [/sb_publishable_[\w-]{8,}/, 'Supabase publishable key (public, but must not be committed for a real project)'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'AWS access key id'],
  [/\b(sk|rk)_(live|test)_[0-9a-zA-Z]{16,}/, 'Stripe-style secret'],
  [/\bsk-(ant-|proj-)?[A-Za-z0-9_-]{20,}/, 'API secret key'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}/, 'GitHub token'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/, 'Slack token'],
  [/AIza[0-9A-Za-z_-]{35}/, 'Google API key'],
  [/GOCSPX-[A-Za-z0-9_-]{20,}/, 'Google OAuth client secret'],
  [/postgres(ql)?:\/\/[^:\s'"]+:[^@\s'"<>]{3,}@(?!localhost|127\.0\.0\.1)/i, 'database URL with password'],
  // NAME=value as in an env file. Placeholders (<...>) and shell/compose references ($...) are fine.
  [/^\s*(export\s+)?(SUPABASE_SERVICE_ROLE_KEY|SERVICE_ROLE_KEY|SUPABASE_JWT_SECRET|JWT_SECRET|POSTGRES_PASSWORD|DATABASE_URL|TOKEN_ENC_KEY|TURNSTILE_SECRET|GOOGLE_CLIENT_SECRET|GOOGLE_SECRET|COOLIFY_TOKEN|CLOUDFLARE_API_TOKEN)\s*=\s*(?![<$])\S+/m, 'secret variable assigned a value'],
  [/0x4AAAAAAA[\w-]{20,}/, 'Cloudflare Turnstile key (site keys belong in build args, secrets in .env; neither in git)'],
];
// Deliberate fixtures that look like secrets but are not (documented where they are used).
const ALLOW = [
  { file: /^supabase\/tests\/|^scripts\/pgtest\.sh$/, text: /pgtest-throwaway|POSTGRES_PASSWORD=pgtest-throwaway/ },
];
const BAD_PATH = [/(^|\/)\.env(\..*)?$/, /\.(pem|key|p12|pfx|keystore)$/i, /(^|\/)id_(rsa|ed25519|ecdsa)$/, /(^|\/)\.overnight\//, /(^|\/)\.claude\//, /\.log$/, /(^|\/)(credentials|secrets?)\.(json|ya?ml|txt)$/i];
const isText = (buf) => !buf.subarray(0, 8000).includes(0);

const hits = [];
function scanText(label, text) {
  // Line by line, so an allow-listed fixture line never hides a real secret elsewhere in the file.
  const lines = text.split('\n');
  for (const [re, what] of RULES) {
    const bad = lines.some((line) => re.test(line) && !ALLOW.some((a) => a.file.test(label) && a.text.test(line)));
    if (bad) hits.push(`${label}: ${what}`);
  }
}
function scanFile(path, label = path) {
  if (BAD_PATH.some((re) => re.test(path)) && !/(^|\/)\.env\.example$/.test(path)) hits.push(`${label}: forbidden file type/location`);
  if (!existsSync(path) || !statSync(path).isFile()) return;
  if (statSync(path).size > 5e6) { hits.push(`${label}: file over 5 MB`); return; }
  const buf = readFileSync(path);
  if (isText(buf)) scanText(label, buf.toString('utf8'));
}

const tracked = git('ls-files', '-z').split('\0').filter(Boolean);
const untracked = git('ls-files', '-z', '--others', '--exclude-standard').split('\0').filter(Boolean);
for (const f of tracked) scanFile(f, `tracked ${f}`);
for (const f of untracked) scanFile(f, `untracked ${f}`);
const staged = git('diff', '--cached', '--name-only', '-z').split('\0').filter(Boolean);
for (const f of staged) if (BAD_PATH.some((re) => re.test(f)) && !f.endsWith('.env.example')) hits.push(`staged ${f}: forbidden file`);
scanText('staged diff', git('diff', '--cached', '--no-color', '-U0').split('\n').filter((l) => l.startsWith('+')).join('\n'));

// .env.example must hold placeholders only.
for (const line of readFileSync('.env.example', 'utf8').split('\n')) {
  const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
  if (m && m[2].trim() !== '' && !/^<.*>$/.test(m[2].trim()) && !/^\d+$/.test(m[2].trim())) hits.push(`.env.example: ${m[1]} has a non-placeholder value`);
}
// Built bundle, if present (the public anon key is expected only in sync builds; none is in dist/).
function walk(dir) { return readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p]; }); }
for (const d of ['dist', 'dist-sync']) if (existsSync(d)) for (const f of walk(d)) scanFile(f, f);

console.log(`scanned ${tracked.length} tracked, ${untracked.length} untracked, ${staged.length} staged files plus built bundles in dist/ and dist-sync/ when present`);
if (hits.length) { console.error(`SECRET SCAN FAILED (${hits.length}):\n${hits.join('\n')}`); process.exit(1); }
console.log('SECRET SCAN PASSED: no secret shapes, env files, logs, keys or overnight/claude state in git-visible files');
