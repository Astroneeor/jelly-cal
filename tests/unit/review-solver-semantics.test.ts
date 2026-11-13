import { describe, expect, it } from 'vitest';
import { checkScheduleInvariants } from '../../src/domain/invariants';
import { solve } from '../../src/domain/solve';
import type { Anchor, FlexTask, ScheduleDoc, SolveInput, SolveResult } from '../../src/domain/types';
import { settle } from '../../src/state/planner';

const anchor = (id: string, startMin: number, endMin: number): Anchor => ({ id, title: id, startMin, endMin, source: 'manual' });
const task = (id: string, over: Partial<FlexTask> = {}): FlexTask => ({
  id, title: id, targetMin: 60, minMin: 30, maxMin: 120, priority: 1, weight: 1, splittable: false, placement: { kind: 'auto' }, ...over,
});
const day = (over: Partial<SolveInput> = {}, lengthMin = 600): SolveInput => ({
  horizon: { date: '2026-06-15', zone: 'UTC', startInstant: '2026-06-15T08:00:00Z', endInstant: '2026-06-15T18:00:00Z', lengthMin, nowMin: null },
  anchors: [], tasks: [], fixed: [], mode: 'proportional', breakFloorMin: 0, ...over,
});
const run = (i: SolveInput): SolveResult => {
  const r = solve(i);
  expect(checkScheduleInvariants(i, r)).toEqual([]);
  return r;
};
const total = (r: SolveResult, id: string) => r.allocations.filter((a) => a.taskId === id).reduce((n, a) => n + a.endMin - a.startMin, 0);

describe('review: the user-set minimum is the floor, not a hidden 15-minute constant (solve.ts:173 DEFICIT_FLOOR_MIN)', () => {
  it('a contiguous task whose 10-minute minimum fits a 12-minute gap is placed, not dropped', () => {
    // Day: 0-100 busy, 12 min open, 112-600 busy.
    const r = run(day({ mode: 'target', anchors: [anchor('a', 0, 100), anchor('b', 112, 600)], tasks: [task('call', { targetMin: 30, minMin: 10, maxMin: 30 })] }));
    expect(r.unscheduled).toEqual([]);
    expect(total(r, 'call')).toBe(12);
  });

  it('a 10-minute target with a 5-minute minimum can shrink into an 8-minute gap', () => {
    const r = run(day({ mode: 'target', anchors: [anchor('a', 0, 100), anchor('b', 108, 600)], tasks: [task('tidy', { targetMin: 10, minMin: 5, maxMin: 10 })] }));
    expect(r.unscheduled).toEqual([]);
    expect(total(r, 'tidy')).toBe(8);
  });
});

describe('review: proportional fill (SPEC: extra time distributed by weight within bounds)', () => {
  it('a splittable, weighted task under its maximum does not leave a whole open gap free', () => {
    // Gaps 0-60 and 120-600. The task's target fits the first gap exactly, so the spare pass never
    // offers it the 480 empty minutes of the second gap, although it may split and is 180 under max.
    const r = run(day({ anchors: [anchor('lunch', 60, 120)], tasks: [task('study', { targetMin: 60, minMin: 30, maxMin: 240, splittable: true })] }));
    expect(total(r, 'study')).toBe(240);
  });
});

describe('review: a contiguous task stays contiguous when the now boundary freezes it (solve.ts:140-183)', () => {
  // Gaps 0-40 and 100-150. Contiguous task: target 60, min 30. No 60-minute stretch exists, so it is
  // placed short in 0-40 (hit-min). Once now passes its start, settle freezes 0-40; the re-solve then
  // sees 40 "already done", needs 20 more, and books a SECOND block for a task that may not be split.
  const input = day({ mode: 'target', anchors: [anchor('a', 40, 100), anchor('b', 150, 600)], tasks: [task('essay', { targetMin: 60, minMin: 30, maxMin: 60 })] });

  it('before now: one short block, as expected', () => {
    const r = run(input);
    expect(r.allocations.filter((a) => a.taskId === 'essay').map((a) => [a.startMin, a.endMin])).toEqual([[0, 40]]);
  });

  it('after its start is frozen: still one block', () => {
    const first = run(input);
    const frozen = first.allocations.map((a) => ({ ...a, state: 'frozen' as const }));
    const r = run({ ...input, horizon: { ...input.horizon, nowMin: 10 }, fixed: frozen });
    const blocks = r.allocations.filter((a) => a.taskId === 'essay').map((a) => [a.startMin, a.endMin]);
    expect(blocks).toEqual([[0, 40]]);
  });
  it('end to end through planner.settle (the tick path): the essay is not booked twice', () => {
    const doc: ScheduleDoc = {
      schemaVersion: 1, id: 'd', revision: 1, horizon: { date: input.horizon.date, zone: input.horizon.zone, startInstant: input.horizon.startInstant, endInstant: input.horizon.endInstant, lengthMin: input.horizon.lengthMin },
      mode: input.mode, breakFloorMin: 0, anchors: input.anchors, tasks: input.tasks, allocations: [],
    };
    const later = settle(settle(doc, null), 10);
    expect(later.allocations.filter((a) => a.taskId === 'essay')).toHaveLength(1);
  });
});
