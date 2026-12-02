# Jellytime v2: design

Status: agreed with the owner 2026-12-01 (approach A, server as a core component). Working name "Jellytime".

## Why

The v1 calendar works but looks bad, keeps Google in the browser (token drops hourly, weekly reconnect in Testing),
ignores the owner's existing to-do list, and has no real accounts. The owner wants a full redo: a pastel, fluid,
"jelly" design in light and dark that is good at every size; Google-only sign-in protected by Turnstile; live two-way
Google Calendar with a calendar picker; their existing Google Tasks read in as flexible "jelly" blocks; hosted on the
homelab (Supabase + Coolify). Other people will sign in later, so it is multi-user from day one and is built to pass
Google's OAuth verification (sensitive scopes), while working for the owner alone in Testing mode now.

## Goals

- Sign in with Google only, Turnstile enforced before the Google redirect. No email/password.
- Separate "Connect Google Calendar & Tasks" step (incremental consent) after login.
- Pick which Google calendars are shown/synced (all calendars in the list, including hidden ones).
- Two-way calendar sync held by the **server**: create/edit/move/resize/delete, recurring scopes, conflicts surfaced.
  Changes made in Google show up in seconds (push channels), with polling as a backstop.
- Read Google Tasks (pick task lists). Tasks become jelly blocks: user sets a duration; dated tasks settle on their
  date, undated ones wait in a tray to be dropped onto a day. App-native jelly tasks (quick capture "Write report 90m")
  still exist. Pinning a jelly block creates a real Google event.
- A completely new UI: pastel, fluid/jelly motion, light + dark, responsive 360 px → 1920 px, keyboard usable,
  reduced-motion alternative.
- Multi-user isolation at the database (RLS) and in every server query.
- Google verification readiness: homepage, /privacy, /terms (Limited Use disclosure), account + data deletion,
  scope justification notes, demo-video script.

## Non-goals (now)

- Writing back to Google Tasks (read-only scope `tasks.readonly`). Marking a task done in-app is local to Jellytime.
- Non-Google calendars, ICS subscription, CalDAV. (ICS/JSON export can stay if cheap.)
- Native mobile apps. Offline editing (offline = last-loaded data, read-only, clearly labelled).
- An LLM deciding the schedule. Placement stays the deterministic code in `src/cal/jelly.ts` / `src/domain`.

## Anti-goals (failure even if it "works")

- Another dark dashboard with flat boxes. If it doesn't feel soft, pastel and alive, it failed.
- Google tokens anywhere in the browser or in logs; refresh tokens unencrypted at rest.
- Silent overwrite of a Google event changed elsewhere.
- Expanding Google recurrence with our own RRULE code (we display what Google expands).
- Motion that makes the calendar harder to read, or ignores `prefers-reduced-motion`.

## Architecture (three main parts)

```
browser (React SPA)  ──HTTPS──▶  jelly.neeorlab.dev  (one origin, Cloudflare tunnel → Coolify Traefik)
                                   │
                                   ▼
                    Jellytime server (Node 22, TS, Hono) :8080
                    ├─ serves the built SPA + /privacy /terms
                    ├─ /api/*            app API (Bearer = Supabase access token)
                    ├─ /auth/v1/*        reverse proxy to GoTrue (path-allowlisted; /authorize gated by Turnstile)
                    ├─ Google OAuth code flow, encrypted refresh tokens, sync worker, push webhook
                    └─ Postgres (direct, pooled)
                                   │  docker network shared with the Supabase stack
                                   ▼
                    supabase-jelly (lean stack: db + auth + rest + envoy) on the homelab
```

### 1. Server (`server/`) — the core

- Node 22 + TypeScript + Hono; one process, port 8080; `/healthz` (liveness) and `/readyz` (DB reachable).
  Entry `server/src/main.ts`, built to `server/dist/main.js`; serves static files from `STATIC_DIR` (default `../dist`).
  May import shared pure modules from `src/cal` (`model.ts`, `dates.ts`, `jelly.ts`, …) — no React in the server.
