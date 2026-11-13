# Changelog

All work is on the branch `overnight/jelly-timeline`. Nothing is released or deployed.

## 0.0.1: overnight build (2026-11-12 to 2026-11-13)

### Stage 06: delivery
- Added a `Dockerfile` with a digest-pinned Node build and a digest-pinned Caddy runtime. The runtime runs as uid 10001, works with a read-only root fs and all caps dropped, and has a HEALTHCHECK.
- Added `/healthz` and `/readyz`, a strict CSP (no inline script or style) whose `connect-src` comes from the build's Supabase origin, and the security headers.
- Added `deploy/check-public-config.mjs`. The image build now refuses service-role JWTs, `sb_secret_` keys and non-origin URLs.
- Added `compose.yaml` (loopback, read-only, resource limits), examples for a Cloudflare tunnel and an Access app, and `DEPLOY.md` with Supabase/Coolify/Cloudflare steps, backup, restore and rollback.
- Added `scripts/container-smoke.mjs`, `scripts/compose-smoke.sh` and `scripts/scan-secrets.mjs`.
- Amended ADR-0007: Caddy instead of nginx, because Caddy was already on the host and nothing new was pulled.
- Added README, CHANGELOG and MORNING_REPORT. Documented the deploy variables in `.env.example`.

### Stage 05: polish
- Fixed 13 render and state defects seen in 40 real screenshots, with before/after evidence in `docs/polish/` and 8 new e2e guards. See POLISH.md.

### Stage 04: verify
- Four independent review rounds fixed solver (S*), state/sync (R*, Q*, RR4-*) and SQL privilege (P*) defects. Each fix has a failing-then-passing test. See QA.md.

### Stage 03: build
- Built the planner state, the day-ribbon app, IndexedDB persistence, opt-in Supabase sync, ICS/JSON adapters, the SQL migration with RLS, and the journeys.

### Stages 01–02: discover and design
- Host audit, capability inventory, failure matrix, ADRs 0001–0008, design tokens, the coded specimen and the invariant oracle.
