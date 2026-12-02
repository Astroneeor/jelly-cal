# Jellytime v2: deployment (homelab)

**State on 2026-12-01:** the database stack `supabase-jelly` is **running** on the homelab. The app stack is
**prepared but not started** (`~/docker-stacks/disabled/jelly/`, waiting for the app code). Google and Turnstile
need the owner (docs/GOOGLE-SETUP.md). Nothing in Cloudflare or DNS needs to change.

## What runs where

```
browser ──HTTPS──▶ Cloudflare (tunnel "neeorlab": *.neeorlab.dev → localhost:8088)
                     │
                     ▼
              coolify-proxy (Traefik v3, docker provider) ── Host(`jelly.neeorlab.dev`) ──┐
                                                                                         ▼
                                   container `jellytime` (Node 22, uid 1000, read-only fs) :8080
                                   SPA + /privacy /terms, /api/*, /auth/v1/* proxy, sync worker
                                     │ networks: coolify (ingress) + jelly-net (data)
                                     ▼
          supabase-jelly (lean: db + auth + rest + envoy), ~/docker-stacks/stacks/supabase-jelly
          supabase-jelly-db:5432    supabase-jelly-auth:9999    supabase-jelly-envoy:8000 (127.0.0.1:8015)
```

- **One public origin.** GoTrue has no tunnel hostname of its own. The browser reaches it only through the app's
  `/auth/v1` proxy, so `API_EXTERNAL_URL=https://jelly.neeorlab.dev` and Google's redirect URI is
  `https://jelly.neeorlab.dev/auth/v1/callback`. (`new-supabase.sh` prints a "Cloudflare tunnel: hostname … → 8015"
  hint. **Ignore it** for Jellytime.)
- **Ports:** nothing is published on the LAN. The gateway is on `127.0.0.1:8015` (for admin and checks only); the
  app publishes no port in the homelab stack.
- **Heal timer:** `up-all.sh` runs `docker compose up -d --remove-orphans` in every `stacks/*` folder every
  30 minutes. `supabase-jelly` is safe with that (profiles keep unused services off; verified idempotent). The app
  stack sits in `disabled/` until it can run, so the timer can't try to build or start it early.
- **Backups:** `scripts/backup-supabase.sh` (nightly, 14 days) picks up every `supabase-*-db`, including
  `supabase-jelly-db`, automatically.
- **Watchtower** ignores the four `supabase-jelly-*` containers (added by `new-supabase.sh`) and the `jellytime`
  container (label).

## supabase-jelly (done)

Created with `~/docker-stacks/scripts/new-supabase.sh jelly https://jelly.neeorlab.dev jelly.neeorlab.dev`, then
adjusted like supabase-habitgame (backups next to each file: `*.bak-pre-jelly-config`):

| Setting | Value |
|---|---|
| Stack / project | `~/docker-stacks/stacks/supabase-jelly`, `supabase-jelly`, data in `/mnt/storage/data/supabase-jelly` |
| Gateway | `127.0.0.1:8015` |
| `SITE_URL` / `API_EXTERNAL_URL` | `https://jelly.neeorlab.dev` |
| `GOTRUE_JWT_ISSUER` | `https://jelly.neeorlab.dev/auth/v1` |
| Access-token signing | **ES256** (`JWT_KEYS`), JWKS at `http://supabase-jelly-auth:9999/.well-known/jwks.json`; aud `authenticated` |
| `ADDITIONAL_REDIRECT_URLS` | `https://jelly.neeorlab.dev/**,http://localhost:5291/**` |
| Email / phone signup | off (`ENABLE_EMAIL_SIGNUP=false`, `ENABLE_EMAIL_AUTOCONFIRM=false`, phone off), anonymous off |
| Google | `GOOGLE_ENABLED=true`, client id/secret **blank** until the owner fills them (GoTrue starts fine; `/authorize` answers 400 until then) |
| Captcha | off in GoTrue: the app server enforces Turnstile before `/authorize` |
| Rate-limit key | `GOTRUE_RATE_LIMIT_HEADER=CF-Connecting-IP` |
| Network | `jelly-net` (owned by this stack): envoy, auth and db attached; rest stays internal |

Useful commands:

