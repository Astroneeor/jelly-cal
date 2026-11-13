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
