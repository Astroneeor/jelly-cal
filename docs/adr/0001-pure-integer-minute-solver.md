# ADR-0001: The solver is a pure function over integer minutes

## Status
Accepted (stage 02). Not yet implemented; `src/domain/types.ts` and `src/domain/invariants.ts` fix the contract.

## Context
SPEC requires a deterministic scheduling engine, not an LLM. ACCEPTANCE requires property tests: blocks within the horizon, anchors unchanged, no overlap, bounded durations, deterministic and idempotent output. Floating-point shares and `Date` arithmetic both make those properties hard to hold.

## Decision
- `solve(input: SolveInput): SolveResult` is pure. It imports nothing from the browser, `Date`, storage or React. Same input, same output, byte for byte.
- All times inside the solver are **integer minutes elapsed since the horizon start** (`Minutes`). Zones and instants are converted at the edge (ADR-0002).
- Ordering is total: tasks sort by `priority`, then order constraints, then `id`. No step may depend on object key order or `Array.sort` stability over equal keys.
- Obstacles first. Anchors, `fixed` allocations and everything before `nowMin` are not available. Fixed allocations are copied to the output unchanged.
- **Placement pass.** Tasks are taken one at a time in the total order above. Each reserves time in gaps, and later tasks see only what is left.
  - Candidate gaps are the task's assigned gaps, or every gap for `auto`, in time order.
  - A **contiguous** task takes the first candidate gap that still holds its target. If none does, the first that holds its minimum (it gets what is there). If none does, it gets a `Deficit` when the largest remaining piece is at least 15 minutes, otherwise it is `unscheduled` (`no-gap-assigned-fits` for assigned tasks, `no-contiguous-room` for auto).
  - A **splittable** task walks its candidate gaps in order, reserving pieces of at least `minChunkMin`, until its target is reached. Short of its minimum it gets a `Deficit`; with nothing placed it is `unscheduled`.
  - In `overflow` mode a task that cannot reach its target whole is `unscheduled` instead of reduced.
  - Because higher priority reserves first, impossible minimums fall on lower-priority work.
  - A `breakFloorMin` is reserved between two adjacent planned blocks of different tasks in the same gap. It is not applied next to anchors or fixed blocks. It is returned as a `free` interval of kind `break`.
  - Within a gap, blocks are laid out in the same total order, packed toward the start of the gap.
- **Spare pass**, per gap, on what the placement pass left unreserved:
  - `proportional`: water-fill by `weight` among the tasks placed in that gap, capped at each task's `maxMin` (counting its time in other gaps); capped tasks drop out and the remainder is re-shared.
  - `proportional`, amended in QA 04: an open gap where nothing was placed is then shared by weight among *splittable* tasks with weight above 0 that are under `maxMin`, already have a piece, and may use that gap (respecting assigned gaps, order constraints, chunk size and break floors). Before this amendment such a gap stayed free while a weighted task was under its maximum, which contradicted SPEC ("extra time distributed by weight within bounds"). Contiguous tasks never gain a second piece.
  - `target` and `overflow`: nothing is distributed.
  - What is still unreserved is returned as a `free` interval of kind `free`. Durations are never negative and never pushed past a bound.
- The result accounts for every minute from `nowMin` to the end: anchor, allocation, break or free.
- Integer division uses largest remainder; ties go to the lower `id`.
- **Zero weights.** A task with weight 0 never receives spare time. If every task in a gap has weight 0, nothing is distributed and the gap's spare time is `free`. Weights are never silently replaced with 1.
- The solver is memoryless. A task's share after an edit is computed from scratch, not as a change to its previous share. "Essay gives back 20 minutes" is the difference between two solves, produced by `diff`, not something the solver knows.
- **Idempotence.** Feeding a result's planned allocations back as the previous schedule with the same input yields the same result. The solver does not read prior planned allocations at all; only `fixed` ones are input.
- Granularity is 1 minute in the solver. The UI snaps edits to 5 minutes.

## Consequences
- The acceptance safety properties can be checked by `checkScheduleInvariants` with fast-check on arbitrary inputs, without mocking time. The oracle does not judge quality (it accepts a day with everything unscheduled); placement and share rules need example tests.
- Proportional shares are not exactly proportional after integer rounding; the error is under one minute per task and is deterministic.
- This is a greedy first-fit method, not a global optimum. An auto task takes the first gap that fits even if a later one would leave a better day, and a splittable task fills gaps in time order. That is a stated limit, explained to the user through `Explanation`, not hidden.
- `src/fixtures/studyGymDay.ts` is a day worked by hand from these rules, with the arithmetic in its comments. The solver should reproduce it; a difference means either the solver or this ADR is wrong and must be resolved in writing.
- If invariants fail in stage 03, UI work stops until the solver is repaired (SPEC).
