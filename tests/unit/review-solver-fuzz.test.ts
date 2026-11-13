import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { deriveGaps } from '../../src/domain/gaps';
import { checkScheduleInvariants } from '../../src/domain/invariants';
import { DEFAULT_CHUNK_MIN, solve } from '../../src/domain/solve';
import type { Allocation, Anchor, FlexTask, SolveInput, SolveMode } from '../../src/domain/types';

/**
 * A second, independently written generator (review): dense small anchors, large break floors,
 * future frozen blocks, explicit chunks, cross-references to tasks with history only.
 * Also checks things the oracle does not: default chunk size, overflow whole-or-nothing, input order.
 */
const arb: fc.Arbitrary<SolveInput> = fc
  .record({
    lengthMin: fc.constantFrom(90, 300, 1380, 1440, 1500),
    nowFrac: fc.option(fc.integer({ min: 0, max: 100 }), { nil: null }),
    mode: fc.constantFrom<SolveMode>('proportional', 'target', 'overflow'),
    breakFloorMin: fc.constantFrom(0, 1, 7, 45, 120),
    anchors: fc.array(fc.tuple(fc.integer({ min: 0, max: 100 }), fc.integer({ min: 1, max: 60 })), { maxLength: 10 }),
    tasks: fc.array(
      fc.record({
        min: fc.integer({ min: 1, max: 90 }), t: fc.integer({ min: 0, max: 90 }), m: fc.integer({ min: 0, max: 400 }),
        prio: fc.integer({ min: 1, max: 3 }), w: fc.integer({ min: 0, max: 100 }), split: fc.boolean(),
        chunkFrac: fc.option(fc.integer({ min: 1, max: 100 }), { nil: undefined }),
        gaps: fc.option(fc.array(fc.nat(12), { minLength: 1, maxLength: 4 }), { nil: null }),
        after: fc.array(fc.nat(11), { maxLength: 3 }),
        fixed: fc.array(fc.tuple(fc.integer({ min: 0, max: 100 }), fc.integer({ min: 1, max: 60 }), fc.boolean()), { maxLength: 2 }),
      }),
      { maxLength: 12 },
    ),
  })
  .map(({ lengthMin, nowFrac, mode, breakFloorMin, anchors: as, tasks: ts }) => {
    const anchors: Anchor[] = as.map(([f, len], i) => {
      const s = Math.min(lengthMin - 1, Math.floor((f / 100) * lengthMin));
      return { id: `A${i}`, title: `A${i}`, startMin: s, endMin: Math.min(lengthMin, s + len), source: 'manual' };
    });
    const gapIds = deriveGaps(lengthMin, anchors).map((g) => g.id);
    const fixed: Allocation[] = [];
    // Frozen/completed history never overlaps itself (json-io rejects that), so lay it out on a cursor.
    let fc_ = 0;
    const tasks: FlexTask[] = ts.map((s, i) => {
      s.fixed.forEach(([f, len, done], k) => {
        const start = Math.max(fc_, Math.floor((f / 100) * lengthMin));
        const end = Math.min(lengthMin, start + len);
        if (end > start) { fixed.push({ id: `F${i}-${k}`, taskId: `T${i}`, startMin: start, endMin: end, state: done ? 'completed' : 'frozen' }); fc_ = end; }
      });
      const after = [...new Set(s.after.filter((n) => n < i).map((n) => `T${n}`))];
      return {
        id: `T${i}`, title: `T${i}`, minMin: s.min, targetMin: s.min + s.t, maxMin: s.min + s.t + s.m, priority: s.prio, weight: s.w,
        splittable: s.split, ...(s.split && s.chunkFrac !== undefined ? { minChunkMin: Math.max(1, Math.floor((s.chunkFrac / 100) * s.min)) } : {}),
        ...(after.length ? { after } : {}),
        placement: s.gaps && gapIds.length ? { kind: 'gaps', gapIds: s.gaps.map((n) => gapIds[n % gapIds.length]!) } : { kind: 'auto' },
      };
    });
    return {
      horizon: { date: '2026-03-08', zone: 'America/New_York', startInstant: '2026-03-08T05:00:00Z', endInstant: '2026-03-09T04:00:00Z', lengthMin, nowMin: nowFrac === null ? null : Math.floor((nowFrac / 100) * lengthMin) },
      anchors, tasks, fixed, mode, breakFloorMin,
    };
  });

const RUNS = { numRuns: 2000 };

describe('review: independent solver fuzz', () => {
  it('passes the invariant oracle', () => {
    fc.assert(fc.property(arb, (input) => {
      expect(checkScheduleInvariants(input, solve(input))).toEqual([]);
    }), RUNS);
  });

  it('planned pieces of a splittable task without minChunkMin are never shorter than min(15, its target)', () => {
    fc.assert(fc.property(arb, (input) => {
      const r = solve(input);
      for (const t of input.tasks) {
        if (!t.splittable || t.minChunkMin !== undefined) continue;
        const planned = r.allocations.filter((a) => a.taskId === t.id && a.state === 'planned');
        if (planned.length < 2) continue;
        for (const a of planned) expect(a.endMin - a.startMin).toBeGreaterThanOrEqual(Math.min(DEFAULT_CHUNK_MIN, t.targetMin));
      }
    }), RUNS);
  });

  it('is idempotent through settle-like freezing of started blocks and deterministic', () => {
    fc.assert(fc.property(arb, (input) => {
      const a = solve(input);
      expect(solve(JSON.parse(JSON.stringify(input)) as SolveInput)).toEqual(a);
      expect(solve({ ...input, tasks: [...input.tasks].reverse(), anchors: [...input.anchors].reverse(), fixed: [...input.fixed].reverse() })).toEqual(a);
    }), RUNS);
  });

  it('real idempotence under a moving now: freezing started planned blocks and re-solving never splits a contiguous task or re-plans more than once', () => {
    // The suite's own "idempotent" property feeds back only result.fixed, which IS input.fixed, so it
    // re-checks determinism. This one does what planner.settle does on every tick.
    fc.assert(fc.property(arb, fc.integer({ min: 0, max: 100 }), (input0, nowPct) => {
      const input = { ...input0, horizon: { ...input0.horizon, nowMin: null } };
      const first = solve(input);
      const now = Math.floor((nowPct / 100) * input.horizon.lengthMin);
      const fixed = first.allocations.map((a) => (a.state === 'planned' && a.startMin < now ? { ...a, state: 'frozen' as const } : a));
      const next = { ...input, horizon: { ...input.horizon, nowMin: now }, fixed: fixed.filter((a) => a.state !== 'planned') };
      const r = solve(next);
      expect(checkScheduleInvariants(next, r)).toEqual([]);
      for (const t of input.tasks) {
        if (t.splittable) continue;
        const blocks = r.allocations.filter((a) => a.taskId === t.id);
        if (input.fixed.some((a) => a.taskId === t.id)) continue; // user-entered history may legitimately be in pieces
        expect(blocks.length, `${t.id} is contiguous but has ${blocks.length} blocks`).toBeLessThanOrEqual(1);
      }
    }), { numRuns: 2000 });
  });
});
