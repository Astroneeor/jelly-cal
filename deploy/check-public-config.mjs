// Build-time guard for the two PUBLIC values baked into the bundle (ADR-0007, DEPLOY.md).
// Fails the image build if the URL is not a plain http(s) origin (it is also placed in the CSP
// header), if only one of the pair is set, or if the "anon" key is really a service-role key.
// Prints nothing secret: never echoes the key.
const rawUrl = process.env.VITE_SUPABASE_URL ?? '';
const rawKey = process.env.VITE_SUPABASE_ANON_KEY ?? '';
const url = rawUrl.trim();
const key = rawKey.trim();
const fail = (msg) => { console.error(`public config refused: ${msg}`); process.exit(1); };

// Google OAuth client id (public by design; the client SECRET must never be here).
const gid = (process.env.VITE_GOOGLE_CLIENT_ID ?? '');
if (gid !== '') {
  if (gid !== gid.trim() || !/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/i.test(gid)) fail('VITE_GOOGLE_CLIENT_ID must look like 123456-abc.apps.googleusercontent.com (no spaces)');
  console.log('public config: Google client id present');
}

if (url === '' && key === '') { console.log('public config: guest-only build (sync off)'); process.exit(0); }
if (url === '' || key === '') fail('set both VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY, or neither');
// The raw value (not the trimmed one) also goes into the CSP header, so it must already be exact.
if (rawUrl !== url || rawKey !== key) fail('remove leading/trailing whitespace from the values');
const m = /^(https?):\/\/([A-Za-z0-9.-]+)(:\d{1,5})?$/.exec(url);
if (!m) fail('VITE_SUPABASE_URL must be a bare origin like https://<project>.supabase.co (no trailing slash, path, query, spaces or quotes)');
const loopback = m[2] === 'localhost' || m[2] === '127.0.0.1';
if (m[1] === 'http' && !loopback) fail('VITE_SUPABASE_URL must use https unless it is a loopback address');
if (/\s|["';]/.test(key)) fail('VITE_SUPABASE_ANON_KEY contains whitespace or quote characters');
if (/service_role|^sb_secret_/i.test(key)) fail('VITE_SUPABASE_ANON_KEY looks like a secret/service key; only the public anon/publishable key belongs in the browser');
const parts = key.split('.');
if (parts.length === 3) {
  try {
    const payload = JSON.parse(Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    if (payload && payload.role && payload.role !== 'anon') fail(`VITE_SUPABASE_ANON_KEY is a JWT with role "${payload.role}", not "anon"`);
  } catch { /* not a JWT payload; opaque publishable keys are fine */ }
}
console.log(`public config: sync build for ${m[1]}://${m[2]}${m[3] ?? ''}`);
