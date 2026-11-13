# Jelly Timeline: architecture (stage 02)

Status of this document: design. Code that exists today is marked **exists**; everything else is planned for stage 03 and later. Nothing here has been deployed.

```
                        browser (one static bundle)
 ┌──────────────────────────────────────────────────────────────────┐
 │  ui/            React components, tokens.css                     │
 │    │  renders                                                    │
 │  state/         planner reducer: committed, draft, undo, redo    │
 │    │  calls (pure)                 │ calls (ports)               │
 │  domain/        solve, deriveGaps, │                             │
 │                 diff, invariants   │                             │
 │  time/          instant <-> zone   ▼                             │
 │                              adapters/ports.ts                   │
 │            ┌───────────────┬───────────────┬──────────────┐      │
 │            │ ScheduleStore │   SyncPort    │ CalendarPort │      │
 │            │ IndexedDB     │ Null │Supabase│ ICS │ Google │      │
 │            │ (mem fallback)│      │        │     │disabled│      │
 │            └───────────────┴──────┴───┬────┴─────┴────────┘      │
 └───────────────────────────────────────┼──────────────────────────┘
        nginx-unprivileged container      │ HTTPS, public anon key, user JWT
        /healthz /readyz (static only)    ▼
                              Supabase: Postgres + RLS + commit_schedule()
                              (only when keys are configured)
```

## Module map
| Path | Responsibility | May import | State |
|---|---|---|---|
| `src/domain/types.ts` | Entities and solver contract | nothing | **exists** |
| `src/domain/gaps.ts` | Gap derivation and ids | types | **exists**, tested |
| `src/domain/invariants.ts` | Acceptance oracle | types, gaps | **exists**, tested |
| `src/domain/solve.ts` | The solver | types, gaps | planned |
| `src/domain/diff.ts` | `ScheduleDelta` between two results | types | planned |
| `src/time/zone.ts` | Instants, zones, horizon building, labels | `Intl` only | planned |
| `src/state/planner.ts` | Reducer: draft, commit, undo, redo, freeze past | domain, time | planned |
| `src/adapters/ports.ts` | Port interfaces | types | **exists** |
| `src/adapters/store-idb.ts`, `store-memory.ts` | `ScheduleStore` | ports, `idb` | planned |
| `src/adapters/sync-null.ts`, `sync-supabase.ts` | `SyncPort` | ports, `@supabase/supabase-js` | planned |
| `src/adapters/calendar-ics.ts`, `calendar-google.ts` | `CalendarPort` (Google is a disabled stub) | ports, time | planned |
| `src/adapters/json-io.ts` | Versioned export and validated import | types, invariants | planned |
| `src/ui/tokens.css` | Design tokens | nothing | **exists** |
| `src/ui/*` | Ribbon, ledger, drawer, bar, forms | state, tokens | planned (specimen code is the starting point) |
| `src/specimen/*`, `specimen.html` | Stage 02 design specimen | fixtures, tokens | **exists**; kept as a visual reference page |
| `src/fixtures/studyGymDay.ts` | Synthetic worked example | types | **exists**, tested |
| `supabase/migrations/*.sql` | Schema, RLS, `commit_schedule` | n/a | planned |

Rule: `domain/` and `time/` never import from `adapters/`, `state/` or `ui/`. The solver cannot reach the clock, the network or storage.

## Entities
Defined in `src/domain/types.ts`. Summary:
- **Horizon**: date, zone, start and end instants, `lengthMin`, `nowMin`. See ADR-0002.
- **Anchor**: fixed interval in horizon minutes; `source` is manual, ics or template.
- **FlexTask**: target, min, max, priority, weight, splittable, optional min chunk, order constraints, and `placement` (auto, or a list of gap ids).
- **Gap**: derived, never stored; id from bounding anchors (ADR-0003).
- **Allocation**: a placed piece of a task; `planned`, `frozen` or `completed`.
- **SolveInput / SolveResult**: the solver contract, including `free`, `unscheduled`, `deficits`, `collisions` and `explanations`.
- **ScheduleDelta**: what a draft would change.
- **ScheduleDoc**: the persisted aggregate with `schemaVersion` and `revision`.

Backend tables (ADR-0006) map one to one: `schedules` (doc header, revision), `anchors`, `tasks`, `task_allocations`, `schedule_revisions` (append-only snapshots), `profiles` (display zone and defaults). Every row has `owner_id`.

