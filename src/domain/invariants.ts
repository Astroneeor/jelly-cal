import { deriveGaps } from './gaps';
import type { SolveInput, SolveResult } from './types';

export interface Violation {
  readonly code: string;
  readonly message: string;
}

/**
 * Oracle for the ACCEPTANCE.md safety properties. It judges a result against its input
 * without knowing how the result was produced, so the same function checks hand-written
 * fixtures (stage 02) and solver output under fast-check (stage 03).
 *
 * It checks that a schedule is SAFE, not that it is GOOD. A result that lists every task
 * as unscheduled and the whole day as free passes. Quality (a task that fits is placed,
 * shares follow weights, mode semantics) needs example-based solver tests.
 *
 * Rules worth knowing:
 * - Only `planned` allocations are the solver's work. Every non-planned allocation in the
 *   result must be one of `input.fixed`, unchanged. Fixed blocks are history: they may overlap
 *   an anchor or exceed a task's maximum, and that is not the solver's violation.
 * - A planned allocation never starts before `nowMin` (in-progress blocks are frozen, ADR-0004).
 * - A contiguous task never has more than one planned-or-frozen block once the solver has planned any.
 */
export function checkScheduleInvariants(input: SolveInput, result: SolveResult): Violation[] {
  const v: Violation[] = [];
  const add = (code: string, message: string) => v.push({ code, message });
  const { lengthMin, nowMin } = input.horizon;
  const from = nowMin ?? 0;
  const tasks = new Map(input.tasks.map((t) => [t.id, t]));
  const inHorizon = (s: number, e: number) => Number.isInteger(s) && Number.isInteger(e) && s >= 0 && e <= lengthMin && s < e;

  for (const a of input.anchors) {
    if (!inHorizon(a.startMin, a.endMin)) add('anchor-out-of-horizon', `${a.id} ${a.startMin}-${a.endMin}`);
  }
  const seen = new Set<string>();
  const fixedById = new Map(input.fixed.map((f) => [f.id, f]));
  for (const al of result.allocations) {
    if (seen.has(al.id)) add('duplicate-allocation-id', al.id);
    seen.add(al.id);
    if (!inHorizon(al.startMin, al.endMin)) add('allocation-out-of-horizon', `${al.id} ${al.startMin}-${al.endMin}`);
    if (!tasks.has(al.taskId)) add('allocation-unknown-task', `${al.id} -> ${al.taskId}`);
    if (al.state === 'planned') {
      if (al.startMin < from) add('planned-in-past', `${al.id} starts ${al.startMin} before now ${from}`);
      if (fixedById.has(al.id)) add('fixed-rewritten', `${al.id} came back as planned`);
    } else if (!fixedById.has(al.id)) {
      add('invented-fixed', `${al.id} is ${al.state} but was not a fixed input`);
    }
  }
  // Fixed (frozen/completed) allocations must come back unchanged.
  for (const f of input.fixed) {
    const out = result.allocations.find((al) => al.id === f.id);
    if (!out || out.taskId !== f.taskId || out.startMin !== f.startMin || out.endMin !== f.endMin || out.state !== f.state) {
      add('fixed-rewritten', f.id);
    }
  }

  // Overlap. Anchor against anchor is a collision and must be reported exactly.
  // Anything involving a planned allocation is the solver's fault. Fixed history is exempt.
  type Span = { id: string; taskId: string | null; s: number; e: number; kind: 'anchor' | 'planned' | 'fixed' };
  const spans: Span[] = [
    ...input.anchors.map((a) => ({ id: a.id, taskId: null, s: a.startMin, e: a.endMin, kind: 'anchor' as const })),
    ...result.allocations.map((al) => ({ id: al.id, taskId: al.taskId, s: al.startMin, e: al.endMin, kind: al.state === 'planned' ? ('planned' as const) : ('fixed' as const) })),
  ].sort((a, b) => a.s - b.s || a.e - b.e || a.id.localeCompare(b.id));
  const realCollisions = new Map<string, number>();
  for (let i = 0; i < spans.length; i++) {
    for (let j = i + 1; j < spans.length; j++) {
      const a = spans[i]!;
      const b = spans[j]!;
      if (b.s >= a.e) break;
      if (a.kind === 'anchor' && b.kind === 'anchor') realCollisions.set([a.id, b.id].sort().join('|'), Math.min(a.e, b.e) - b.s);
      else if (a.kind === 'planned' || b.kind === 'planned') add('overlap', `${a.id} and ${b.id}`);
    }
  }
  const reported = new Map(result.collisions.map((c) => [[...c.anchorIds].sort().join('|'), c.overlapMin]));
  for (const [pair, min] of realCollisions) {
    if (reported.get(pair) !== min) add('collision-report-mismatch', `${pair} overlaps ${min}, reported ${reported.get(pair) ?? 'nothing'}`);
  }
  for (const pair of reported.keys()) if (!realCollisions.has(pair)) add('collision-report-mismatch', `${pair} reported but does not overlap`);
  if ((result.status === 'collision') !== (realCollisions.size > 0)) add('status-mismatch', result.status);

  // Break floor between adjacent planned blocks of different tasks.
  for (let i = 1; i < spans.length; i++) {
    const a = spans[i - 1]!;
    const b = spans[i]!;
    if (a.kind === 'planned' && b.kind === 'planned' && a.taskId !== b.taskId && b.s - a.e < input.breakFloorMin && b.s >= a.e) {
      add('break-floor-violated', `${a.id} then ${b.id}: ${b.s - a.e} < ${input.breakFloorMin}`);
    }
  }

  // Free and break intervals: really unoccupied, and together with blocks they account for every minute from now on.
  for (const f of result.free) {
    if (!inHorizon(f.startMin, f.endMin) || f.startMin < from) add('free-out-of-horizon', `${f.startMin}-${f.endMin}`);
    for (const s of spans) if (s.s < f.endMin && f.startMin < s.e) add('free-overlaps-block', `${f.startMin}-${f.endMin} with ${s.id}`);
  }
  const cover = [...spans.map((s) => [s.s, s.e] as const), ...result.free.map((f) => [f.startMin, f.endMin] as const)].sort((a, b) => a[0] - b[0]);
  let cursor = from;
  for (const [s, e] of cover) {
    if (e <= cursor) continue;
    if (s > cursor) add('unaccounted-time', `${cursor}-${s} is neither a block, free time nor a break`);
    cursor = Math.max(cursor, e);
  }
  if (cursor < lengthMin) add('unaccounted-time', `${cursor}-${lengthMin} is neither a block, free time nor a break`);
  const freeSorted = [...result.free].sort((a, b) => a.startMin - b.startMin);
  for (let i = 1; i < freeSorted.length; i++) {
    if (freeSorted[i]!.startMin < freeSorted[i - 1]!.endMin) add('free-overlaps-free', `${freeSorted[i]!.startMin}`);
  }

  // Per-task duration bounds, contiguity, chunk size, gap assignment and order.
  const unscheduled = new Set(result.unscheduled.map((u) => u.taskId));
  const deficits = new Map(result.deficits.map((d) => [d.taskId, d.shortByMin]));
  const gaps = deriveGaps(lengthMin, input.anchors);
  for (const id of [...unscheduled, ...deficits.keys()]) if (!tasks.has(id)) add('report-unknown-task', id);
  for (const t of input.tasks) {
    const mine = result.allocations.filter((al) => al.taskId === t.id);
    const planned = mine.filter((al) => al.state === 'planned');
    const total = mine.reduce((n, al) => n + (al.endMin - al.startMin), 0);
    const plannedTotal = planned.reduce((n, al) => n + (al.endMin - al.startMin), 0);
    if (unscheduled.has(t.id)) {
      if (planned.length > 0) add('unscheduled-but-placed', t.id);
      if (deficits.has(t.id)) add('unscheduled-and-deficit', t.id);
      continue;
    }
    // Every task is either placed (possibly short, with a deficit) or listed as unscheduled. Never neither.
    if (mine.length === 0) add('task-vanished', `${t.id} is neither placed nor listed as unscheduled`);
    if (total > t.maxMin && plannedTotal > 0) add('over-max', `${t.id} ${total} > ${t.maxMin}`);
    const short = deficits.get(t.id);
    if (total < t.minMin) {
      if (short !== t.minMin - total) add('unreported-deficit', `${t.id} placed ${total} of min ${t.minMin}`);
    } else if (short !== undefined) add('false-deficit', t.id);
    // A contiguous task is one block. A frozen block is that block already under way, so the solver may
    // not add a planned piece next to it either. (Completed history the user split is not the solver's doing.)
    const frozenCount = mine.filter((al) => al.state === 'frozen').length;
    if (!t.splittable && planned.length > 0 && planned.length + frozenCount > 1) add('contiguous-task-split', `${t.id}: ${frozenCount} frozen + ${planned.length} planned`);
    if (t.splittable && t.minChunkMin !== undefined) {
      for (const al of planned) if (al.endMin - al.startMin < t.minChunkMin) add('chunk-too-small', `${al.id} ${al.endMin - al.startMin} < ${t.minChunkMin}`);
    }
    if (t.placement.kind === 'gaps') {
      const ids = t.placement.gapIds;
      const allowed = gaps.filter((g) => ids.includes(g.id));
      for (const al of planned) {
        if (!allowed.some((g) => al.startMin >= g.startMin && al.endMin <= g.endMin)) add('outside-assigned-gap', al.id);
      }
    }
    for (const dep of t.after ?? []) {
      const depAllocs = result.allocations.filter((al) => al.taskId === dep);
      if (planned.length > 0 && depAllocs.length === 0) add('order-violated', `${t.id} is placed but ${dep} is not`);
      const depEnd = Math.max(-Infinity, ...depAllocs.map((al) => al.endMin));
      const myStart = Math.min(Infinity, ...planned.map((al) => al.startMin));
      if (depEnd > myStart) add('order-violated', `${t.id} starts before ${dep} ends`);
    }
  }
  return v;
}
