# Jelly Timeline: morning report

Branch `overnight/jelly-timeline`. Nothing was pushed, nothing merged to main, and **nothing is deployed**.

## Commits (oldest → newest; full history in `git log`)

| Stage | Commit | What |
|---|---|---|
| 01 discover | `4ef1b21` | Pinned toolchain, host audit, capability inventory, failure matrix |
| 02 design | `bd0da88` | ADRs 0001–0008, tokens, coded specimen, invariant oracle |
| 03 build | `4d43f82`…`2cda4d6` | Solver, time/ICS, stores/sync/SQL (three coder worktrees merged), planner app and journeys |
| 04 verify | `bd154ea`…`612c032` | Four review rounds; solver, state/sync and SQL privilege fixes with failing-then-passing tests |
| 05 polish | `7b7aeca` | 13 screenshot-observed UI defects fixed, before/after evidence |
| 06 deliver | `a6be170` | Dockerfile, Caddy health/CSP, compose, Cloudflare examples, DEPLOY.md, README, CHANGELOG, release scripts |
| 06 deliver | the commit adding this file | MORNING_REPORT.md |

## Checks actually run in stage 06 (logs in `.overnight/runner-evidence/06-*`)

I ran a baseline first (`06-baseline-*`). Everything passed before any stage-06 change. The final run (`06-final-*`):

| Check | Result |
|---|---|
| `npm ci` | pass |
| `npm run typecheck` | pass |
| `npm test` | **334/334** pass (23 files) |
| `npm run build` | pass |
| `bash scripts/pgtest.sh`: migration, two-user RLS isolation, privileges, rollback on a throwaway local postgres:16 | pass |
| `npx playwright test` | **57 passed**, 1 skipped (a phone-only test, skipped on desktop by design) |
| `node scripts/qa-walkthrough.mjs`: keyboard 1440 and phone 390 | pass |
| `node scripts/validate-design.mjs` | pass |
| `node scripts/container-smoke.mjs` | **64/64** pass (see below) |
| `bash scripts/compose-smoke.sh` | pass |
| `node scripts/scan-secrets.mjs` (tracked, untracked, staged and both bundles) | pass |

What container-smoke covers. It builds two real images: a guest image, and a sync image with fixture public values. Both are 66 MB and run as uid 10001. Each runs read-only, with all caps dropped and no published ports, and each must pass:
- Docker HEALTHCHECK healthy; `/healthz` and `/readyz`.
- The exact CSP and security headers, SPA fallback and asset caching.
- No secret patterns in any served file, and no source maps.
- A headless-Chromium journey: start a study/gym day, move Gym, check the preview delta, keep it, reload, and confirm it persisted. The journey must produce zero page/console errors and zero CSP violations.

In the sync image, sign-in must reach the configured origin, which proves the CSP allows it, and the planner keeps working while that origin is down. The build guard is also tested against 10 inputs: it refuses service-role JWTs, `sb_secret_` keys, URLs with a path, slash or whitespace, and plain http.

Two notes on the run:
- **One run failed and I fixed the cause.** The first final container-smoke run failed with the health status stuck at "starting". The host load average was about 20 because of the other lanes. Caddy took longer than the 5 s start period, so Docker fell back to its 30 s steady-state interval. I widened the start period to 30 s and kept 1 s probes. Container-smoke then passed on two consecutive runs. The failing log is kept as `06-final-container-smoke-attempt1-healthcheck-timeout.log`.
- **An independent review changed some deploy scripts after the main run.** A Sonnet reviewer read the deploy files and found no high-severity issues. I fixed its valid low findings: the URL whitespace/trailing-slash guard, an isolated compose image tag that is now removed, the `ss` and pipefail fragility, and per-line allowlisting in the scanner. Container-smoke, compose-smoke and scan-secrets were re-run after those fixes. The app source was not changed in stage 06, so the unit, e2e and RLS results above still apply to it.

## Features working (tested in Chromium headless and by unit tests)

- Anchors and elastic tasks: target/min/max, priority, weight, order, explicit gap assignment or auto placement, splittable or contiguous, break floor.
- Proportional, target-fit and overflow modes. Deficits and an unscheduled list; durations are never negative.
- Edits show a preview delta before Keep. Undo/redo survives a reload, and blocks explain why they moved. Collision state when an anchor is dragged through another.
- A moving now boundary freezes started blocks. IANA zones, with 23/25-hour DST days handled.
- JSON and ICS import/export, templates, quick capture, keyboard control, a phone drawer layout and reduced motion.
- Guest mode in IndexedDB, which survives a total sync API outage (e2e). Opt-in Supabase sync with optimistic revisions and a conflict choice (unit level).

## Startup

```bash
npm ci && npm run dev                       # http://127.0.0.1:5183
docker compose up -d --build                # http://127.0.0.1:4185 (guest build; see DEPLOY.md for sync)
```

## Deployment state

**Not deployed.** The container and compose file were built and health-checked on this host only. No Coolify resource, Cloudflare tunnel, DNS record, Access app or Supabase project was created or touched, and no credentials were present or used. DEPLOY.md has the steps, including backup before the migration and the destructive rollback warning.

## Blocked / unverified

- **No real Supabase project.** Auth, PostgREST and the `commit_schedule` RPC over HTTP are untested. RLS was tested on plain Postgres 16 with an auth shim.
- Coolify version and topology, Cloudflare zone and Access: unknown and untested. The configs are examples.
- Browsers: only headless Chromium. Not tested: WebKit, Firefox, real phones, screen readers or touch hardware.
- The sync conflict UI and cross-tab flows are tested at unit level only.
- No human has used the app. All reviews and walkthroughs are agent work.
- Open known gaps are listed in QA.md and POLISH.md. Examples: a default 15-minute chunk, no server-side delete or storage cap, repetitive explanation wording.

## Next three human checks

1. **Run it and use it for a real day:** `docker compose up -d --build`, open 127.0.0.1:4185, plan tomorrow, drag an anchor and undo. Judge whether the solver's choices and wording make sense. No human has done this.
2. **Create a staging Supabase project and check RLS for real.** Follow DEPLOY.md §2: back up, apply the migration, rebuild with the public URL and anon key, sign in as two users in two browsers, and confirm isolation and the conflict prompt.
3. **Decide the hosting route.** Add the Coolify resource from `compose.yaml` on the reviewed branch and a Cloudflare tunnel route with Access on a new staging hostname (DEPLOY.md §3–4), then check `/healthz` over HTTPS.

## Scope deviations (honest)

- I used Caddy instead of the nginx-unprivileged image named in ADR-0007, because Caddy was already on the host and stage 06 pulls no new images. ADR-0007 is amended.
- Supabase values are baked in at build time, not injected at runtime. "Paste keys, deploy" therefore means setting **build** variables in Coolify and redeploying.
- Google Calendar remains a disabled adapter (per SPEC: ICS first; OAuth not configured).
- The tracked screenshots and walkthrough.json that the stage-06 reruns regenerated (pixel-level diffs only) were restored to their committed versions rather than recommitted.
