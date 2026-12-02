// Build-time guard for the PUBLIC values baked into the browser bundle (Dockerfile, web stage).
// v2 has one: VITE_TURNSTILE_SITE_KEY (Cloudflare Turnstile site key; public by design).
// Fails the build if it is malformed, or if any VITE_* variable is named like a secret: everything
// prefixed VITE_ ends up in the JavaScript every visitor downloads. Never echoes a value.
const fail = (msg) => { console.error(`public config refused: ${msg}`); process.exit(1); };

for (const name of Object.keys(process.env)) {
  if (name.startsWith('VITE_') && /SECRET|SERVICE|PASSWORD|PRIVATE|TOKEN_ENC|DATABASE|JWT/i.test(name)) {
    fail(`${name} looks like a secret; secrets are runtime env for the server, never VITE_ build values`);
  }
}

const raw = process.env.VITE_TURNSTILE_SITE_KEY ?? '';
if (raw === '') {
  console.log('public config: no Turnstile site key (sign-in page will show "not configured")');
  process.exit(0);
}
if (raw !== raw.trim()) fail('VITE_TURNSTILE_SITE_KEY has leading/trailing whitespace');
if (!/^[0-9A-Za-z_-]{10,100}$/.test(raw)) fail('VITE_TURNSTILE_SITE_KEY must be a Turnstile site key (letters, digits, - and _ only)');
console.log('public config: Turnstile site key present');
