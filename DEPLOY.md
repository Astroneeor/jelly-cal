# Jelly Timeline: deployment handoff (stage 06)

**Deployment state: not deployed.** Nothing has been deployed to Coolify, Cloudflare or Supabase. No tunnel, DNS record, Access app or Supabase project was created. Everything below was verified **on the build host only**. Each section says what was actually run.

## What ships

```
 browser ──HTTPS──▶ Cloudflare (Tunnel + Access) ──▶ Coolify proxy / 127.0.0.1:4185
                                                         │
                                         container: Caddy :8080, uid 10001, read-only fs
                                         serves the static Vite bundle (/srv)
                                         /healthz  /readyz
 browser ──HTTPS (only if keys were baked in)──▶ Supabase: Auth + PostgREST
                                                  Postgres + RLS + commit_schedule()
```

- **One stateless container.** It has no server-side secrets, no database connection and no volumes. All planner data lives in the browser's IndexedDB. Sync is opt-in: the browser talks to Supabase directly with the **public** anon key.
- **Key-optional, same source.** Build it with no args and you get a guest-only planner (sync off). Build it with the two public Supabase values and the same build offers sign-in. The values are baked in at **build** time (ADR-0007), so changing them means a rebuild. In Coolify that is a redeploy.
- Files: `Dockerfile`, `.dockerignore`, `deploy/Caddyfile`, `deploy/check-public-config.mjs`, `compose.yaml`, `deploy/cloudflare/*.example.*`, `supabase/migrations/`, `supabase/rollback/`, `.env.example`.

| Endpoint | Meaning |
|---|---|
| `GET /healthz` | 200 `ok`: the Caddy process answers (liveness). |
| `GET /readyz` | 200 `ready` if `/srv/index.html` exists, else 503 (readiness). Says nothing about Supabase; the app shows sync health in its own status line. |

Headers on every response: a CSP with `script-src 'self'` and `style-src 'self'` (no inline), `connect-src 'self'` plus the Supabase origin only for sync builds, and `frame-ancestors 'none'`. Also nosniff, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, COOP same-origin and a restrictive Permissions-Policy. No `Server` header. Hashed assets are cached immutable; the app shell is `no-cache`.

## 1. Build and run locally (verified)

```bash
docker build -t jelly-timeline .                    # guest-only
docker compose up -d --build                         # same, published on 127.0.0.1:${JELLY_PORT:-4185}
curl -fsS http://127.0.0.1:4185/healthz              # ok
docker compose down --rmi local
```

Both base images are pinned by digest: `node:22.23.4-alpine` for the build and `caddy:2-alpine` v2.11.9 for the runtime. The build runs `npm ci` from the lockfile, `tsc --noEmit` and `vite build`.

Checks that were run (logs in `.overnight/runner-evidence/06-*`):
- `node scripts/container-smoke.mjs` builds a local image and a Google image (a fixture public OAuth client id, never a real one). It runs each read-only, with all caps dropped, no-new-privileges and no published ports, then checks: nonroot uid; Docker HEALTHCHECK healthy; `/healthz` and `/readyz`; the exact calendar CSP (self plus the Google sign-in hosts, no inline script or eval, no framing) and headers including `COOP: same-origin-allow-popups`; SPA fallback; caching; no secret patterns in any served file; no sourcemaps or manifests. It also runs a headless-Chromium journey in each image: week grid, create an event, reload, the This / This and following / All events dialog on a repeating event, month view, the 12-hour setting in the editor, ICS export (a blob download under the CSP) and re-import, and a 390px phone layout, with zero page errors, console errors and CSP violations. In the Google image, Connect must request the sign-in script (the CSP allows it) and the app must keep working when Google is unreachable. The script also checks that the build guard refuses a malformed Google client id and a service-role key. Results: `docs/deploy/container-smoke-calendar.json`.
- `bash scripts/compose-smoke.sh` checks `compose.yaml` as shipped: the config is valid, the container comes up `--wait` healthy, it is bound to `127.0.0.1:4185` only, the root fs is read-only, and `/healthz`, `/readyz`, `/` and the CSP header respond. It then tears everything down.

## 2. Supabase (not done: needs your project)

Use a **new staging project**, never production tables.

