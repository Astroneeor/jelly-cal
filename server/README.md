# Jellytime server

Node 22 + TypeScript + Hono. One process on `PORT` (8080): serves the built SPA, the app API (`/api/*`, contract v1 in
`docs/superpowers/specs/2026-12-01-jellytime-v2-design.md`), a path-allowlisted GoTrue proxy (`/auth/v1/*`), the
Google OAuth connect flow, the Google Calendar/Tasks sync worker and live updates over SSE.

## Run

```bash
cd server
npm ci
npm run build            # esbuild → dist/main.js (bundles the shared ../src/cal modules; deps stay external)
node dist/main.js        # reads the environment below; STATIC_DIR defaults to ../dist
```

Dev without Turnstile: `TURNSTILE_DISABLED=1` (refused when `NODE_ENV=production`). `WORKER_DISABLED=1` turns off the
poller (API writes and webhooks still work).

## Test

```bash
cd server
npm test                 # unit + API tests (Vitest, in-memory store, in-memory fake Google over fetch); no Docker
npm run typecheck
npm run test:pg          # = bash ../scripts/pgtest-v2.sh (needs Docker and a local postgres:16-alpine image)
PGTEST_IMAGE=supabase/postgres:17.6.1.136 bash ../scripts/pgtest-v2.sh   # same on the real Supabase image
```

`scripts/pgtest-v2.sh` starts one throwaway container `jt2-server-pgtest-<pid>` (never pulls, tmpfs, port on
127.0.0.1 only, removed on exit) and runs: hostile default privileges → migration 0002 twice (idempotent) →
`supabase/tests/v2/10_rls.sql` (two-user RLS isolation, column grants, server-only tables, anon/service_role,
cascade on user delete) → rollback (asserts nothing is left) → re-apply → `server/test/*.pg.test.ts` (the app and sync
worker on the real `PgStore`, connected as `jellytime_server`).

## Environment

Secrets live only in the server environment. Nothing here is ever logged.

| Variable | Required | Meaning |
|---|---|---|
| `DATABASE_URL` | yes | Postgres URL, connecting as the `jellytime_server` role (see below). |
| `GOTRUE_URL` | yes | GoTrue reached directly, e.g. `http://supabase-jelly-auth:9999` (no `/auth/v1`, no apikey). Target of the `/auth/v1` proxy, the JWKS and the admin API. |
| `SUPABASE_JWT_ISSUER` | no | Expected `iss` of access tokens. Default `${PUBLIC_ORIGIN}/auth/v1`. |
| `SUPABASE_JWKS_URL` | no | Default `${GOTRUE_URL}/.well-known/jwks.json`. User tokens are ES256 (RS256 also accepted); HS256 is never accepted. |
| `SUPABASE_SERVICE_ROLE_KEY` | for account deletion | Used only for `DELETE ${GOTRUE_URL}/admin/users/:id`. Without it `DELETE /api/account` deletes all data and then answers 502. |
| `PUBLIC_ORIGIN` | yes | e.g. `https://jelly.neeorlab.dev`. Google redirect URI is `${PUBLIC_ORIGIN}/api/google/callback`; push channels deliver to `${PUBLIC_ORIGIN}/api/google/webhook` (only when https). Must be https in production. |
| `GOOGLE_CLIENT_ID` | yes | OAuth web client. |
| `GOOGLE_CLIENT_SECRET` | yes | OAuth web client secret. |
| `TOKEN_ENC_KEY` | yes | 32 random bytes, base64 (`openssl rand -base64 32`). AES-256-GCM key for Google refresh tokens. |
| `COOKIE_SECRET` | yes | 32 random bytes, base64, different from `TOKEN_ENC_KEY`. HMAC key for the Turnstile pass cookie. |
| `TURNSTILE_SECRET` | yes (unless disabled) | Cloudflare Turnstile secret for siteverify. |
| `TURNSTILE_DISABLED` | no | `1` skips siteverify in dev; the server refuses to start with it when `NODE_ENV=production`. |
| `NODE_ENV` | no | `production` in the container. |
| `PORT` | no | Default `8080`. |
| `STATIC_DIR` | no | Built SPA, default `../dist`. |
| `CLIENT_IP_HEADER` | no | Default `cf-connecting-ip`; fallback is the socket address. |
| `WORKER_DISABLED` | no | `1` disables the 5-minute poller and channel renewal. |
| `LOG_LEVEL` | no | `debug` \| `info` (default) \| `warn` \| `error`. |

## Database role

Migration `supabase/migrations/0002_jellytime_v2.sql` creates the role `jellytime_server` as `NOLOGIN NOINHERIT`
(member of `authenticated`, so it can `set local role authenticated`). The operator enables it once:

```sql
alter role jellytime_server with login password '<generated>';
```

and sets `DATABASE_URL=postgres://jellytime_server:<generated>@<db-host>:5432/postgres`. The role owns nothing, has no
BYPASSRLS, and reaches tables only through explicit `to jellytime_server` policies and grants. Rollback:
`supabase/rollback/0002_jellytime_v2.down.sql` (drops both schemas and the role; destroys v2 data).

