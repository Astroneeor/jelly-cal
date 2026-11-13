# Jelly Timeline: implementation plan (stage 03 onward)

Derived from SPEC.md, ACCEPTANCE.md, ARCHITECTURE.md and the ADRs. Each step lists what it produces, the tests that prove it, and who owns those tests. A step is done when its tests pass and `npm run typecheck`, `npm test`, `npm run build` and `npx playwright test` are green.

## Dependency order
```
S1 time ──┐
          ├─> S3 state ──> S5 UI journey ──> S7 UI states ──> S9 package
S2 solver ┘        │              ▲
S4 store + JSON ───┘              │
S6 ICS ───────────────────────────┤
S8 SQL + RLS + sync adapter ──────┘ (independent until wired into S7)
```

| Step | Produces | Depends on | Stage |
|---|---|---|---|
| S1 | `src/time/zone.ts`: zone validation, wall time to instant with gap/fold rule, horizon builder (including overnight), labels | none | 03 |
| S2 | `src/domain/solve.ts`, `diff.ts`: three modes, deficits, unscheduled, collisions, explanations | none (types exist) | 03 |
| S3 | `src/state/planner.ts`: draft, keep, cancel, undo, redo, freeze past at now | S1, S2 | 03 |
| S4 | `store-idb.ts`, `store-memory.ts`, `json-io.ts` | types | 03 |
| S5 | Ribbon, ledger, drawer, bar, anchor and task forms, templates, quick capture, keyboard map; `index.html` becomes the app. Includes the states the SPEC and gates 3 and 4 need to function: anchor collision, deficit, unscheduled reasons, storage-failure banner, sync status line (disabled / offline) | S3, S4 | 03 |
| S6 | `calendar-ics.ts` import/export with issue report; disabled Google stub | S1 | 03 |
| S7 | Visual completion of every state (empty, loading, storage failure, offline, conflict, collision, deficit) to the specimen sheet's standard; accessibility pass; fixes from the specimen critique | S5, S8 | 05 |
| S8 | `supabase/migrations`, RLS, `commit_schedule` with input validation, `sync-supabase.ts`, `sync-null.ts`, `.env.example`, and a plain working conflict chooser (keep mine / take theirs / export) | types; chooser needs S5 | 03 |
| S9 | Dockerfile, nginx config with `/healthz` and `/readyz`, compose file bound to loopback, DEPLOY.md, README, CHANGELOG, runbook | all | 06 |

If S2 fails its invariants, S5 and later stop until it is repaired (SPEC). If Docker is unusable for S8, migrations still ship and RLS is recorded as unverified (F-12).

### Parallel coding in stage 03
One worktree per coder under `.overnight/worktrees/`, merged by the integrator. File ownership does not overlap:
- Coder A: `src/domain/solve.ts`, `src/domain/diff.ts`, `tests/unit/solve*.test.ts`
- Coder B: `src/time/**`, `src/adapters/calendar-*.ts`, `tests/unit/time*.test.ts`, `tests/unit/ics*.test.ts`, `tests/fixtures/ics/**`
- Coder C: `src/adapters/store-*.ts`, `json-io.ts`, `sync-*.ts`, `supabase/**`, `tests/unit/store*.test.ts`, `tests/integration/**`, `scripts/pgtest.sh`
- Integrator: `src/state/**`, `src/ui/**`, `src/App.tsx`, `tests/e2e/**`, `package.json`, lockfile, all root documents
`src/domain/types.ts` and `src/adapters/ports.ts` are frozen during parallel work; a change goes through the integrator.

## Bounded scope
In scope for the overnight build:
- One day at a time, one zone per day. Day window chosen by the user, up to 36 hours.
- Anchors, flexible tasks with target/min/max/priority/weight, splittable or contiguous, optional order constraints, explicit gap assignment or auto.
- Three modes, break floor, frozen and completed blocks, moving now boundary.
- Preview, keep, cancel, undo, redo, explanations.
- IndexedDB guest mode, JSON export/import, three built-in templates, quick capture, keyboard navigation.
- ICS import and export of single timed events.
- SQL schema, RLS, revision check, sync adapter behind keys.

Out of scope, recorded so it is not silently dropped:
- Live Google Calendar: disabled adapter only (SPEC).
- ICS recurrence rules, all-day events and floating times: reported as issues, not imported.
- Multi-day or week view; recurring tasks; reminders and notifications.
- Field-level merge of sync conflicts (ADR-0006).
- Ribbon zoom control and a dark theme.
- Dependencies to add, pinned exactly: `idb`, `fake-indexeddb` (dev), `@supabase/supabase-js`. An ICS parser is written in-house for the supported subset rather than adding a library; revisit if the subset grows.

