# Jelly Calendar

A dark-first calendar with **jelly time**. Day, week (default on desktop), month and agenda views; click or drag on the grid to create events, drag to move, drag an edge to resize; all-day and recurring events; overlapping events side by side; a current-time line; time-zone aware; works on a phone. Local events are stored in this browser (IndexedDB). Google Calendar can be connected for two-way sync (see [docs/GOOGLE-SETUP.md](docs/GOOGLE-SETUP.md)); without a client id it is simply a local calendar.

**Jelly time** is the signature feature: flexible tasks with a target, minimum and maximum length ("Write report 90m"). They settle into the free gaps between your events and stretch or squeeze, live, as you drag events around. A jelly block can be locked in as a real event. The placing is the deterministic solver in `src/domain` (no LLM).

Keys: `T` today, `D W M A` views, arrows or `J K` navigate, `C` new event, `G` jelly layer, `[` sidebar, `?` all shortcuts, Ctrl/Cmd+Z undo. Design tokens: [docs/DESIGN-SYSTEM.md](docs/DESIGN-SYSTEM.md).

## Run it

```bash
npm ci
npm run dev                      # http://127.0.0.1:5183
VITE_GOOGLE_CLIENT_ID=<id>.apps.googleusercontent.com npm run dev   # with Google (localhost origin)
```

Tests: `npm run typecheck`, `npm test` (Vitest), `npx playwright test` (Chromium: desktop, phone, and a mock-Google build). Screenshots: `node scripts/capture-calendar.mjs <url> <outDir>`. Container check: `node scripts/container-smoke.mjs` (builds and runs the Dockerfile twice).

The sections below describe the original one-day planner whose solver and stores are still in the repo (`src/domain`, `src/state`, `src/adapters`, `src/ui/useDay.ts`); its UI was replaced by the calendar in `src/cal`.

---

# Jelly Timeline

A day planner built from **anchors** (fixed intervals) and **elastic blocks** (flexible work with target, minimum and maximum durations, priority and weight). A deterministic, pure-TypeScript solver fits the elastic work into the gaps between anchors. No LLM decides your day. "Jelly Timeline" is a working name.

## Run it

```bash
nvm use            # Node 22 (.nvmrc); engines: >=22.12 <23
npm ci
npm run dev        # http://127.0.0.1:5183 (guest mode, data stays in this browser)
```

Production build: `npm run build && npm run preview` (http://127.0.0.1:4183). Container: `docker compose up -d --build`, then go to http://127.0.0.1:4185. See [DEPLOY.md](DEPLOY.md).

## What it does

- Anchors are fixed. Flexible tasks can be splittable or contiguous, and can have order constraints, an explicit gap assignment or auto placement, and an optional break floor.
- Three fill modes: **proportional** (spare time shared by weight within bounds), **target fit** (desired durations kept, the rest labelled free) and **overflow** (anything that does not fit goes to an unscheduled list; durations are never negative).
- Editing or dragging an anchor shows a **preview of the schedule delta** before you keep it. Undo/redo survives a reload, and each block has a "why this moved" explanation.
- An anchor dragged through another anchor shows a **collision state**; tasks never disappear. Impossible minimums are reported as deficits.
- There is a moving **now** boundary. Blocks that already started are frozen, so the past is never silently rewritten.
- Times use IANA zones and events are stored as instants plus a zone. 23- and 25-hour DST days are handled explicitly.
- Local JSON import/export, ICS import/export, templates, quick capture and keyboard control. With an anchor focused, ↑/↓ move it in a preview, Enter keeps the change and Esc cancels it. Ctrl/⌘+Z undoes and Shift+Ctrl/⌘+Z redoes.
- **Guest mode always works** (IndexedDB). Optional Supabase sync is turned on at build time with public keys. It uses optimistic revisions: a conflict is shown to you and never resolved silently. Google Calendar is a disabled adapter until OAuth is deliberately configured.

## Tests

```bash
npm run typecheck
npm test                    # Vitest: solver properties and cases, time/DST, ICS, JSON, store, sync, planner
npx playwright test         # Chromium e2e: desktop, phone and sync-outage builds (ports 4183/4184)
npm run test:rls            # migration + two-user RLS + rollback on a throwaway local postgres:16-alpine
node scripts/container-smoke.mjs   # Docker images: health, headers, CSP, nonroot, browser journey
bash scripts/compose-smoke.sh      # compose.yaml on loopback
node scripts/scan-secrets.mjs      # secrets / env files / private state in git-visible files
```

## Documents

[ARCHITECTURE.md](ARCHITECTURE.md) · [docs/adr/](docs/adr/) · [DESIGN-DECISIONS.md](DESIGN-DECISIONS.md) · [QA.md](QA.md) · [POLISH.md](POLISH.md) · [DEPLOY.md](DEPLOY.md) · [CHANGELOG.md](CHANGELOG.md) · [MORNING_REPORT.md](MORNING_REPORT.md)
