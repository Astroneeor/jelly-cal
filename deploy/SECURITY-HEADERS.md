# Jellytime v2: HTTP security headers (spec for the server)

Caddy is gone: the Node/Hono server serves the SPA and sets every header itself. This file is the contract.
`scripts/container-smoke.mjs` checks a built image against it, so change both together.

Context: the browser only ever talks to `https://jelly.neeorlab.dev` (SPA, `/api/*`, `/api/stream` SSE,
`/auth/v1/*` proxy). Turnstile is the only third-party script. Google sign-in and Google Calendar connect
are **top-level redirects** (`/auth/v1/authorize` → accounts.google.com, `/api/google/connect` → `{url}` →
`location.assign`), never popups, iframes, fetches or forms to Google. The browser never calls googleapis.com.

## 1. Every response (SPA, API, errors, 404s)

| Header | Value |
|---|---|
| `Content-Security-Policy` | see section 2 (exact string) |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `X-Frame-Options` | `DENY` |
| `Cross-Origin-Opener-Policy` | `same-origin` |
| `Cross-Origin-Resource-Policy` | `same-origin` |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()` |
| `Strict-Transport-Security` | `max-age=31536000` (only when `PUBLIC_ORIGIN` starts with `https://`) |
| `Server` / `X-Powered-By` | absent |

`Referrer-Policy` is `strict-origin-when-cross-origin`, not `no-referrer`: cross-origin requests (the Turnstile
iframe, the Google redirect) then carry only `https://jelly.neeorlab.dev/`, never a path, and Turnstile's
hostname check has the origin it needs.

## 2. Content-Security-Policy (one line in the header)

```
default-src 'self'; script-src 'self' https://challenges.cloudflare.com; style-src 'self'; img-src 'self' data: blob: https://lh3.googleusercontent.com; font-src 'self'; connect-src 'self'; frame-src https://challenges.cloudflare.com; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'
```

Why each part:

- `script-src 'self' https://challenges.cloudflare.com`: our bundle plus Turnstile's `api.js`. No `'unsafe-inline'`,
  no `'unsafe-eval'`, no inline `<script>` in `index.html`. (Cloudflare's CSP reference:
  https://developers.cloudflare.com/turnstile/reference/content-security-policy/ requires exactly `script-src` and
  `frame-src https://challenges.cloudflare.com`; `connect-src` is not needed for a normal widget.)
- `frame-src https://challenges.cloudflare.com`: the Turnstile widget iframe. Nothing else may be framed.
- `style-src 'self'`: self-hosted CSS only. React `style={{…}}` props and spring animations write through the CSSOM
  (`el.style.x = …`), which CSP allows. Avoid `style="…"` in static HTML and `setAttribute('style', …)`, which it
  blocks. If the web build truly needs inline styles, add `'unsafe-inline'` to `style-src` only, never to `script-src`.
- `img-src … https://lh3.googleusercontent.com`: Google profile pictures (`avatarUrl` from `/api/me`). If the server
  proxies avatars instead, drop that host.
- `font-src 'self'`: fonts are self-hosted (spec: "CSP stays 'self'").
- `connect-src 'self'`: `/api/*`, `/api/stream` (SSE over fetch) and `/auth/v1/*` (supabase-js) are all same-origin.
  **No googleapis.com, no accounts.google.com, no Supabase hostname.** supabase-js must be created with
  `createClient(location.origin, <anon key>)` so its auth calls go to `/auth/v1` on our origin.
- `form-action 'self'`: Google is reached by navigation, not by a form. If a `<form>` ever posts to
  `/auth/v1/authorize`, Chrome applies `form-action` to the redirect chain, and `https://accounts.google.com` would
  have to be added here. Don't do that: use `location.assign`.
- `worker-src 'self'`, `manifest-src 'self'`: only needed if the SPA ships a service worker / manifest; harmless otherwise.
- `object-src 'none'; base-uri 'none'; frame-ancestors 'none'`: standard lock-down.

`accounts.google.com` is deliberately **absent**: no Google script, frame, fetch or popup runs in our page.

## 3. Caching

| Path | `Cache-Control` |
|---|---|
| `/assets/*` (content-hashed) | `public, max-age=31536000, immutable` |
| `/`, `/index.html`, SPA fallback, `/privacy`, `/terms`, `sw.js`, manifest | `no-cache` |
| `/api/*`, `/auth/v1/*`, `/healthz`, `/readyz` | `no-store` |
| `/api/stream` | `no-store`, plus `Content-Type: text/event-stream`, `X-Accel-Buffering: no`, no compression |

## 4. Other server rules that the deployment relies on

- `/healthz`: 200 `ok` when the process is up (no DB call). Docker HEALTHCHECK and Traefik use it.
  `/readyz`: 200 `ready` when Postgres answers, else 503.
- SPA fallback: unknown non-`/api`, non-`/auth` GET paths serve `index.html` (200). Unknown `/api/*` → JSON 404.
- Never serve source maps, `.env*`, `package*.json` or anything outside `STATIC_DIR`.
- `X-Robots-Tag: noindex` on `/api/*` and `/auth/v1/*`. The homepage, `/privacy` and `/terms` stay indexable
  (Google verification needs them public).
- Client IP = `CF-Connecting-IP` (set by Cloudflare on every request through the tunnel). Use it for rate limits and
  forward it unchanged to GoTrue (`GOTRUE_RATE_LIMIT_HEADER=CF-Connecting-IP` in supabase-jelly). Requests without it
  (direct LAN/docker access) fall back to the socket address. The container publishes no public port, so the
  header can't be forged from outside the tunnel.
- `/auth/v1` proxy: talks to `GOTRUE_URL` (`http://supabase-jelly-auth:9999`, GoTrue directly, so no `apikey` is
  needed; strip the `/auth/v1` prefix). GoTrue builds its links from `API_EXTERNAL_URL`
  (`https://jelly.neeorlab.dev`), so the `Host` header doesn't matter. Don't forward the Turnstile cookie upstream.
  Pass GoTrue's `Location` and `Set-Cookie` headers back unchanged (the Google round trip uses them).
- Cookies the server sets: `__Host-` prefix, `Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/`. In dev on
  `http://localhost:5291` browsers accept `Secure` cookies on localhost.
- Response compression: the server may gzip static files. It must not compress or buffer `text/event-stream`.
  (The homelab Traefik route deliberately has no compress middleware.)
