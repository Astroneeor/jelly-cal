# Jelly Timeline: QA (stage 04, verify)

Date: 2026-11-13. Branch `overnight/jelly-timeline`. Host: Linux, Node 22.23.4, headless Chromium (Playwright 1.65.0), Docker with local `postgres:16-alpine` (never pulled).

## How this stage was run

1. **Baseline.** All stage-03 checks were rerun first, with no changes. Everything passed (`.overnight/runner-evidence/04-baseline-*.log`), so nothing below is a pre-existing failure.
2. **Two independent adversarial reviewers.** Neither had written the code. One reviewed the solver, time zones, ICS and JSON import; the other reviewed state, storage, sync, SQL/RLS, scripts and the bundle. Each was told to *prove* defects with failing tests, not to agree. They confirmed **15 code defects and 3 SQL privilege gaps** and flagged one property test as tautological.
3. **Fixes in two git worktrees with disjoint files**, solver/adapters and state/sync/SQL, merged by the integrator. The reviewer tests were kept as regression tests. The coders changed them only to adapt to new call signatures (diffs inspected; no assertion was weakened).
4. **A third independent re-review** of the riskiest new code: `commit_schedule` is now SECURITY DEFINER, and undo/redo was rewritten. The SQL held up, with its guard now in `pgtest.sh`. The re-review confirmed **6 more state/sync defects**, all fixed in a third worktree with their repro tests.
5. **Fourth independent re-review (stage-04 attempt 2)** of the Q1–Q6 fixes (commit 634999a), which no one had reviewed. It confirmed **2 more defects with failing tests**, RR4-1 and RR4-2, and suspected a third, RR4-3. All three were fixed in a worktree and merged as 5b42006. The reviewer's tests failed before the fix and pass after it.
6. **Final full rerun** of every check, listed below, plus an agent-driven keyboard and phone walkthrough. The logs are `.overnight/runner-evidence/04-final-*.log`; the earlier `04-*.log` logs come from attempt 1.

## Checks (final run)

| Check | Command | Result | Evidence |
|---|---|---|---|
| Clean install | `npm ci` | exit 0 | `.overnight/runner-evidence/04-final-npm-ci.log` |
| Typecheck | `npm run typecheck` | exit 0 | `04-final-typecheck.log` |
| Unit: solver properties and cases, time/DST, ICS, JSON, store, sync, planner, reviewer and re-reviewer repros | `npm test` | **334/334 pass** (244 at baseline, 329 after attempt 1) | `04-final-unit.log` |
| Production build | `npm run build` | exit 0 | `04-final-build.log` |
| SQL: migration, two-user RLS (201 assertions), Supabase default-privilege model, privilege matrix, SECURITY DEFINER re-review, rollback, re-apply | `bash scripts/pgtest.sh` | pass | `04-final-rls.log` |
| Browser: study/gym journey, drag/collision, modes, files, storage blocked, unreadable day, DST, layout at 1440/390/768/200%, API outage with sync configured | `npx playwright test` | **42/42 pass** (desktop, phone, sync-build) | `04-final-e2e.log` |
| Keyboard-only and phone walkthrough with screenshots | `npm run build && node scripts/qa-walkthrough.mjs` | pass | `04-final-walkthrough.log`, `docs/qa/walkthrough.json`, `docs/qa/*.png` |
| Design validator | `node scripts/validate-design.mjs` | pass | `04-final-validate-design.log` |

## Defects found and fixed

### Solver, time and file adapters (reviewer 1)