- **Auth:** verifies the Supabase JWT on every `/api` call (GoTrue JWT secret / issuer from env). User id = `sub`.
- **DB access:** per request, a transaction that `set local role authenticated` and sets `request.jwt.claims`, so RLS
  applies to user tables. Server-only tables (tokens, channels, sync state) are not reachable by `authenticated`.
- **Turnstile gate:** `POST /api/turnstile` verifies a token with Cloudflare siteverify (secret in env) and sets a
  short-lived (10 min), single-use, signed, HttpOnly `__Host-` cookie. The `/auth/v1/authorize` proxy refuses (403)
  without it. Everything else under `/auth/v1/` passes only for an allowlist (`authorize`, `callback`, `token`, `user`,
  `logout`, `settings`). `/rest/v1` is not exposed publicly (the SPA uses `/api`).
- **Google connect:** `POST /api/google/connect` → `{url}` (state + PKCE bound to the user, stored server-side, 10 min).
  `GET /api/google/callback` exchanges the code (client secret in env), stores the refresh token AES-256-GCM encrypted
  (`TOKEN_ENC_KEY`), records granted scopes, redirects to `/settings?google=connected`. `POST /api/google/disconnect`
  revokes and deletes. Scopes: `https://www.googleapis.com/auth/calendar`, `https://www.googleapis.com/auth/tasks.readonly`
  (+ `openid email` to bind the Google account). Access tokens live in memory, refreshed on demand; `invalid_grant`
  marks the connection `needs_reconnect`.
- **Calendar sync:** calendarList (showHidden) → `calendars` rows; user picks `selected`. For selected calendars the
  server keeps a mirror of **expanded instances** for a rolling window (−60 days … +400 days):
  - change detection with `events.list` syncTokens (`singleEvents=false`, no time bounds) per calendar;
  - changed single events upserted; changed recurring masters → re-fetch that series' instances in the window
    (`events.instances` or windowed `singleEvents=true`); `410 Gone` → full resync of that calendar;
  - push: `events.watch` channel per selected calendar to `https://<host>/api/google/webhook`, token-verified,
    renewed before expiry; also `calendarList.watch`. Poll every 5 min as a backstop; window rolls daily.
  - writes go to Google first (etag `If-Match`), then the mirror; 412 → `conflict` error to the client with the
    current version. Recurring edit scopes: this / this-and-following / all (reuse `src/cal/series.ts` semantics).
- **Tasks sync:** tasklists + tasks (incl. due date, notes, completed, position) for selected lists, polled every
  5 min and on demand. Jelly metadata (duration, window, date override, pin) lives in Jellytime, keyed by task id.
- **Live updates:** `GET /api/stream` (SSE over fetch with Authorization header) pushes
  `{type:'events-changed', calendarId}`, `{type:'tasks-changed'}`, `{type:'google-status'}`.
- **Account deletion:** `DELETE /api/account` revokes Google, deletes all rows and the GoTrue user.
- Rate limits (per user + per IP via `CF-Connecting-IP`), structured logs without tokens or event contents.

### 2. Database (Supabase, lean per-app stack `supabase-jelly`)

New migration(s) in `supabase/migrations/` (the v1 tables can be dropped by a later migration; v2 does not use them).
Every user row has `owner_id uuid not null references auth.users on delete cascade` and RLS `owner_id = auth.uid()`.

- `profiles` (display name, avatar, created)
- `prefs` (one row per user: view, theme `light|dark|system`, week start, 12/24h, zone, extra zones, work hours,
  default calendar, jelly layer on/off, calendar colour overrides)
- `calendars` (google id, summary, colour, access role, primary, hidden-in-google, `selected`, sync status)
- `events` (mirror of expanded instances: google id, recurring id, calendar, title, start/end instant or all-day dates,
  tz, location, description, etag, html link, updated, status) — user-readable, server-written
