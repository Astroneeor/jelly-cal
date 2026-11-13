# ADR-0003: Gaps are named by the anchors on either side

## Status
Accepted (stage 02). `deriveGaps` is implemented and tested in `src/domain/gaps.ts`.

## Context
SPEC: users explicitly choose which gap a task can occupy, or allow auto placement; ambiguous cross-anchor placement must be solved by explicit assignment first. If a gap were identified by clock time or by index, moving an anchor would silently detach tasks from the gap the user chose.

## Decision
- A gap id is `gap:<anchor before | start>:<anchor after | end>`. "After Lunch, before Gym" remains the same gap when either anchor moves.
- `FlexTask.placement` is `{ kind: 'auto' }` or `{ kind: 'gaps', gapIds }`.
- Overlapping or touching anchors produce no gap between them.
- If an anchor edit removes a gap id that tasks are assigned to (an anchor is deleted, or anchors change order), those tasks become `unscheduled` with reason `needs-gap`. They are not auto-placed elsewhere.
- In the UI a gap is always shown by its neighbours ("Lunch → Gym"), never by its id.

## Consequences
- Dragging an anchor resizes gaps without changing any assignment; this is what makes the preview delta small and explainable.
- Reordering two anchors is a larger change than a nudge and can unschedule tasks. The preview must say so before commit.
- Fixed and frozen blocks do not split gaps; they are obstacles inside a gap. This keeps ids stable as the day progresses and blocks get completed.