```bash
cd ~/docker-stacks/stacks/supabase-jelly
docker compose ps                                   # 4 containers, all (healthy)
docker compose up -d auth                           # after editing .env (Google values)
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8015/auth/v1/health -H "apikey: $(grep ^ANON_KEY= .env | cut -d= -f2-)"   # 200
docker exec -it supabase-jelly-db psql -U postgres  # SQL shell
```

## Image layout (contract between the lanes)

`Dockerfile` (multi-stage, `node:22.23.5-alpine` pinned by digest):

1. **web**: `npm ci` at the repo root, `vite build` → `/app/dist`. Build arg `VITE_TURNSTILE_SITE_KEY` (public), checked
   by `deploy/check-public-config.mjs`, which also refuses any secret-named `VITE_*` variable.
2. **server**: in `server/`: `npm ci`, `npm run build` must write **`server/dist/main.js`** (bundle any `../src/cal`
   imports, because only `server/dist` and production `node_modules` reach the runtime), then `npm prune --omit=dev`.
   Needs `server/package.json` **and** `server/package-lock.json`.
3. **runtime**: `/app/dist`, `/app/server/{package.json,node_modules,dist}`; `USER node`; `PORT=8080`,
   `STATIC_DIR=/app/dist`, `NODE_ENV=production`; `CMD node server/dist/main.js`; `HEALTHCHECK` = `GET /healthz`.
   Files are root-owned (read-only to the app). Runs with `read_only: true`, a 16 MB `/tmp` tmpfs, `cap_drop: ALL`,
   `no-new-privileges`, `init: true`.

The server sets all security headers itself: **deploy/SECURITY-HEADERS.md** is the spec. In short:
CSP `default-src 'self'; script-src 'self' https://challenges.cloudflare.com; style-src 'self'; img-src 'self' data:
blob: https://lh3.googleusercontent.com; font-src 'self'; connect-src 'self'; frame-src https://challenges.cloudflare.com;
worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
plus `nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, COOP/CORP `same-origin`,
a restrictive `Permissions-Policy`, HSTS on https, and no `Server` header. No Google host appears in the CSP:
the browser reaches Google only by top-level redirects.

## Environment

`.env.example` lists every variable. Server-only: `DATABASE_URL`, `GOTRUE_URL`, `SUPABASE_JWT_ISSUER`,
`SUPABASE_JWT_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `TOKEN_ENC_KEY`,
`TURNSTILE_SECRET`, `PUBLIC_ORIGIN`. Build arg: `VITE_TURNSTILE_SITE_KEY`.

On the homelab the filled file is **`~/docker-stacks/disabled/jelly/.env`** (chmod 600, moves with the folder).
It was generated from `supabase-jelly/.env` and already holds `DATABASE_URL` (`postgres` role at
`supabase-jelly-db:5432`), `GOTRUE_URL=http://supabase-jelly-auth:9999`, the issuer, `SUPABASE_JWT_SECRET`,
`SUPABASE_SERVICE_ROLE_KEY`, a freshly generated `TOKEN_ENC_KEY` (32 random bytes, base64),
`PUBLIC_ORIGIN=https://jelly.neeorlab.dev` and `JELLY_SRC` (the checkout to build from). Still blank: the two Google
values and the two Turnstile values. **Back up `TOKEN_ENC_KEY` somewhere outside the server**: without it every
stored Google connection becomes unreadable (users would have to reconnect).

## Routing: two options, B recommended

**A. Coolify resource.** Not possible to automate: Coolify 4.5.0 has no API token on this machine (the API answers
401), and minting one through Coolify's database is off-limits. By hand it also needs a git source: the repo has no
remote, and Coolify's GitHub-App flow needs a pushed repository. If you push the repo later: New Resource → your
repo/branch → Build pack **Docker Compose** (`compose.yaml`) or **Dockerfile**; port 8080; domain
`http://jelly.neeorlab.dev` (http: Cloudflare does TLS); health check `/healthz`; add every `.env.example`
variable as a runtime secret and `VITE_TURNSTILE_SITE_KEY` as a **build** variable; under Network, add the
external network `jelly-net` (or use "Connect to predefined network"); remove the `ports:` line.