- `task_lists` (`selected`), `tasks` (google task id, list, title, notes, due date, completed, position) — server-written
- `jelly_meta` (per google task: duration, window, date override, pin, done-in-app)
- `jelly_tasks` (app-native flexible tasks, same fields as `JellyTask`)
- server-only: `google_connections` (encrypted refresh token, iv, scopes, google email/sub, status),
  `sync_state` (per calendar sync token, window, last sync, errors), `watch_channels` (id, resource id, token, expiry),
  `oauth_states`, `turnstile_passes`
- Two-user RLS isolation tests (reuse `scripts/pgtest.sh` pattern with the auth shim).

### 3. Website (`src/`) — complete visual rebuild

- React 19 + Vite as today. All screens replaced: sign-in (Google + Turnstile), first-run connect, calendar
  (day / 3-day / week / month / agenda), event editor, jelly tray (Google Tasks + own tasks), calendar & task-list
  picker, settings, account (delete), offline/reconnect/error/empty/loading states, /privacy, /terms, a public
  homepage for logged-out visitors.
- Talks only to `/api` and `/auth/v1` (supabase-js for the session). Behind an `ApiClient` interface with a
  `MockApi` (in-memory, demo data, simulated latency/errors) used by dev mode, unit tests and Playwright.
- Placement of jelly blocks runs in the browser (live squish while dragging) using `src/cal/jelly.ts`.
- Last-loaded range cached in IndexedDB for offline viewing.

## API contract v1 (server ⇄ website)

All JSON. Errors: `{ "error": { "code": string, "message": string, "current"?: object } }` with codes
`unauthenticated` 401, `forbidden` 403, `not_found` 404, `conflict` 412, `rate_limited` 429,
`google_reconnect_required` 409, `google_not_connected` 409, `upstream` 502, `invalid` 400.

| Method & path | Body / query | Returns |
|---|---|---|
| `GET /api/me` | | `{ user:{id,email,name,avatarUrl}, google:{connected, email?, scopes:string[], status:'ok'\|'needs_reconnect'\|'none'} }` |
| `POST /api/turnstile` | `{token}` | `204` + cookie |
| `POST /api/google/connect` | `{returnTo?}` | `{url}` |
| `POST /api/google/disconnect` | | `204` |
| `GET /api/calendars` | | `CalendarDto[]` = `{id, name, color, colorOverride?, readOnly, primary, hiddenInGoogle, selected, sync:'idle'\|'syncing'\|'error'}` |
| `PATCH /api/calendars/:id` | `{selected?, colorOverride?}` | `CalendarDto` |
| `GET /api/events` | `?from=ISO&to=ISO` | `CalEvent[]` (shape of `src/cal/model.ts`, one per instance, `etag` added) |
| `POST /api/events` | `{calendarId,title,allDay,start,end,tz,location?,description?}` | `CalEvent` |
| `PATCH /api/events/:id` | `{patch:{…}, etag, scope?:'this'\|'following'\|'all'}` | `CalEvent` or `conflict` |
| `DELETE /api/events/:id` | `?scope=&etag=` | `204` |
| `GET /api/tasks` | | `{ lists:{id,title,selected}[], tasks:{id,listId,title,notes?,due?,completed,jelly:{durationMin,window?,date?,pinMin?,done}}[] }` |
| `PATCH /api/tasklists/:id` | `{selected}` | list |
| `PUT /api/tasks/:id/jelly` | `{durationMin?,window?,date?,pinMin?,done?}` | task |
| `GET/POST /api/jelly`, `PATCH/DELETE /api/jelly/:id` | `JellyTask` fields | `JellyTask` |
| `POST /api/jelly/:kind/:id/commit` | `{calendarId,start,end}` (`kind` = `task`\|`own`) | `CalEvent` (and the jelly item marked done) |
| `GET /api/prefs`, `PUT /api/prefs` | `Prefs` subset | `Prefs` |
| `GET /api/stream` | SSE | events listed above |
| `DELETE /api/account` | | `204` |

## Visual design (owner's references in `docs/references/jellytime/`)

