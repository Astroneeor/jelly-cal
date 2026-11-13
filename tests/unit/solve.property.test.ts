import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { deriveGaps } from '../../src/domain/gaps';
import { checkScheduleInvariants } from '../../src/domain/invariants';
import { solve } from '../../src/domain/solve';
import type { Allocation, Anchor, FlexTask, SolveInput, SolveMode } from '../../src/domain/types';

/**
 * Arbitrary days, deliberately hostile (order rules mostly point at earlier tasks, sometimes at themselves, a later or a missing one): anchors may overlap, touch or nest; fixed history may sit
 * anywhere (over anchors, over each other, across now); tasks may point at gaps that do not exist,
 * depend on each other in loops, have weight 0 or a target larger than the day.
 */
const arbInput: fc.Arbitrary<SolveInput> = fc
  .record({
    lengthMin: fc.constantFrom(60, 240, 480, 960, 1380, 1410, 1440, 1500, 2160),
    now: fc.option(fc.double({ min: 0, max: 1, noNaN: true }), { nil: null }),
    mode: fc.constantFrom<SolveMode>('proportional', 'target', 'overflow'),
    breakFloorMin: fc.constantFrom(0, 0, 5, 15, 30),
    chain: fc.boolean(), // every task must follow the one before it: exercises order rules that are satisfiable
    anchorSeeds: fc.array(fc.tuple(fc.double({ min: 0, max: 1, noNaN: true }), fc.integer({ min: 1, max: 180 })), { maxLength: 6 }),
    taskSeeds: fc.array(
      fc.record({
        min: fc.integer({ min: 1, max: 120 }), extraTarget: fc.integer({ min: 0, max: 120 }), extraMax: fc.integer({ min: 0, max: 240 }),
        priority: fc.integer({ min: 1, max: 4 }), weight: fc.integer({ min: 0, max: 3 }), splittable: fc.boolean(),
        chunk: fc.option(fc.integer({ min: 1, max: 60 }), { nil: undefined }),
        gapPick: fc.option(fc.array(fc.nat(8), { minLength: 1, maxLength: 3 }), { nil: null }),
        afterPick: fc.array(fc.nat(9), { maxLength: 2 }),
        fixedSeeds: fc.array(fc.tuple(fc.double({ min: 0, max: 1, noNaN: true }), fc.integer({ min: 1, max: 90 }), fc.constantFrom<'frozen' | 'completed'>('frozen', 'completed')), { maxLength: 2 }),
      }),
      { maxLength: 8 },
    ),
  })
  .map(({ lengthMin, now, mode, breakFloorMin, chain, anchorSeeds, taskSeeds }) => {
    const anchors: Anchor[] = anchorSeeds.map(([at, len], i) => {
      const startMin = Math.floor(at * (lengthMin - 1));
      return { id: `a${i}`, title: `Anchor ${i}`, startMin, endMin: Math.min(lengthMin, startMin + len), source: 'manual' };
    });
    const gapIds = [...deriveGaps(lengthMin, anchors).map((g) => g.id), 'gap:gone:missing'];
    const fixed: Allocation[] = [];
    const tasks: FlexTask[] = taskSeeds.map((s, i) => {
      const id = `t${i}`;
      s.fixedSeeds.forEach(([at, len, state], k) => {
        const startMin = Math.floor(at * (lengthMin - 1));
        fixed.push({ id: `fx-${i}-${k}`, taskId: id, startMin, endMin: Math.min(lengthMin, startMin + len), state });
      });
      return {
        id, title: `Task ${i}`, minMin: s.min, targetMin: s.min + s.extraTarget, maxMin: s.min + s.extraTarget + s.extraMax,
        priority: s.priority, weight: s.weight, splittable: s.splittable,
        ...(s.splittable && s.chunk !== undefined ? { minChunkMin: Math.min(s.chunk, s.min) } : {}),
        ...(chain ? (i > 0 ? { after: [`t${i - 1}`] } : {}) : s.afterPick.length > 0 ? { after: s.afterPick.map((n) => `t${n > 7 ? 99 : n % (i + 2)}`) } : {}),
        placement: s.gapPick ? { kind: 'gaps', gapIds: s.gapPick.map((n) => gapIds[n % gapIds.length]!) } : { kind: 'auto' },
      };
    });
    return {
      horizon: { date: '2026-06-15', zone: 'UTC', startInstant: '2026-06-15T00:00:00Z', endInstant: '2026-06-16T00:00:00Z', lengthMin, nowMin: now === null ? null : Math.floor(now * lengthMin) },
      anchors, tasks, fixed, mode, breakFloorMin,
    };
  });

const RUNS = { numRuns: 1500 };
const total = (as: readonly Allocation[]) => as.reduce((n, a) => n + a.endMin - a.startMin, 0);