**B. docker-stacks stack routed by Coolify's Traefik (recommended).** `deploy/homelab/compose.yaml`, installed at
`~/docker-stacks/disabled/jelly/compose.yaml`. The container joins the `coolify` network with Traefik labels
(`Host(\`jelly.neeorlab.dev\`)` on the `http` entrypoint, port 8080, the same shape Coolify generates for
habits.neeorlab.dev) and `jelly-net` for the database. Why B:
- it works today: no API token, no sudo, no GitHub repo, no Cloudflare or DNS change;
- it builds from the local checkout, matches how every other homelab stack is run, and the heal timer keeps it up;
- it was proven on 2026-12-01 with a throwaway container: Traefik routed a test hostname to it (`/healthz` 200)
  and `/readyz` reached `supabase-jelly-db` over `jelly-net` (200).
- No compress middleware: SSE (`/api/stream`) must not be buffered. Cloudflare compresses for the browser.

Coolify's file-provider directory (`/data/coolify/proxy/dynamic`) is root-only. It isn't needed, because labels
are enough.

## Go-live, in order

Each step has a check. Don't go on until it passes.

1. **Stack up (done).** `cd ~/docker-stacks/stacks/supabase-jelly && docker compose ps` → 4 × healthy.
2. **Owner: Google Cloud + Turnstile.** Follow docs/GOOGLE-SETUP.md sections 1–5 and paste the four values into
   `supabase-jelly/.env` (`GOOGLE_CLIENT_ID`, `GOOGLE_SECRET`) and `disabled/jelly/.env` (`GOOGLE_CLIENT_ID`,
   `GOOGLE_CLIENT_SECRET`, `TURNSTILE_SECRET`, `VITE_TURNSTILE_SITE_KEY`).
   Check: `grep -c '^GOOGLE_CLIENT_ID=.\+' ~/docker-stacks/stacks/supabase-jelly/.env ~/docker-stacks/disabled/jelly/.env` → 1 and 1.
3. **Back up the database**, then **apply migration 0002**:
   ```bash
   mkdir -p ~/backups/jelly
   docker exec supabase-jelly-db pg_dumpall -U supabase_admin | gzip > ~/backups/jelly/pre-0002-$(date +%Y%m%d-%H%M).sql.gz
   zcat ~/backups/jelly/pre-0002-*.sql.gz | tail -n 3          # must end with "PostgreSQL database cluster dump complete"
   cd <checkout> && docker exec -i supabase-jelly-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 \
     < supabase/migrations/0002_<name>.sql
   ```
   Run the 0002 file(s) only. 0001 is the v1 schema, which v2 doesn't use, so don't apply it here. Check: `\dt public.*`
   lists `profiles`, `prefs`, `calendars`, `events`, … and `select relrowsecurity from pg_class where relname='events'` is `t`.
4. **Integrate and build the app.** On the integrated branch: `node scripts/scan-secrets.mjs`,
   `bash scripts/compose-smoke.sh`, `node scripts/container-smoke.mjs` (all PASS). Then
   `mv ~/docker-stacks/disabled/jelly ~/docker-stacks/stacks/jelly` and check `JELLY_SRC` in its `.env` points at
   that checkout.
5. **Deploy:** `cd ~/docker-stacks/stacks/jelly && docker compose build && docker compose up -d`.
   Check: `docker ps --filter name=jellytime` shows `(healthy)`, and
   `curl -s -H 'Host: jelly.neeorlab.dev' http://127.0.0.1:8088/readyz` returns `ready`.
6. **Google in GoTrue:** `cd ~/docker-stacks/stacks/supabase-jelly && docker compose up -d auth` (picks up the client
   values; `GOOGLE_ENABLED=true` is already set). Check: `/auth/v1/settings` via the app shows `"google":true`.
7. **Smoke test** (below), first as yourself (a Google test user), then optionally with a second test account.

## Smoke-test checklist (production)

