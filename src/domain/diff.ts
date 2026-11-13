import type { Allocation, BlockDelta, ScheduleDelta, SolveInput, SolveResult } from './types';

type Side = { readonly input: Pick<SolveInput, 'anchors' | 'tasks'>; readonly result: Pick<SolveResult, 'allocations' | 'unscheduled'> };

const total = (as: readonly Allocation[]) => as.reduce((n, a) => n + a.endMin - a.startMin, 0);
const first = (as: readonly Allocation[]) => Math.min(...as.map((a) => a.startMin));
const planned = (as: readonly Allocation[]) => as.filter((a) => a.state === 'planned').sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);

/**
 * Start delta of a task's blocks. Only planned pieces can move (frozen and completed ones are
 * history and would mask a move), and they are compared piece by piece in time order, so a later
 * piece that shifts is seen even when the first piece and the total stay put. The delta reported is
 * that of the first piece that differs. `null` means no piece moved, appeared or disappeared.
 */
function startDelta(was: readonly Allocation[], now: readonly Allocation[]): number | null {
  const pw = planned(was);
  const pn = planned(now);
  for (let i = 0; i < Math.max(pw.length, pn.length); i++) {
    const w = pw[i];
    const n = pn[i];
    if (w && n && w.startMin === n.startMin && w.endMin === n.endMin) continue;
    if (w && n) return n.startMin - w.startMin;
    return pw.length > 0 && pn.length > 0 ? first(pn) - first(pw) : 0;
  }
  return null;
}

/**
 * What an edit would change (ADR-0004). The solver is memoryless; "Essay gives back 20 minutes"
 * is the difference between two solves and is computed here, never inside the solver.
 * Anchors come first in the order of the edited document, then tasks in its order.
 */
export function diff(before: Side, after: Side): ScheduleDelta {
  const changed: BlockDelta[] = [];
  const oldAnchors = new Map(before.input.anchors.map((a) => [a.id, a]));
  for (const a of after.input.anchors) {
    const o = oldAnchors.get(a.id);
    if (!o) continue;
    const d = { startDeltaMin: a.startMin - o.startMin, durationDeltaMin: a.endMin - a.startMin - (o.endMin - o.startMin) };
    if (d.startDeltaMin !== 0 || d.durationDeltaMin !== 0) changed.push({ subjectId: a.id, kind: 'anchor', ...d });
  }
  const newlyUnscheduled: string[] = [];
  const newlyScheduled: string[] = [];
  const oldTasks = new Set(before.input.tasks.map((t) => t.id));
  for (const t of after.input.tasks) {
    const was = before.result.allocations.filter((a) => a.taskId === t.id);
    const now = after.result.allocations.filter((a) => a.taskId === t.id);
    if (was.length > 0 && now.length > 0) {
      const moved = startDelta(was, now);
      const d = { startDeltaMin: moved ?? 0, durationDeltaMin: total(now) - total(was) };
      if (moved !== null || d.durationDeltaMin !== 0) changed.push({ subjectId: t.id, kind: 'task', ...d });
    } else if (now.length > 0) {
      newlyScheduled.push(t.id);
    } else if (was.length > 0 || !oldTasks.has(t.id)) {
      newlyUnscheduled.push(t.id);
    }
  }
  return { changed, newlyUnscheduled, newlyScheduled };
}