## Architecture

```
src/main.ts            wiring, graceful shutdown
src/app.ts             Hono routes (contract v1), security headers, auth middleware, rate limits, SSE, static
src/config.ts          env parsing/validation
src/auth/jwt.ts        ES256/RS256 verification via cached JWKS (refetch on unknown kid, throttled)
src/auth/turnstile.ts  siteverify + single-use signed __Host-jt_ts pass (10 min, stored hashed)
src/http/proxy.ts      raw-path traversal check, /auth/v1 allowlist (authorize, callback, token, user, logout, settings), forwarding
src/google/client.ts   Calendar v3 / Tasks v1 / OAuth over fetch (401 → refresh once, 429/5xx backoff)
src/google/connection.ts  OAuth code flow (state + PKCE + browser-binding cookie, server-side, 10 min), encrypted refresh tokens
src/google/mapping.ts  Google ⇄ mirror rows ⇄ DTOs; opaque URL-safe ids
src/sync/calendar.ts   mirror of expanded instances, syncTokens, 410 resync, series re-fetch, daily window roll
src/sync/tasks.ts      task lists + tasks of selected lists
src/sync/watch.ts      events.watch / calendarList.watch channels, token-verified webhook, renewal
src/sync/worker.ts     per-user serialised jobs, debounced kicks, 5-minute poll
src/services/events.ts writes: Google first with If-Match, then mirror; 412 → conflict(current); this/following/all
src/db/pg.ts|mem.ts    Store: UserTx (role authenticated + claims → RLS) and ServerTx (server role, owner-filtered)
```

- **Database access.** Every user request runs in one transaction that does `set local role authenticated` and sets
  `request.jwt.claims` (and `request.jwt.claim.sub`), so RLS and the table/column grants decide what it can touch.
  The sync worker, OAuth and the mirror writes use `ServerTx` (the server role), always filtered by owner id.
- **Schemas.** User tables in `jellytime`, server-only tables (`google_connections`, `sync_state`, `watch_channels`,
  `oauth_states`, `turnstile_passes`) in `jellytime_private`, which `anon`/`authenticated`/`service_role` cannot use.
  Separate schemas keep v2 clear of the v1 tables in `public` (which also has `profiles` and `tasks`).
- **Google scopes** (`SCOPES` in `src/google/types.ts`): `openid`, `email`, `calendar.events`,
  `calendar.calendarlist.readonly`, `tasks.readonly`. Nothing needs the full `auth/calendar` scope: events
  list/get/insert/patch/delete/move/instances/watch are `calendar.events`, calendarList list/watch are
  `calendar.calendarlist.readonly`. Sync runs only for the scopes the user actually granted.
- **Calendar mirror.** For selected calendars: expanded instances in −60 … +400 days. Changes: `events.list` with
  syncToken (`singleEvents=false`, no bounds); recurring masters → `events.instances` in the window; `410` → full
  resync; daily window roll. Never expands RRULEs itself (the only RRULE code used is v1's COUNT/UNTIL split for
  "this and following").
- **Privacy.** Disconnect revokes the grant and deletes the token, calendars, events, task lists, tasks, jelly meta,
  sync state and channels. Deselecting a calendar or task list deletes its mirrored rows immediately and stops its
  channel. Account deletion revokes Google, deletes every row, then deletes the GoTrue user. Logs carry ids, routes
  (without query strings), statuses and timings only; a redaction layer masks anything token-like.
- **Live updates.** `GET /api/stream` (Authorization header; SSE over fetch). Messages are `data:` lines:
  `{"type":"events-changed","calendarId":"gc_…"}`, `{"type":"tasks-changed"}`, `{"type":"google-status"}`.
  Heartbeats are SSE comments every 25 s. The stream ends when the access token expires; reconnect with a fresh one.

## API notes for the web client

- Ids are opaque and URL-safe: calendars `gc_<base64url>`, events `ge_<base64url>`; task and task-list ids are
  Google's. `CalEvent.googleId` / `recurringEventId` carry raw Google ids.
- `PATCH /api/events/:id` needs `etag`; `DELETE /api/events/:id` needs `?etag=` (no silent overwrites).
  `scope` defaults to `this`. `patch.calendarId` moves the event (a whole series for a recurring one).
- `POST /api/events` additionally accepts `recurrence` (the `RecurrenceRule` of `src/cal/model.ts`).
- `POST` creating resources answers `201`. A server bug answers `500 {error:{code:"internal"}}`.
- Jelly tasks without a date (tray) omit `date`. Google tasks default to `durationMin: 30`.
- `GET /api/tasks` also triggers a background Tasks refresh when the last one is older than a minute.
- After `/api/google/callback` the browser lands on `<returnTo>?google=connected`, or
  `/settings?google=error&reason=denied|expired|browser|upstream|invalid|google`.