- [ ] `https://jelly.neeorlab.dev/healthz` → `ok`; `/readyz` → `ready`.
- [ ] `curl -sI https://jelly.neeorlab.dev/` shows the CSP from SECURITY-HEADERS.md, `strict-transport-security`, no `server`.
- [ ] Logged-out homepage loads; footer links `/privacy` and `/terms` open (public, no login).
- [ ] `https://jelly.neeorlab.dev/auth/v1/authorize?provider=google` without the Turnstile pass → 403.
- [ ] `https://jelly.neeorlab.dev/rest/v1/` and `/auth/v1/admin/users` → 403/404.
- [ ] Sign in: Turnstile passes → Google chooser says "Jellytime", basic scopes only → back in the app, signed in.
- [ ] Settings → Connect Google Calendar & Tasks → consent lists Calendar + Tasks (read-only) → `/settings?google=connected`.
- [ ] Calendar picker lists all calendars (including hidden); select two.
- [ ] Create an event in Jellytime → appears in Google Calendar. Edit one in Google → Jellytime updates within seconds.
- [ ] Move a recurring instance ("this event") → only that instance moves in Google.
- [ ] Edit the same event in Google and then in a stale Jellytime tab → conflict message, no silent overwrite.
- [ ] Jelly tray shows Google Tasks; set a duration, drop on a day; pin → a real Google event is created.
- [ ] Reload with DevTools → Network: no request to any googleapis.com or accounts.google.com host from the page;
      no CSP violations in the console.
- [ ] `docker logs jellytime` contains no tokens, no event titles.
- [ ] Phone (390 px) and desktop both usable; dark mode.
- [ ] Settings → Disconnect Google → Google's "Third-party connections" no longer lists Jellytime.
- [ ] Delete account with a throwaway test user → user gone (`select count(*) from auth.users`), rows gone.

## Rollback

- **App:** `cd ~/docker-stacks/stacks/jelly && docker compose down` (the site then shows Traefik's 503 page), or
  rebuild an earlier commit: `git -C "$JELLY_SRC" checkout <good-commit> && docker compose build && docker compose up -d`.
  To make it stay down through the heal timer, move the folder back to `~/docker-stacks/disabled/`.
- **Sign-ins only:** `GOOGLE_ENABLED=false` (or `DISABLE_SIGNUP=true` to stop new accounts) in `supabase-jelly/.env`,
  then `docker compose up -d auth`.
- **Database:** first choice is the server lane's down-migration (if it ships one), run like step 3. Before 0002 the
  `public` schema is empty, so undoing 0002 loses nothing that existed before. Full restore of the step-3 dump
  (stops sign-in for a minute):
  ```bash
  cd ~/docker-stacks/stacks/supabase-jelly && docker compose stop
  mv /mnt/storage/data/supabase-jelly/db /mnt/storage/data/supabase-jelly/db.broken-$(date +%Y%m%d-%H%M)
  mkdir /mnt/storage/data/supabase-jelly/db
  docker compose up -d db                       # fresh init with the same .env (same passwords/keys)
  zcat ~/backups/jelly/pre-0002-<stamp>.sql.gz | docker exec -i supabase-jelly-db psql -U supabase_admin -d postgres
  docker compose up -d                          # "role ... already exists" messages during the load are expected
  ```
- **Whole stack:** `docker compose down` in `supabase-jelly` keeps the data (`/mnt/storage/data/supabase-jelly`).
  Undo the `.env` / override edits with the `*.bak-pre-jelly-config` files.
- **Google access:** revoke the client secret in Google Cloud Console (Clients → the client → secrets) if it leaked;
  rotate `TOKEN_ENC_KEY` only together with deleting all `google_connections` rows (users reconnect).

## Owner-only actions (summary)

1. Google Cloud project, APIs, consent screen, test users, web client (docs/GOOGLE-SETUP.md 1–4).
2. Turnstile widget for `jelly.neeorlab.dev` (docs/GOOGLE-SETUP.md 5).
3. Paste the values into the two `.env` files (step 2 above).
4. Back up `TOKEN_ENC_KEY` (from `~/docker-stacks/disabled/jelly/.env`) to your password manager.
5. Fill `[country]` and `[jurisdiction]` (name and contact email are done: Neeor, support@neeorlab.dev) in `src/content/privacy.md` and `terms.md`.
6. Later, for public use: docs/GOOGLE-VERIFICATION.md (Search Console domain verification, brand verification,
   video, scope review).

No sudo is needed for any of it.
