# ADR-0004: Every edit is previewed as a draft, committed as a revision

## Status
Accepted (stage 02). The specimen demonstrates the three states with fixture data.

## Context
SPEC: editing an anchor previews the schedule delta before committing; undo and redo; a why-this-moved explanation; never silently rewrite the past; anchor collisions yield a clear state, not disappearing tasks.

## Decision
- State is `{ committed: ScheduleDoc, draft: ScheduleDoc | null, undo: ScheduleDoc[], redo: ScheduleDoc[] }` in one reducer (`src/state/planner.ts`).
- An edit (drag, nudge, form change) creates or replaces `draft`. The solver runs on the draft. `ScheduleDelta = diff(solve(committed), solve(draft))` drives the ribbon preview and the ledger. Nothing is written while a draft exists.
- **Keep** makes the draft the new `committed`, increments `revision`, pushes the old document on `undo`, clears `redo`, then persists (ADR-0005). **Cancel** drops the draft.
- A draft whose solve returns `status: 'collision'` cannot be kept. Both anchors stay drawn and the overlap is named.
- `Explanation` records are produced by the solver for every placed or unscheduled task: a `cause` code and a `detail` sentence built from the numbers by a deterministic explain step. The UI prints `detail` and does not invent reasons. For a draft, the ledger shows the draft's explanations for the subjects in the delta.
- **Past.** On load and on each tick of the now boundary, planned allocations that **start** before `nowMin` become `frozen`, including one that is in progress. A planned allocation therefore never starts in the past, which is what the oracle checks. Frozen and completed allocations are solver input and are returned unchanged. Editing the past is a separate, explicit action on that block.
- Undo restores whole documents, not inverse operations. The revision log in IndexedDB lets undo survive a reload (bounded to the last 50 revisions per day).

## Consequences
- An in-progress block is frozen whole, so it cannot be shortened by a later edit until it ends or the user edits it explicitly. Simple and safe; possibly annoying. To revisit after use.
- Preview costs one extra solve per pointer move; the solver must stay fast enough for that (budget: under 4 ms for 50 tasks, measured in stage 03).
- Whole-document undo is simple and cannot drift, at the price of storing documents rather than diffs. A day is a few kilobytes.
- Undo of an edit made before a sync merge restores a document on top of a newer server revision; it is pushed as a new revision, never as a rollback of the server.