1. **Back up first** if the project already holds data: `pg_dump --format=custom --no-owner "$STAGING_DB_URL" > jelly-pre-0001.dump`. Keep `STAGING_DB_URL` in your shell or a password manager, not in this repo.
2. Apply `supabase/migrations/0001_jelly_timeline.sql`, either in the SQL editor or with `psql "$STAGING_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/0001_jelly_timeline.sql`. It runs in one transaction. It must run as `postgres` (the default), because `commit_schedule` is SECURITY DEFINER and the migration aborts if its owner does not bypass RLS.
3. Auth settings: enable email/password sign-in. Set the **Site URL** and **redirect allow-list** to your staging hostname only. Keep email confirmation on, and keep the Auth rate limits at or below the defaults.
4. API settings: the exposed schema stays `public`. Only `authenticated` has grants. `anon` has none, and the migration revokes Supabase's default ALL first.
5. Copy the **Project URL** and the **anon / publishable** key. These two are the only values the app needs. Do **not** copy the service-role or secret key anywhere near this app; the image build refuses one. Paste the URL exactly as a bare origin, with no trailing slash or whitespace; the build refuses anything else, because the value also goes into the CSP header.
6. Verify it on the real project, which has not been done yet. Sign up two users in two browsers, create a day in each, and confirm that neither can see the other's day. Also confirm that a stale second tab gets a conflict choice, not an overwrite.

Already proven offline: `bash scripts/pgtest.sh` runs the migration, two-user RLS isolation, the privilege model and the rollback against a throwaway `postgres:16-alpine` container with a Supabase auth shim (`06-*-rls.log`). It is **not** a real Supabase project: PostgREST, Auth and the RPC over HTTP are untested.

**Rollback (destructive):** `supabase/rollback/0001_jelly_timeline.down.sql` drops the function, policies and **all six tables and their data**. Run it only after the backup in step 1. To restore: `pg_restore --clean --if-exists --no-owner -d "$STAGING_DB_URL" jelly-pre-0001.dump`. Browsers keep their own IndexedDB copies; users can also export JSON from the app.

**Backups afterwards:** the server holds only synced copies of days. Use Supabase's scheduled backups, or a nightly `pg_dump` of the six `public` tables. A restore is `pg_restore` of that dump. A client whose base no longer matches gets a conflict choice, never a silent overwrite.

## 3. Coolify (not done: version and topology unknown)

The Coolify sentinel container exists on this host, but the Coolify version, API access and free ports were **not** discovered, and no `COOLIFY_TOKEN` is present. Steps for a person:

1. New resource → Docker Compose (or Dockerfile), pointing at this repo and the branch `overnight/jelly-timeline`. Do not use main until it has been reviewed.
2. For a guest-only build, set no variables. For a sync build, set **build** variables `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` (public values from step 2). They must be build-time variables, not just runtime ones.
3. Port 8080. Health check path `/healthz`; set the readiness check to `/readyz` if your version supports it.
4. Coolify's proxy usually ignores the `ports:` entry in `compose.yaml`. If it complains, remove that line and attach a domain in Coolify instead. Keep `read_only`, `tmpfs`, `cap_drop` and `no-new-privileges`.
5. Deploy and smoke-test: `/healthz`, `/readyz`, load the app, start a day, reload.

**Rollback:** redeploy the previous image or commit in Coolify. The container is stateless, so rollback never touches user data. A schema rollback is separate (section 2) and destructive.

## 4. Cloudflare (not done: no token, no zone chosen)

- Tunnel: add the ingress rule from `deploy/cloudflare/cloudflared-ingress.example.yml` to an **existing** tunnel. Use a new staging hostname, never an existing production route.
- Protect the staging hostname with a Cloudflare Access application before sharing it (`deploy/cloudflare/access-policy.example.json`).
- TLS terminates at Cloudflare; the container speaks plain HTTP on loopback, so it sends no HSTS. Turn on HSTS in the Cloudflare zone (SSL/TLS → Edge Certificates) once the staging hostname is final. COOP only takes effect over HTTPS or loopback. That is why the smoke test marks its bridge-IP origin as trustworthy.
- Supabase CORS: Supabase's REST API answers browsers from any origin. The tenant boundary is RLS plus Auth's redirect allow-list (step 2.3), not CORS.

## 5. Not included, by design

- No server-side code, so there are no service keys, rate limiting or input validation server-side apart from what Postgres, RLS and `commit_schedule` enforce, and no per-user storage cap (open in QA.md).
- Google Calendar is a disabled adapter. Enabling it needs a server-side token exchange and a new ADR. ICS import/export works without it.
- There is no server-side delete path for synced days yet (QA.md "Deliberate behaviour changes").