| # | Defect | Fix | Proving test |
|---|---|---|---|
| S1 | A contiguous task got a second block once the now boundary froze its start (it was split on every clock tick) | `solve.ts`: no planned block next to a frozen piece of a contiguous task; a shortfall becomes a deficit. The oracle (`invariants.ts`) now counts frozen pieces too | `review-solver-semantics`, `review-solver-fuzz` (moving now) |
| S2 | The preview hid a moved block when the task also had an earlier completed block, or when a later piece of a split task moved | `diff.ts` compares planned pieces one by one | `review-solver-diff`, new case |
| S3 | A hidden 15-minute floor overrode the user's minimum (min 10 could not use a 12-minute gap) | The user minimum is the floor; the no-sliver rule applies only once history covers the minimum. Explanations quote the real minimum | `review-solver-semantics` |
| S4 | JSON import accepted instants without a zone or with an offset, so the verdict depended on the host zone and ICS export wrote an invalid DTSTAMP | Strict `…Z` UTC ISO-8601 with a calendar round-trip check | `review-solver-json` |
| S5 | Revisions above `MAX_SAFE_INTEGER` were accepted (`r + 1 === r`) | Integer 1..MAX_SAFE_INTEGER | `review-solver-json` |
| S6 | Two UID-less ICS events at the same time got the same anchor id, which then broke JSON round-trips | Hash start/end/duration/summary, plus a de-duplicating suffix | `review-solver-ics` |
| S7 | `DURATION:P1D` was treated as 24 h across DST | D/W are nominal calendar days in the event zone (RFC 5545 §3.3.6) | `review-solver-ics` |
| S8 | Cancelled events were imported as fixed points | `STATUS:CANCELLED` and `TRANSP:TRANSPARENT` are skipped and reported | `review-solver-ics`, `ics.test.ts` |
| S9 | A hostile ICS file produced an unbounded issue list | Capped at 100 plus an "and N more" line | `review-solver-ics` |
| S10 | Proportional mode left a whole open gap free while a weighted task was under its maximum | Empty open stretches are shared by weight among splittable tasks (assigned gaps, order, chunk and breaks respected). ADR-0001 amended | `review-solver-semantics`, new cases |
| S11 | The "idempotent" property only re-checked determinism (tautology) | It now freezes at a later now and re-solves: frozen blocks survive, a second pass changes nothing, and contiguous tasks stay whole | `solve.property.test.ts` |

### State, storage, sync and SQL (reviewer 2)

| # | Defect | Fix | Proving test |
|---|---|---|---|
| R1 | Undoing "clear block" erased a later block that really ran under the same derived id | Undo/redo replay only the step's own history edits from current history; blocks are matched by task+start+end | `review-state-planner` R1 |
| R2 | Undoing "add task" after its block started deleted that history | The task is kept as a history record; only an explicit delete removes history | R2 |
| R3 | Undoing an import or "take theirs" leaked the other file's history and produced overlapping frozen blocks | Whole-document steps; `historyProblems()` checks for overlap, duplicates and orphans (including in a randomised sequence test) | R3 |
| R4 | After a reload, clock-only revisions became undo steps | Revision kinds (edit/replace/undo/redo/tick/open) are stored, and stacks are rebuilt from them | R4 |
| R5 | Two tabs: a stale tab's later edit silently overwrote the other tab's save | Compare-and-swap on the expected stored revision; a stale tab is told to reload | R5 |
| R6 | **Switching accounts on one device could overwrite the other account's server day without a conflict** | Sync base keyed by account+day; no base means create-or-conflict | `review-state-sync` R6 |
| P1 | Under Supabase default privileges, `authenticated` kept TRUNCATE (which bypasses RLS), REFERENCES and TRIGGER, plus UPDATE/DELETE on the revision log | `revoke all` before minimal grants | `review-10-privileges.sql` (now in `pgtest.sh`) |
| P2 | Owners could update `schedules.revision`/`doc` directly, bypassing validation and the revision check | Schedule tables are read-only to owners; `commit_schedule` is SECURITY DEFINER with an empty `search_path`, owner only from `auth.uid()`, EXECUTE only for `authenticated`. ADR-0006 amended | same, plus `10_rls.sql` §12 |
| P3 | A forged future revision row wedged `commit_schedule` with an unhandled unique violation | Skip used numbers; collisions return a conflict | `10_rls.sql` §13 |

Also fixed: importing into a day still loading raced the load; `replaceUnreadable` did not check the day was still open; `useSync` read the whole `import.meta.env` (now only the two named keys).

### Re-review of the fixes (reviewer 3)