## Test ownership
| Area | Test files | Kind | Owner |
|---|---|---|---|
| Solver properties | `tests/unit/solve.property.test.ts` | fast-check with `checkScheduleInvariants` | Coder A |
| Solver cases | `tests/unit/solve.cases.test.ts` | example-based: the two fixture days reproduced exactly, plus quality rules the oracle cannot see (a task that fits is placed, weight shares, mode semantics) | Coder A |
| Time and DST | `tests/unit/time.test.ts` | explicit zones, fixed offsets | Coder B |
| ICS | `tests/unit/ics.test.ts` + fixtures | example-based | Coder B |
| Store and JSON | `tests/unit/store.test.ts`, `json-io.test.ts` | `fake-indexeddb` | Coder C |
| Sync conflict | `tests/unit/sync.test.ts` | fake transport, stale revision | Coder C |
| SQL and RLS | `tests/integration/rls.test.ts`, `scripts/pgtest.sh` | disposable Postgres, two users | Coder C |
| State | `tests/unit/planner.test.ts` | reducer | Integrator |
| Journey | `tests/e2e/journey.spec.ts` | Playwright, desktop and phone | Integrator |
| Offline | `tests/e2e/offline.spec.ts` | Playwright with sync requests aborted | Integrator |
| Specimen | `tests/e2e/specimen.spec.ts` (**exists**) | Playwright | Integrator |
| Independent review | QA.md, reruns everything, reads the diff | stage 04 reviewer, not an author |

Rules: tests are never weakened or skipped to pass; a property that fails gets a minimal counterexample added to the cases file; the reviewer in stage 04 did not write the code under review.

## Acceptance mapping
| ACCEPTANCE.md item | Where it is proven |
|---|---|
| All placed blocks within horizon | S2 property (`allocation-out-of-horizon`) |
| Anchors unchanged | S2 property: output never contains anchors; input anchors deep-equal after solve |
| No overlap | S2 property (`overlap`, `free-overlaps-block`) |
| Bounded duration | S2 property (`over-max`, `unreported-deficit`) |
| Deterministic / idempotent output | S2 property: `solve(x)` twice is deep-equal; shuffled task and anchor input order gives the same output; re-solve with prior output is unchanged |
| Case: no anchors | S2 case: one whole-day gap (`deriveGaps` test **exists**) |
| Case: overlapping anchors | S2 case: `status: 'collision'`, both anchors kept, no task lost; S7 collision state; F-07 |
| Case: zero weights | S2 case per ADR-0001: no spare distributed, rest is free |
| Case: all tasks at max | S2 case: remainder is `free`, never stretched (fixture has this for Flashcards); oracle checks `over-max` and `unaccounted-time` |
| Case: impossible minima | S2 case: `deficits` reported, lower priority goes to `unscheduled`, no negative durations |
| Case: tasks unable to fit contiguously | S2 case: `unscheduled` with `no-contiguous-room` |
| Case: split task around lunch | S2 case: fixture `t-pset` is split into two parts either side of Lunch; oracle checks `chunk-too-small` |
| Case: frozen past | S2 property (`fixed-rewritten`, `planned-in-past`); S3 freeze-at-now test |
| Case: overnight horizon | S1 horizon builder test (22:00 to 06:00), S2 case on its `lengthMin` |
| Case: DST transitions | S1 tests: 1380 and 1500 minute days, gap and fold rules, Lord Howe 30-minute shift; S2 runs unchanged on those lengths |
| E2E: create study/gym day | `journey.spec.ts` |
| E2E: move gym, inspect delta | `journey.spec.ts` (specimen test already covers the interaction shape) |
| E2E: undo | `journey.spec.ts` |
| E2E: reload | `journey.spec.ts`: state survives `page.reload()` from IndexedDB |
| E2E: export/import | `journey.spec.ts`: export, clear storage, import, compare |
| Guest offline mode survives API outage | `offline.spec.ts`: sync requests fail, every journey step still passes, status shows offline |
| Backend: owner scoping, two-user RLS | `rls.test.ts` on disposable Postgres; Supabase staging unverified |
| Backend: no silent last-write-wins | `sync.test.ts` and `rls.test.ts` (stale `p_base_revision` changes nothing) |
| Gate 5: complete UI states, accessibility | S7, with fresh captures at 1440x900, 390x844, 768 and 200% zoom |
| Gate 6: reproducible build and handoff | S9; container built and health-checked locally, not deployed |

Design assumptions that need a task-based check are listed as T1 to T5 in EXPERIENCE-STORY.md and are run as agent walkthroughs in stage 04. They are not human research.
