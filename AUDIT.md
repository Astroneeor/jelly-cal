# Jelly Timeline — discovery audit (stage 01)

Audited 2026-11-12 (host local time, America/Edmonton) on branch `overnight/jelly-timeline`.

## Starting state
- New isolated repository: no commits, no source, no remote. Nothing to baseline before this stage, so there are **no pre-existing failures**.
- `.overnight/` and `.claude/skills/overnight-quality/` are excluded through `.git/info/exclude`; gate JSON and runner evidence are therefore local-only and never committed.
- The prior evidence log `01-discover-attempt-1.log` was empty at start (this is attempt 1).

## Toolchain chosen and pinned
All versions are exact pins in `package.json` (`save-exact=true` in `.npmrc`), resolved in `package-lock.json`.

| Role | Package | Version |
|---|---|---|
| Runtime | Node.js (host) | 22.23.4 (`engines` >=22.12 <23, `.nvmrc` 22) |
| Package manager | npm (host) | 12.1.0 |
| UI | react / react-dom | 19.3.1 |
| Bundler | vite + @vitejs/plugin-react | 8.3.8 / 6.3.0 |
| Language | typescript | 7.0.2 |
| Unit/property tests | vitest + fast-check | 5.1.0 / 4.10.2 |
| Browser tests | @playwright/test | 1.65.0 (Chrome Headless Shell 158.0.8127.18) |

Not yet added, deliberately (no feature work in this stage): IndexedDB wrapper, Supabase client, ICS parser, jsdom. Versions seen on the registry today for planning: `idb` 8.0.4, `fake-indexeddb` 6.2.8, `@supabase/supabase-js` 2.119.0, `jsdom` 31.0.0.

## What exists after this stage
A minimal runnable shell only: `index.html`, `src/main.tsx`, `src/App.tsx` (heading plus a "no planner features yet" line), `src/baseline.ts`. No solver, persistence, sync, or design work.

## Baseline commands and results
Run from repo root. Output is stored in `.overnight/runner-evidence/01-*.log`.

| Command | Result |
|---|---|
| `npm ci` / `npm install` | 51 packages, clean |
| `npm run typecheck` | pass |
| `npm test` | 2 files, 7 tests pass |
| `npm run build` | pass; `dist/` JS 219.91 kB (68.82 kB gzip) |
| `npx playwright test` | 2 pass (desktop 1440x900, phone 390x844) against `vite preview` |
| `npm run check:discover` | validates the three discovery artifacts against the live host |

Dev server: `npm run dev` on `127.0.0.1:5183`. Preview: `127.0.0.1:4183`. Both `strictPort`, chosen to avoid the default 5173/4173 that concurrent lanes are likely to take.

### Failure met and fixed during baseline
The first run of the timezone probe failed: it asserted that `Intl.supportedValuesOf('timeZone')` contains `Asia/Kolkata`. On this runtime (ICU 78.3) the list has `Asia/Calcutta` and omits both `Asia/Kolkata` and `UTC`, although `Intl.DateTimeFormat` accepts all three. The probe was wrong, not the host. It now asserts the real behaviour, and the finding is carried into FAILURE-MATRIX.md (F-03) because the same mistake in product code would reject valid user zones.

## Host findings that shape later stages
1. **Time zones.** The runtime sees 23h and 25h days correctly (New York, London 2026) and the 30-minute Lord Howe shift (a 23.5h day). `Temporal` is not available in Node 22, so the solver needs its own instant-plus-zone arithmetic over `Intl.DateTimeFormat`, or a pinned polyfill decided in stage 02.
2. **Browser.** No system Chromium or Chrome. Snap Firefox fails to start in this session. Playwright's Chrome Headless Shell was downloaded to the user cache (`~/.cache/ms-playwright`, 701 MB, no sudo, no system packages) and launches. There is no `DISPLAY` or Wayland session: headless screenshots are possible, headed/native GUI checks are not.
3. **Database.** No `psql` or `supabase` CLI. Docker 29.9.3 and Compose v5.7.0 work, and `postgres:16-alpine` (16.15), `postgres:15-alpine` and `supabase/postgres:17.6.1.136` images are already local. Host port 5432 is bound on loopback by another service, so any test Postgres must use an unpublished or non-default port.
4. **Credentials.** None of the Supabase, Google OAuth, Coolify or Cloudflare variables are set (presence checked only, values never read). RLS can be tested against a disposable local Postgres; staging Supabase verification, live OAuth and any deployment are out of reach tonight.
5. **Shared production host.** This machine runs a live homelab (media, Nextcloud, Immich, n8n and others) and the working account is in the `docker` and `sudo` groups. That is not the low-privilege isolation the contract asks for. This lane will only create containers it names itself (`jelly-timeline-*` prefix), never publish to `0.0.0.0`, and never touch existing containers, volumes or networks.
6. **Resources.** 20 cores, 31 GB RAM (about 14 GB available), 27 GB free disk at 75% used. Enough for this lane; the disk is the tightest shared resource across nine lanes.

## Spec risks noted for stage 02
- The spec leaves "normalized horizon" undefined for overnight spans and for anchors that fall in a DST gap or fold. Needs an ADR.
- Proportional fill with all-zero weights needs a defined rule (acceptance lists it as a case).
- "Never last-write-wins silently" needs a concrete revision-conflict UI, not just a server check.
- Deployment contract wants a health endpoint and a Dockerfile; a static Vite build needs a small server or a static-server container to provide one.

## Unverified
- Staging Supabase, live Google OAuth, Coolify and Cloudflare: no credentials, not attempted.
- Headed browser, real mobile devices, WebKit and Firefox engines: not tested (only Chromium headless shell).
- Docker Postgres was probed with `postgres --version` only; no server was started and no RLS test exists yet.
- TypeScript 7 is a major release adopted here on the strength of a clean typecheck of a tiny scaffold; compatibility with future dependencies' type packages is untested.