| # | Defect | Fix | Proving test |
|---|---|---|---|
| Q1 | **A stale tab could push older content over newer content on the server** (the sync base is shared by tabs) | `pushDay` pushes only the newest locally stored revision; otherwise `stale-local` with a reload message | `rereview-state`, `state2-fixes` |
| Q2 | Undo/redo of an import rebuilt history from the old plan: real blocks dropped, blocks that never ran invented | `applyReplace` keeps history recorded since and plans the rest from now | `rereview-state`, strengthened `planner.test.ts` |
| Q3 | `replaceUnreadable` overwrote a record another tab had already made readable | Compare-and-swap on "still unreadable"; the UI explains and shows the day | `rereview-idb-upgrade`, `state2-fixes` |
| Q4 | The same clock tick written by two tabs wedged the second tab's saving | An identical stored copy counts as saved; a refused tick-only save reloads | `rereview-state` |
| Q5 | Blocks that started while the app was closed were frozen in memory but never saved | Journaled as a tick revision on open | `rereview-state` |
| Q6 | Revisions from a newer build left in the log disabled undo after reload | `history()` stops at the first unreadable entry; the old log is set aside, not deleted | `rereview-idb-upgrade` |

Also fixed: a push conflict whose server copy has identical content is recorded as the base rather than raising a dialog. This is equality, not last-write-wins. A revision already synced is not pushed again on load.

### Re-review of Q1–Q6 (reviewer 4, attempt 2)

| # | Defect | Fix | Proving test |
|---|---|---|---|
| RR4-1 | **Undo after a redo of an import or "take theirs" dropped real history.** Blocks that ran after the adopt, or blocks of my own plan that ran while the adopt was undone, were deleted, because `applyReplace` treated everything in the step's `after` doc as that document's own history (Q2 fix incomplete) | A replace step records each side's own history once, at the original replacement (`ReplaceOwn`). Undo, redo and stacks rebuilt from the log all carry it, so blocks recorded later are never dropped | `rr4-review.test.ts`: two in-session cases and one after-reload case |
| RR4-2 | **Stale-tab push race (Q1 fix incomplete).** `pushDay` checked "newest locally" and then read the shared sync base. A tab that saved and synced between those two reads let the stale tab push older content on the new base, and the server accepted it | The base is read before the stale-local check. A later save in another tab now makes this push a server conflict; an earlier one makes this tab stale-local | `rr4-review.test.ts` race test |
| RR4-3 | (Suspected by reading the code; the hook is not unit-testable without jsdom.) After a user edit was refused as stale, a later lone clock tick could auto-reload the day and silently drop the edit and its message | `reloadsOnStale` takes a "user write refused" flag, tracked per day until the day is shown again | `rr4-review.test.ts` (pure function); the hook wiring is covered only by review, not by a test |

### Found by the integrator

- **Keyboard focus ring vanished** when Tab reached the calendar-picker button inside the header date field. The host input matched neither `:focus` nor `:focus-visible`; seen in a cropped screenshot. Fixed with `:focus-within` on text-entry inputs (`src/ui/app.css`). The walkthrough now fails if any Tab stop lacks a visible ring.

## Deliberate behaviour changes (not regressions)

- **Shared evening spare (S10).** In the study/gym journey, "Problem set" (splittable, priority 1, max 3 h 30) now also gets 18:00–18:45 after Gym, reaching its maximum, instead of leaving the evening free. The UI explains this ("Plus 45 min of the 5 h spare in Gym → end of day … at its 3 h 30 maximum"). The hand-worked e2e expectations were recomputed: moving Gym now adjusts 2 blocks, and the delta list has 3 entries. These are exact new assertions, not loosened ones.
- **Contiguous task frozen short (S1).** It keeps one block. A shortfall below its minimum is a deficit, and the remainder is never booked as a second block. Two old solver cases asserted the split itself and were corrected.
- **Owners can no longer write schedule tables directly.** All writes go through `commit_schedule`. A side effect: there is no server-side delete path for synced days yet (SPEC does not require one; recorded for stage 06).
- **Bases saved by the previous build without an account are ignored.** Already-synced days push once as base 0. If the server copy is identical, that is recorded silently; if it differs, the user gets a conflict choice.

## Walkthrough (agent-driven, headless Chromium; not human research)