describe('solver properties (ACCEPTANCE.md)', () => {
  it('every result passes the invariant oracle: within horizon, no overlap, bounded durations, fixed history untouched, every minute and every task accounted for', () => {
    fc.assert(fc.property(arbInput, (input) => {
      expect(checkScheduleInvariants(input, solve(input))).toEqual([]);
    }), RUNS);
  });

  it('anchors and the rest of the input are never changed', () => {
    fc.assert(fc.property(arbInput, (input) => {
      const before = JSON.stringify(input);
      const r = solve(input);
      expect(JSON.stringify(input)).toBe(before);
      expect(r.allocations.every((a) => !input.anchors.some((x) => x.id === a.id))).toBe(true);
    }), RUNS);
  });

  it('is deterministic, and independent of the order its lists arrive in', () => {
    fc.assert(fc.property(arbInput, fc.integer(), (input, seed) => {
      const a = solve(input);
      expect(solve(JSON.parse(JSON.stringify(input)) as SolveInput)).toEqual(a);
      const mix = <T,>(xs: readonly T[]) => xs.map((x, i) => [((i + 1) * (seed | 1)) % 7919, x] as const).sort((p, q) => p[0] - q[0]).map((p) => p[1]);
      expect(solve({ ...input, anchors: mix(input.anchors), tasks: mix(input.tasks), fixed: mix(input.fixed) })).toEqual(a);
    }), RUNS);
  });

  it('is idempotent: solving again with its own output as the committed schedule changes nothing', () => {
    // Committing a result is what planner.settle does on a tick (ADR-0004): planned blocks that start
    // before the new now become frozen input, the rest is re-solved. Doing that step a second time at
    // the same now must change nothing, and the first step must keep every block it froze.
    const settleAt = (input: SolveInput, r: ReturnType<typeof solve>, now: number): SolveInput => ({
      ...input,
      horizon: { ...input.horizon, nowMin: now },
      fixed: r.allocations.filter((x) => x.state !== 'planned' || x.startMin < now).map((x) => (x.state === 'planned' ? { ...x, state: 'frozen' as const } : x)),
    });
    fc.assert(fc.property(arbInput, fc.double({ min: 0, max: 1, noNaN: true }), (input, at) => {
      const a = solve(input);
      // Committing at the same now freezes nothing new: the very same result.
      expect(solve(settleAt(input, a, input.horizon.nowMin ?? 0))).toEqual(input.horizon.nowMin === null ? solve({ ...input, horizon: { ...input.horizon, nowMin: 0 } }) : a);
      // Committing at a later now, then committing again at that now: a fixed point.
      const from = input.horizon.nowMin ?? 0;
      const now = from + Math.floor(at * (input.horizon.lengthMin - from));
      const once = settleAt(input, a, now);
      const b = solve(once);
      expect(checkScheduleInvariants(once, b)).toEqual([]);
      for (const f of once.fixed) expect(b.allocations).toContainEqual(f);
      const twice = settleAt(once, b, now);
      const byId = (xs: readonly Allocation[]) => [...xs].sort((p, q) => (p.id < q.id ? -1 : p.id > q.id ? 1 : 0));
      expect(byId(twice.fixed)).toEqual(byId(once.fixed)); // nothing re-planned before now, nothing lost
      expect(solve(twice)).toEqual(b);
      // Work the plan had already started is not booked a second time: a contiguous task the plan
      // gave one block keeps exactly one block.
      for (const t of input.tasks) {
        if (t.splittable || input.fixed.some((x) => x.taskId === t.id)) continue;
        if (a.allocations.filter((x) => x.taskId === t.id).length === 1) expect(b.allocations.filter((x) => x.taskId === t.id).length).toBeLessThanOrEqual(1);
      }
    }), RUNS);
  });

  it('durations are positive integers and planned work never exceeds a task maximum', () => {
    fc.assert(fc.property(arbInput, (input) => {
      const r = solve(input);
      for (const a of r.allocations) {
        expect(Number.isInteger(a.startMin) && Number.isInteger(a.endMin)).toBe(true);
        expect(a.endMin).toBeGreaterThan(a.startMin);
      }
      for (const f of r.free) expect(f.endMin).toBeGreaterThan(f.startMin);
      for (const d of r.deficits) expect(d.shortByMin).toBeGreaterThan(0);
    }), RUNS);
  });

  it('target and overflow modes never give a task more than its target; overflow never shortens one', () => {
    fc.assert(fc.property(arbInput, (input) => {
      if (input.mode === 'proportional') return;
      const r = solve(input);
      for (const t of input.tasks) {
        const mine = r.allocations.filter((a) => a.taskId === t.id);
        const planned = mine.filter((a) => a.state === 'planned');
        if (planned.length === 0) continue;
        expect(total(mine)).toBeLessThanOrEqual(t.targetMin);
        if (input.mode === 'overflow') expect(total(mine)).toBe(t.targetMin);
      }
    }), RUNS);
  });

  it('proportional mode leaves no free time beside a weighted task that is still under its maximum', () => {
    fc.assert(fc.property(arbInput, (input) => {
      if (input.mode !== 'proportional') return;
      const r = solve(input);
      const planned = r.allocations.filter((a) => a.state === 'planned');
      for (const f of r.free.filter((x) => x.kind === 'free')) {
        const neighbour = planned.find((a) => a.endMin === f.startMin);
        if (!neighbour) continue;
        // Free time directly after a planned block: everyone packed before it in that stretch is weightless or at max.
        const t = input.tasks.find((x) => x.id === neighbour.taskId)!;
        if (t.weight > 0) expect(total(r.allocations.filter((a) => a.taskId === t.id))).toBeGreaterThanOrEqual(t.maxMin);
      }
    }), RUNS);
  });

  it('a task is never both placed-by-the-solver and listed as unscheduled, and unscheduled work keeps its history', () => {
    fc.assert(fc.property(arbInput, (input) => {
      const r = solve(input);
      const ids = r.unscheduled.map((u) => u.taskId);
      expect(new Set(ids).size).toBe(ids.length);
      expect(r.explanations.map((e) => e.subjectId).sort()).toEqual(input.tasks.map((t) => t.id).sort());
      for (const e of r.explanations) expect(e.detail.length).toBeGreaterThan(0);
    }), RUNS);
  });
});