## Ports and adapters
Interfaces in `src/adapters/ports.ts`: `ScheduleStore`, `SyncPort`, `CalendarPort`, `Clock`. Expected failures are values (`Result`, `PushOutcome`, `IcsIssue[]`), not thrown strings, so each has a designed UI state: storage unavailable, corrupt, newer schema; sync offline, conflict, rejected; ICS issues listed per event. `exportDay` is pure serialisation of an already valid document and has no failure value.

## Local and deployed adapters
| Concern | Local / guest (no keys) | Deployed with keys |
|---|---|---|
| Store | IndexedDB; memory with warning if blocked | same |
| Sync | `NullSync`, status "disabled", sign-in hidden | `SupabaseSync`, opt-in sign-in; last server revision kept in the store |
| Calendar | ICS import and export | same; Google stays disabled |
| Clock | system | system |
| Tests | fixtures, `fake-indexeddb`, fake sync that can go offline or return a conflict | disposable Postgres for SQL and RLS; real Supabase unverified |

It is one build. Presence of two public `VITE_` values selects the sync adapter at runtime.

## Data safety
- Local first: commit to IndexedDB, then sync. A sync failure never blocks or reverts a local edit.
- No silent overwrite: stale base revision gives a conflict the user resolves (ADR-0006).
- No silent rewrite of the past: frozen and completed blocks are solver input and are checked by the oracle (`fixed-rewritten`).
- No disappearing work: every task is either placed (possibly short, with a `Deficit`) or listed in `unscheduled`; the oracle reports `task-vanished` otherwise. Every minute from now on is a block, a break or free (`unaccounted-time`).
- Imports are validated before any write and land as an undoable revision.
- Secrets: only the public Supabase URL and anon key reach the bundle. No service-role key, no OAuth token, no `.env` in git. Stage 06 greps `dist/` for key patterns.
- RLS on every table, forced, tested with two users.
- Privacy: no analytics, no third-party requests, no remote fonts or assets.
- Host: test containers are named `jelly-timeline-*`, use unpublished ports and are removed by the test script; no other container, volume or network is touched (F-16).

## Test fixtures
- `src/fixtures/studyGymDay.ts`: the acceptance journey's day (study blocks, gym, lunch, a split task, a completed block, an unscheduled task, free time) in two states, before and after moving Gym. Worked by hand from the ADR-0001 rules (arithmetic in the file's comments) and proven valid by `tests/unit/fixture-invariants.test.ts`, which also checks the 1 : 2 weight share in both states. Stage 03 must make the solver reproduce `base` and `gymMoved` from `input` and `movedInput`, or resolve the difference in writing. An earlier version of this fixture contradicted ADR-0001; the independent review caught it and it was reworked.
- `checkScheduleInvariants` is the oracle for fast-check properties. Nineteen mutation tests show it rejects broken schedules, and one shows it does not blame the solver for history (a completed block over an anchor). It checks safety, not quality: a day with everything unscheduled passes, so placement and share rules need example tests.
- Planned fixtures: DST days (America/New_York 2026-03-08 and 2026-11-01, Europe/London, Australia/Lord_Howe), overnight horizon, ICS files (floating time, unknown TZID, all-day, recurrence, DST-crossing), malformed and newer-version JSON exports.
- All fixture data is invented.

## Decisions
- [0001-pure-integer-minute-solver.md](docs/adr/0001-pure-integer-minute-solver.md)
- [0002-instants-zones-and-the-horizon.md](docs/adr/0002-instants-zones-and-the-horizon.md)
- [0003-gap-identity-and-explicit-assignment.md](docs/adr/0003-gap-identity-and-explicit-assignment.md)
- [0004-edits-preview-revisions-undo.md](docs/adr/0004-edits-preview-revisions-undo.md)
- [0005-local-first-storage-and-export.md](docs/adr/0005-local-first-storage-and-export.md)
- [0006-sync-optimistic-revisions-and-rls.md](docs/adr/0006-sync-optimistic-revisions-and-rls.md)
- [0007-static-app-container-no-custom-server.md](docs/adr/0007-static-app-container-no-custom-server.md)
- [0008-dom-ribbon-with-css-geometry.md](docs/adr/0008-dom-ribbon-with-css-geometry.md)