- **Keyboard only, 1440×900:** from page load to a planned study/gym day took **10 key presses** (~0.35 s wall time in the harness). Moving Gym 30 min with arrow keys, reading the preview, keeping it and undoing took 25 keys in total. Every Tab stop showed a visible ring after the fix. Screenshots: `docs/qa/kbd-1440-first-day.png`, `docs/qa/kbd-1440-preview.png`.
- **Phone 390×844 (touch emulation):** a planned day took **1 tap**; selecting a block and opening the drawer took 2 taps; no horizontal scroll (scrollWidth 390). The only controls under 44 px are the two 1×1 `sr-only` file inputs, whose visible labels are full-size buttons. Screenshots: `docs/qa/phone-390-first-day.png`, `docs/qa/phone-390-why.png`.
- **User control and undo:** every schedule-changing edit is a preview with Keep/Cancel or an immediate Undo. Collisions cannot be kept. Undo survives reload (R4/Q6).
- **Misleading copy:** a partially successful ICS import that skipped cancelled events uses the "problem" styling, though the events it could import were added. This is minor and left for stage 05.
- **Animation:** motion is not needed to understand anything. The reduced-motion e2e test confirms the delta is still stated in words.

### Visual observations for stage 05 (seen in screenshots, not fixed here)

- The "break · 10 min" label overlaps the bottom edge of a short block above it (`kbd-1440-preview.png`, Problem set 13:15–13:57).
- On the phone, the tap in the walkthrough left a text selection highlight in the drawer's explanation (`phone-390-why.png`). This may be an emulation artifact; it was not checked on a device.
- Stage 03 note: on a phone the collision view hides both anchors' times behind an "overlaps" chip.

## Checked and found sound (by the reviewers, with tests or evidence)

- **Solver safety:** two independent fuzzers, including 20,000 moving-now runs, found no blocks outside the horizon, no overlap, no anchor mutation, no rewritten history and no non-determinism. The water-fill and largest-remainder math leaks no minutes.
- **Time zones:** 23/25-hour days (New York, London), Lord Howe's 30-minute shifts, a Santiago day with no midnight, overnight across fall-back, and the spring-forward gap. Kept as `review-solver-zone.test.ts`.
- **RLS:** forced on all six tables, with composite owner foreign keys. `owner_id` cannot be spoofed, and B gets the same "unknown schedule" answer for A's id as for a nonexistent one, so A's day is not revealed. Temp-table and `search_path` shadowing attempts against the definer function failed. The rollback is complete.
- **Bundle:** no service-role secret in `dist/` or `dist-sync/`; only the public URL and anon key names (also asserted by `sync.spec.ts`).
- **XSS and shell:** no `dangerouslySetInnerHTML`/`innerHTML`; ICS export escapes text; scripts quote variables and bind to loopback; `pgtest.sh` uses `--pull never`, a lane-named container, no ports and no volumes.

## Not verified (and not claimed)

- **No real Supabase project.** Auth, PostgREST and the `commit_schedule` RPC over HTTP are untested. RLS and privileges were tested on plain Postgres 16 with a Supabase auth shim and a model of Supabase's default privileges. That `postgres` on a real project can own a SECURITY DEFINER function that bypasses RLS is believed, not checked.
- The sync conflict chooser and the cross-tab and cross-account flows are tested at unit level with a fake transport and stores. No browser test exercises them against a server, and none opens two real tabs.
- **Browser coverage:** only Chromium headless. WebKit, Firefox, real phones, hardware touch dragging, screen readers and 200% zoom on a device are untested.
- The Q1–Q6 fixes were re-reviewed (reviewer 4). The **RR4 fixes themselves have not been independently re-reviewed**; they are covered by the reviewer's failing-then-passing tests and the full suite. Only the pure decision of the RR4-3 wiring in `useDay.ts` is unit-tested.
- **Known gaps still open:**
  - A splittable task without a chunk size still uses a 15-minute default chunk.
  - Adopting or importing a day freezes the incoming plan's blocks that start before now as history.
  - A failed (non-stale) local save loses its revision kind.
  - There is no per-user storage cap on the server.
  - With two devices, each block start can create a server revision on each device; conflicts are surfaced, never auto-resolved, but frequent prompts are possible.
- Human task-based testing has not been done; the walkthrough above is an agent script.
- Live Google Calendar remains a disabled adapter by design.