References: neon jellyfish (deep blue, glowing pink/coral/cyan streaks, particle dots), abstract liquid blobs
(layered translucent gradients, bubbles), a cute flame character (concentric glows, rounded pill strokes), two jelly
cubes with faces (glossy highlights, lighter inner panel, specular dots). Take the *qualities*, not the artwork.

- **Pastel palette**, two themes from the same hues: mint (cube), peach/coral (flame), bubblegum pink, lavender,
  sky, butter. Light: cream/lilac paper, pastel fills, deep plum-navy ink. Dark: deep indigo-navy (jellyfish water),
  the same hues as soft glows on translucent "glass". AA contrast for all text; event text never relies on colour alone.
- **Jelly material:** events and jelly blocks are soft rounded shapes with a lighter inner panel and a small glossy
  highlight (cube refs). Jelly (flexible) blocks look and move squishier than fixed events, so the two read differently.
- **Fluid motion:** spring physics (squash & stretch) on drag/resize/drop; displaced jelly blocks ripple into their new
  gaps; view changes slide with a liquid ease; a few slow translucent blobs drift behind the glass panels (ref 2), very
  low contrast; the "now" line glows. A small original jelly-cube mascot for empty, loading and error states.
- **Reduced motion:** no wobble/drift; position changes become short crossfades.
- **Responsive:** phone (360–480) single day + 3-day swipe, bottom tab bar, jelly tray as a bottom sheet; tablet
  (768–1024) 3-day/week with collapsible rail; desktop (≥1200) week + sidebar. Verified by screenshots at 360, 390,
  768, 1024, 1440, 1920 in both themes.
- Self-hosted fonts (CSP stays `'self'`): a rounded display face for headings + a readable sans for body; mono for times.

## Deployment (homelab)

- `supabase-jelly` created with `~/docker-stacks/scripts/new-supabase.sh jelly https://jelly.neeorlab.dev`.
  GoTrue: Google enabled, email signup disabled, `SITE_URL=https://jelly.neeorlab.dev`,
  `API_EXTERNAL_URL=https://jelly.neeorlab.dev` (GoTrue reached through the app's `/auth/v1` proxy, so the Google
  redirect URI is `https://jelly.neeorlab.dev/auth/v1/callback`), rate-limit header `CF-Connecting-IP`.
- The app container joins an external docker network shared with the stack's envoy and db. Deployed through Coolify
  (Docker Compose resource) if an API path is available; otherwise a `~/docker-stacks/stacks/jelly` stack routed by
  Coolify's Traefik. `*.neeorlab.dev` already reaches Coolify Traefik through the Cloudflare tunnel.
- Secrets (server env only): `DATABASE_URL`, `SUPABASE_JWT_SECRET`, `GOTRUE_URL`, `GOOGLE_CLIENT_ID`,
  `GOOGLE_CLIENT_SECRET`, `TOKEN_ENC_KEY`, `TURNSTILE_SECRET`, `PUBLIC_ORIGIN`. Public build values:
  `VITE_TURNSTILE_SITE_KEY`. Nothing secret in git or in the bundle.
- **Owner-only steps:** Google Cloud OAuth client (web; origin + two redirect URIs; Calendar + Tasks APIs enabled;
  consent screen scopes; test users), Cloudflare Turnstile widget for `jelly.neeorlab.dev`, Search Console domain
  verification at review time.

## Work split

Three parallel builders on branch `jellytime/v2`, each in its own worktree, then one integrator:

1. **server** — `server/`, `supabase/migrations/0002_*`, server + RLS tests, fake Google API for tests.
2. **web** — design system + full UI rebuild in `src/`, `ApiClient` + `MockApi`, Playwright screenshots at all sizes.
3. **infra** — `supabase-jelly` stack, Dockerfile (web + server), compose/Coolify/Traefik config, `/privacy` `/terms`
   copy, `docs/GOOGLE-SETUP.md`, `docs/GOOGLE-VERIFICATION.md`, `DEPLOY.md`.

## Left to the builders

Library choices inside these bounds, file layout under `server/` and `src/`, exact colours/fonts within the brief,
animation implementation (CSS + a small spring helper preferred over heavy libraries), test structure.
