# ADR-0007: Ship a static app in a nonroot container; Supabase is the backend

## Status
Accepted as design (stage 02). Build and container are stage 06 work; nothing is deployed.

## Context
DEPLOYMENT asks for a Dockerfile with a nonroot runtime, health and readiness endpoints, placeholders-only `.env.example`, localhost binding and no production mutation. The audit noted a static Vite build has no health endpoint of its own.

## Decision
- The deliverable is the Vite build served by `nginxinc/nginx-unprivileged` (pinned by digest at build time), listening on 8080, bound to loopback in the compose file.
- `/healthz` returns 200 from nginx. `/readyz` returns 200 only if `index.html` is present. Neither claims anything about Supabase, which the browser talks to directly.
- Security headers in nginx: a CSP allowing `self` and the configured Supabase origin only, no inline script, `frame-ancestors 'none'`.
- Public config is baked at build (`VITE_*`). Changing keys means rebuilding; documented in DEPLOY.md.
- No Node server, no service-role key, no server-side secrets in this lane. If the Google adapter is enabled later it needs a server-side token exchange, which is a new ADR, not a frontend change.

## Consequences
- Small attack surface and nothing to keep running besides nginx.
- "Readiness" is honest but shallow. Sync health is shown in the app's own status line instead.
- Rate limiting and CORS allow-listing are Supabase and Cloudflare settings, delivered as documented configuration, unverified until someone applies them.

## Amendment (stage 06, 2026-11-13): Caddy instead of nginx
- The runtime image is `caddy:2-alpine` (v2.11.9, pinned by digest), not `nginxinc/nginx-unprivileged`. The Caddy image was already on the build host; the nginx one was not, and stage 06 does not pull new base images. Caddy runs as uid 10001 with `admin off`, `auto_https off`, `persist_config off`, its XDG dirs on `/tmp`, so the container works with a read-only root filesystem and all capabilities dropped (`scripts/container-smoke.mjs`).
- Endpoints and headers are as decided above. `/readyz` uses a `file` matcher on `/index.html` and returns 503 otherwise. `style-src` is `'self'` only: the smoke journey records zero CSP violations without `'unsafe-inline'`.
- The CSP `connect-src` origin comes from the same `VITE_SUPABASE_URL` build arg as the bundle (`JELLY_CSP_CONNECT`). `deploy/check-public-config.mjs` rejects a value that is not a bare http(s) origin, so it cannot inject directives, and refuses service-role keys.
