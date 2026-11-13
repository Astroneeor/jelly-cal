import { describe, expect, it } from 'vitest';
import { diff } from '../../src/domain/diff';
import { checkScheduleInvariants } from '../../src/domain/invariants';
import { placementOrder, solve } from '../../src/domain/solve';
import type { Allocation, Anchor, FlexTask, SolveInput, SolveResult } from '../../src/domain/types';
import { base, gymMoved, gymMoveDelta, input, movedInput } from '../../src/fixtures/studyGymDay';

const anchor = (id: string, startMin: number, endMin: number): Anchor => ({ id, title: id.toUpperCase(), startMin, endMin, source: 'manual' });
const task = (id: string, over: Partial<FlexTask> = {}): FlexTask => ({
  id, title: id, targetMin: 60, minMin: 30, maxMin: 120, priority: 1, weight: 1, splittable: false, placement: { kind: 'auto' }, ...over,
});
const day = (over: Partial<SolveInput> & { lengthMin?: number; nowMin?: number | null } = {}): SolveInput => {
  const { lengthMin = 600, nowMin = null, ...rest } = over;
  return {
    horizon: { date: '2026-06-15', zone: 'UTC', startInstant: '2026-06-15T08:00:00Z', endInstant: '2026-06-15T18:00:00Z', lengthMin, nowMin },
    anchors: [], tasks: [], fixed: [], mode: 'proportional', breakFloorMin: 0, ...rest,
  };
};
/** Solve, and fail the test on any safety violation, so every example is also an oracle check. */
const run = (i: SolveInput): SolveResult => {
  const r = solve(i);
  expect(checkScheduleInvariants(i, r)).toEqual([]);
  return r;
};
const blocks = (r: SolveResult, taskId: string) => r.allocations.filter((a) => a.taskId === taskId).map((a) => [a.startMin, a.endMin]);
const total = (r: SolveResult, taskId: string) => r.allocations.filter((a) => a.taskId === taskId).reduce((n, a) => n + a.endMin - a.startMin, 0);
const why = (r: SolveResult, id: string) => r.explanations.find((e) => e.subjectId === id)!;
const facts = (r: SolveResult) => ({ status: r.status, allocations: r.allocations, free: r.free, unscheduled: r.unscheduled, deficits: r.deficits, collisions: r.collisions });

describe('the hand-worked study/gym day (ARCHITECTURE: the solver must reproduce the fixture)', () => {
  it('reproduces the base day exactly: every block, break, free interval and the unscheduled list', () => {
    expect(facts(run(input))).toEqual(facts(base));
  });
  it('reproduces the day after Gym moves 30 minutes earlier', () => {
    expect(facts(run(movedInput))).toEqual(facts(gymMoved));
  });
  it('diff of the two solves is the delta the specimen shows', () => {
    expect(diff({ input, result: solve(input) }, { input: movedInput, result: solve(movedInput) })).toEqual(gymMoveDelta);
  });
  it('explains every task once, from the numbers', () => {
    const r = run(input);
    expect(r.explanations.map((e) => e.subjectId).sort()).toEqual(input.tasks.map((t) => t.id).sort());
    expect(why(r, 't-pages').cause).toBe('fixed');
    expect(why(r, 't-essay').detail).toContain('Plus 40 min of the 1 h spare in Lunch → Gym (weight 2 of 3)');
    expect(why(r, 't-pset').detail).toContain('2 h in Lecture: organic chemistry → Lunch, then 30 min in Lunch → Gym');
    expect(why(r, 't-cards')).toMatchObject({ cause: 'hit-max' });
    expect(why(r, 't-lab')).toMatchObject({ cause: 'no-room' });
    expect(why(r, 't-lab').detail).toContain('Needs 1 h 30 unbroken in Lunch → Gym. Higher-priority work leaves 45 min there');
    expect(why(run(movedInput), 't-reading').detail).toContain('It is at its 1 h 30 maximum');
  });
});

describe('placement order', () => {
  it('is priority, then assigned before auto, then id; never input order', () => {
    const ts = [task('c', { priority: 2 }), task('b'), task('a'), task('z', { placement: { kind: 'gaps', gapIds: ['gap:start:end'] } })];
    expect(placementOrder(ts).ordered.map((t) => t.id)).toEqual(['z', 'a', 'b', 'c']);
    expect(placementOrder([...ts].reverse()).ordered.map((t) => t.id)).toEqual(['z', 'a', 'b', 'c']);
  });
  it('lets an order constraint override priority, and reports loops instead of hanging', () => {
    const ts = [task('first', { priority: 5 }), task('second', { priority: 1, after: ['first'] }), task('x', { after: ['y'] }), task('y', { after: ['x'] })];
    const o = placementOrder(ts);
    expect(o.ordered.map((t) => t.id)).toEqual(['first', 'second']);
    expect(o.blocked.map((t) => t.id)).toEqual(['x', 'y']);
  });
});

describe('ACCEPTANCE cases', () => {
  it('no anchors: one whole-day gap, tasks packed from the start', () => {
    const r = run(day({ mode: 'target', tasks: [task('a'), task('b', { targetMin: 90, minMin: 90 })] }));
    expect(blocks(r, 'a')).toEqual([[0, 60]]);
    expect(blocks(r, 'b')).toEqual([[60, 150]]);
    expect(r.free).toEqual([{ startMin: 150, endMin: 600, kind: 'free' }]);
  });

  it('no anchors and no tasks: the whole day is free', () => {
    expect(run(day()).free).toEqual([{ startMin: 0, endMin: 600, kind: 'free' }]);
  });

  it('overlapping anchors: a named collision, both anchors untouched, no task lost', () => {
    const anchors = [anchor('gym', 200, 300), anchor('dinner', 280, 340)];
    const i = day({ anchors, tasks: [task('a'), task('between', { placement: { kind: 'gaps', gapIds: ['gap:gym:dinner'] } })] });
    const r = run(i);
    expect(r.status).toBe('collision');
    expect(r.collisions).toEqual([{ anchorIds: ['dinner', 'gym'], overlapMin: 20 }]);
    expect(i.anchors).toEqual([anchor('gym', 200, 300), anchor('dinner', 280, 340)]);
    expect(total(r, 'a')).toBeGreaterThan(0);
    // The gap the user chose is gone; the task is reported, never moved somewhere they did not choose.
    expect(r.unscheduled).toEqual([{ taskId: 'between', reason: 'needs-gap' }]);
  });

  it('an anchor swallowed by another is one collision with the full overlap', () => {
    const r = run(day({ anchors: [anchor('big', 100, 400), anchor('small', 150, 200)] }));
    expect(r.collisions).toEqual([{ anchorIds: ['big', 'small'], overlapMin: 50 }]);
  });

  it('zero weights: no spare time is handed out and weights are not silently replaced', () => {
    const r = run(day({ tasks: [task('a', { weight: 0 }), task('b', { weight: 0 })] }));
    expect([total(r, 'a'), total(r, 'b')]).toEqual([60, 60]);
    expect(r.free).toEqual([{ startMin: 120, endMin: 600, kind: 'free' }]);
    expect(why(r, 'a').detail).toContain('weight is 0');
  });

  it('a zero weight beside a positive one: the positive one takes the spare up to its max', () => {
    const r = run(day({ lengthMin: 150, tasks: [task('a', { weight: 0 }), task('b', { weight: 3 })] }));
    expect([total(r, 'a'), total(r, 'b')]).toEqual([60, 90]);
  });

  it('all tasks at max: the remainder is free, nothing is stretched', () => {
    const r = run(day({ tasks: [task('a', { maxMin: 70 }), task('b', { maxMin: 80 })] }));
    expect([total(r, 'a'), total(r, 'b')]).toEqual([70, 80]);
    expect(r.free).toEqual([{ startMin: 150, endMin: 600, kind: 'free' }]);
    expect(why(r, 'a').cause).toBe('hit-max');
  });

  it('water-fill: a capped task drops out and the rest is re-shared by weight', () => {
    // 300 long, targets 60+60+60, spare 120. a (w2) is capped at +10; b and c (w1 each) split the other 110.
    const r = run(day({ lengthMin: 300, tasks: [task('a', { weight: 2, maxMin: 70 }), task('b', { maxMin: 300 }), task('c', { maxMin: 300 })] }));
    expect([total(r, 'a'), total(r, 'b'), total(r, 'c')]).toEqual([70, 115, 115]);
    expect(r.free).toEqual([]);
  });

  it('integer shares use largest remainder and ties go to the lower id', () => {
    // spare 100 over weights 1:1:1 is 33.33 each; the odd minute goes to "a".
    const r = run(day({ lengthMin: 280, tasks: [task('c', { maxMin: 300 }), task('a', { maxMin: 300 }), task('b', { maxMin: 300 })] }));
    expect([total(r, 'a'), total(r, 'b'), total(r, 'c')]).toEqual([94, 93, 93]);
  });

  it('impossible minimum: the block is placed short and the deficit is reported', () => {
    // The only gap it may use is 40 long; its minimum is 60.
    const i = day({ anchors: [anchor('x', 40, 100)], tasks: [task('essay', { targetMin: 90, minMin: 60, placement: { kind: 'gaps', gapIds: ['gap:start:x'] } })] });
    const r = run(i);
    expect(blocks(r, 'essay')).toEqual([[0, 40]]);
    expect(r.deficits).toEqual([{ taskId: 'essay', shortByMin: 20 }]);
    expect(r.unscheduled).toEqual([]);
    expect(why(r, 'essay').detail).toContain('20 min short of its 1 h minimum');
  });

  it('impossible minima across priorities: lower priority stays unscheduled, durations never go negative', () => {
    const i = day({ lengthMin: 100, mode: 'target', tasks: [task('hi', { priority: 1, targetMin: 80, minMin: 80 }), task('lo', { priority: 2, targetMin: 60, minMin: 60 })] });
    const r = run(i);
    expect(blocks(r, 'hi')).toEqual([[0, 80]]);
    expect(r.unscheduled).toEqual([{ taskId: 'lo', reason: 'no-contiguous-room' }]);
    expect(r.deficits).toEqual([]);
    for (const a of r.allocations) expect(a.endMin - a.startMin).toBeGreaterThan(0);
  });

  it('a remnant under 15 minutes is not worth a block: unscheduled, not a sliver', () => {
    const r = run(day({ anchors: [anchor('x', 10, 600)], tasks: [task('a', { targetMin: 60, minMin: 60, placement: { kind: 'gaps', gapIds: ['gap:start:x'] } })] }));
    expect(r.unscheduled).toEqual([{ taskId: 'a', reason: 'no-gap-assigned-fits' }]);
    expect(r.allocations).toEqual([]);
  });

  it('splittable work larger than the open day takes what there is and reports the deficit', () => {
    const r = run(day({ lengthMin: 100, anchors: [anchor('x', 40, 60)], tasks: [task('s', { targetMin: 200, minMin: 120, maxMin: 300, splittable: true, minChunkMin: 20 })] }));
    expect(blocks(r, 's')).toEqual([[0, 40], [60, 100]]);
    expect(r.deficits).toEqual([{ taskId: 's', shortByMin: 40 }]);
  });

  it('contiguous task that cannot fit anywhere whole is unscheduled, though the total free time would hold it', () => {
    const anchors = [anchor('a1', 50, 100), anchor('a2', 150, 200), anchor('a3', 250, 560)];
    const r = run(day({ anchors, mode: 'target', tasks: [task('deep', { targetMin: 90, minMin: 90 })] }));
    expect(r.unscheduled).toEqual([{ taskId: 'deep', reason: 'no-contiguous-room' }]);
    expect(r.free.reduce((n, f) => n + f.endMin - f.startMin, 0)).toBe(190);
  });

  it('contiguous task takes a reduced length when a gap holds its minimum but not its target', () => {
    const r = run(day({ anchors: [anchor('x', 45, 600)], tasks: [task('a', { targetMin: 60, minMin: 30 })] }));
    expect(blocks(r, 'a')).toEqual([[0, 45]]);
    expect(r.deficits).toEqual([]);
    expect(why(r, 'a').cause).toBe('hit-min');
  });

  it('split task goes around lunch in two pieces, each at least the chunk size', () => {
    const r = run(day({ lengthMin: 300, mode: 'target', anchors: [anchor('lunch', 100, 145)], tasks: [task('pset', { targetMin: 150, minMin: 90, maxMin: 200, splittable: true, minChunkMin: 30 })] }));
    expect(blocks(r, 'pset')).toEqual([[0, 100], [145, 195]]);
  });

  it('split task never leaves a remainder smaller than its chunk: minutes move over from the earlier piece', () => {
    // 130 before lunch would leave 20, under the 30 chunk. It takes 120 + 30 instead.
    const r = run(day({ lengthMin: 400, mode: 'target', anchors: [anchor('lunch', 130, 175)], tasks: [task('pset', { targetMin: 150, minMin: 150, maxMin: 200, splittable: true, minChunkMin: 30 })] }));
    expect(blocks(r, 'pset')).toEqual([[0, 120], [175, 205]]);
  });

  it('frozen past: fixed blocks come back identical and nothing new starts before now', () => {
    const fixed: Allocation[] = [
      { id: 'al-a', taskId: 'a', startMin: 0, endMin: 40, state: 'completed' },
      { id: 'al-b', taskId: 'b', startMin: 90, endMin: 130, state: 'frozen' }, // in progress at now = 100
    ];
    const i = day({ nowMin: 100, mode: 'target', fixed, tasks: [task('a', { targetMin: 40, minMin: 20 }), task('b', { targetMin: 60, minMin: 30 }), task('c')] });
    const r = run(i);
    expect(r.allocations.filter((a) => a.state !== 'planned')).toEqual(fixed);
    expect(r.allocations.filter((a) => a.state === 'planned').every((a) => a.startMin >= 130)).toBe(true);
    // b has 40 of its 60 on the ribbon already. It is contiguous, so its missing 20 is NOT booked as a
    // second block (that would split it); 40 is above its 30 minimum, so there is no deficit either.
    expect(r.allocations.filter((a) => a.taskId === 'b')).toEqual([fixed[1]]);
    expect(r.deficits).toEqual([]);
    expect(why(r, 'b').cause).toBe('fixed');
    expect(blocks(r, 'c')).toEqual([[130, 190]]);
    expect(why(r, 'a').cause).toBe('fixed');
  });

  it('a block frozen short with no room left is a deficit, not a vanished task', () => {
    const fixed: Allocation[] = [{ id: 'al-a', taskId: 'a', startMin: 0, endMin: 20, state: 'frozen' }];
    const r = run(day({ lengthMin: 30, nowMin: 20, anchors: [anchor('x', 20, 30)], fixed, tasks: [task('a', { targetMin: 60, minMin: 45 })] }));
    expect(r.deficits).toEqual([{ taskId: 'a', shortByMin: 25 }]);
    expect(r.unscheduled).toEqual([]);
  });

  it('generated ids never collide with a frozen piece of the same task', () => {
    // Splittable: a contiguous task with a frozen block gets no second block at all.
    const fixed: Allocation[] = [{ id: 'al-a', taskId: 't-a', startMin: 0, endMin: 30, state: 'frozen' }];
    const r = run(day({ nowMin: 30, fixed, tasks: [task('t-a', { targetMin: 60, splittable: true })] }));
    expect(r.allocations.map((a) => a.id)).toEqual(['al-a', 'al-a~2']);
  });

  it('overnight horizon: an 8 hour window from 22:00 solves like any other length', () => {
    const i = day({ lengthMin: 480, anchors: [anchor('sleep', 60, 450)], tasks: [task('wind-down', { targetMin: 45, minMin: 30, maxMin: 60 }), task('pack', { targetMin: 30, minMin: 20, maxMin: 30, priority: 2 })] });
    const r = run(i);
    expect(blocks(r, 'wind-down')).toEqual([[0, 60]]);
    expect(blocks(r, 'pack')).toEqual([[450, 480]]);
  });

  it.each([[1380, '23 hour'], [1500, '25 hour'], [1410, '23.5 hour (Lord Howe)']])('DST: a %i minute (%s) day is filled to its real length', (lengthMin) => {
    const r = run(day({ lengthMin, anchors: [anchor('noon', 700, 760)], tasks: [task('a', { maxMin: 2000, targetMin: 600, minMin: 60 }), task('b', { maxMin: 2000, targetMin: 600, minMin: 60 })] }));
    expect(total(r, 'a') + total(r, 'b') + 60).toBe(lengthMin);
    expect(Math.max(...r.allocations.map((a) => a.endMin))).toBe(lengthMin);
  });
});

describe('modes', () => {
  const tasks = [task('a', { targetMin: 60, maxMin: 200 }), task('b', { targetMin: 90, minMin: 45, maxMin: 200, weight: 3 })];
  it('proportional: spare time is shared by weight within bounds', () => {
    const r = run(day({ lengthMin: 250, tasks, mode: 'proportional' }));
    expect([total(r, 'a'), total(r, 'b')]).toEqual([85, 165]);
    expect(r.free).toEqual([]);
  });
  it('target fit: desired durations are kept and unused time is labelled free', () => {
    const r = run(day({ lengthMin: 250, tasks, mode: 'target' }));
    expect([total(r, 'a'), total(r, 'b')]).toEqual([60, 90]);
    expect(r.free).toEqual([{ startMin: 150, endMin: 250, kind: 'free' }]);
  });
  it('target fit reduces toward the minimum when the target does not fit', () => {
    const r = run(day({ lengthMin: 120, tasks, mode: 'target' }));
    expect([total(r, 'a'), total(r, 'b')]).toEqual([60, 60]);
  });
  it('overflow: a task that cannot have its whole target goes to the unscheduled list, never shortened', () => {
    const r = run(day({ lengthMin: 120, tasks, mode: 'overflow' }));
    expect(total(r, 'a')).toBe(60);
    expect(r.unscheduled).toEqual([{ taskId: 'b', reason: 'lower-priority-overflow' }]);
    expect(r.free).toEqual([{ startMin: 60, endMin: 120, kind: 'free' }]);
    expect(r.deficits).toEqual([]);
  });
  it('overflow applies to splittable work too: all of the target or none', () => {
    const r = run(day({ lengthMin: 100, mode: 'overflow', tasks: [task('s', { targetMin: 150, minMin: 30, maxMin: 150, splittable: true })] }));
    expect(r.allocations).toEqual([]);
    expect(r.unscheduled).toEqual([{ taskId: 's', reason: 'lower-priority-overflow' }]);
  });
});

describe('gaps, order and breaks', () => {
  const anchors = [anchor('lunch', 200, 260)];
  it('an assigned task only ever sits in its gap, even when another gap is empty', () => {
    const r = run(day({ anchors, mode: 'target', tasks: [task('a', { placement: { kind: 'gaps', gapIds: ['gap:lunch:end'] } })] }));
    expect(blocks(r, 'a')).toEqual([[260, 320]]);
  });
  it('an assigned task that does not fit its gap is unscheduled rather than auto-placed elsewhere', () => {
    const r = run(day({ anchors, mode: 'target', tasks: [task('big', { targetMin: 190, minMin: 190, maxMin: 200, placement: { kind: 'gaps', gapIds: ['gap:start:lunch'] } }), task('a', { priority: 2, placement: { kind: 'gaps', gapIds: ['gap:start:lunch'] } })] }));
    expect(r.unscheduled).toEqual([{ taskId: 'a', reason: 'no-gap-assigned-fits' }]);
    expect(r.free).toContainEqual({ startMin: 260, endMin: 600, kind: 'free' });
  });
  it('“comes after” holds across gaps and within one, whatever the priorities say', () => {
    const r = run(day({ anchors, mode: 'target', tasks: [task('draft', { priority: 3, placement: { kind: 'gaps', gapIds: ['gap:lunch:end'] } }), task('review', { priority: 1, after: ['draft'] })] }));
    expect(blocks(r, 'draft')).toEqual([[260, 320]]);
    expect(blocks(r, 'review')).toEqual([[320, 380]]);
  });
  it('a task waiting on unscheduled work is itself reported, with the reason', () => {
    const r = run(day({ lengthMin: 100, mode: 'target', tasks: [task('draft', { targetMin: 200, minMin: 200, maxMin: 200 }), task('review', { after: ['draft'] }), task('ghost', { after: ['nobody'] })] }));
    expect(r.unscheduled).toEqual([{ taskId: 'draft', reason: 'no-contiguous-room' }, { taskId: 'review', reason: 'blocked-by-order' }, { taskId: 'ghost', reason: 'blocked-by-order' }]);
    expect(why(r, 'review').detail).toContain('Comes after “draft”');
  });
  it('break floor sits between different tasks only, is returned as a break, and is not applied next to anchors', () => {
    const r = run(day({ anchors, mode: 'target', breakFloorMin: 10, tasks: [task('a'), task('b'), task('c', { targetMin: 70, minMin: 70 })] }));
    expect(blocks(r, 'a')).toEqual([[0, 60]]);
    expect(blocks(r, 'b')).toEqual([[70, 130]]);
    expect(blocks(r, 'c')).toEqual([[260, 330]]); // 60 left before lunch after the break; c needs 70. Starts flush against lunch.
    expect(r.free).toEqual([{ startMin: 60, endMin: 70, kind: 'break' }, { startMin: 130, endMin: 200, kind: 'free' }, { startMin: 330, endMin: 600, kind: 'free' }]);
  });
});

describe('determinism', () => {
  it('does not mutate its input and returns equal output for equal input', () => {
    const frozen = JSON.parse(JSON.stringify(input)) as SolveInput;
    const a = solve(input);
    expect(input).toEqual(frozen);
    expect(solve(input)).toEqual(a);
    expect(JSON.stringify(solve(frozen))).toBe(JSON.stringify(a));
  });
  it('ignores the order tasks, anchors and fixed blocks arrive in', () => {
    const shuffled: SolveInput = { ...input, tasks: [...input.tasks].reverse(), anchors: [...input.anchors].reverse(), fixed: [...input.fixed].reverse() };
    expect(solve(shuffled)).toEqual(solve(input));
  });
  it('stays inside the preview budget (ADR-0004: one solve per pointer move)', () => {
    const anchors = Array.from({ length: 12 }, (_, i) => anchor(`a${String(i).padStart(2, '0')}`, 60 + i * 110, 90 + i * 110));
    const tasks = Array.from({ length: 50 }, (_, i) => task(`t${String(i).padStart(2, '0')}`, { targetMin: 20 + (i % 5) * 10, minMin: 15, maxMin: 120, priority: 1 + (i % 4), weight: i % 3, splittable: i % 2 === 0 }));
    const big = day({ lengthMin: 1440, anchors, tasks, breakFloorMin: 5 });
    run(big);
    const t0 = performance.now();
    for (let n = 0; n < 50; n++) solve(big);
    const each = (performance.now() - t0) / 50;
    console.log(`solve(50 tasks, 12 anchors): ${each.toFixed(3)} ms`);
    expect(each).toBeLessThan(20); // budget is 4 ms on an idle machine; this bound only guards against an accidental blow-up under load
  });
});

describe('review fixes: minimum floor, frozen contiguous work, open stretches, deltas', () => {
  it('the user minimum is the floor; the 15 minute no-sliver rule only applies once history covers the minimum', () => {
    const own = run(day({ mode: 'target', anchors: [anchor('a', 0, 100), anchor('b', 112, 600)], tasks: [task('call', { targetMin: 30, minMin: 10, maxMin: 30 })] }));
    expect(blocks(own, 'call')).toEqual([[100, 112]]);
    expect(why(own, 'call').detail).toContain('12 min, which is at least its minimum');
    // 40 done covers the 30 minimum; a 10 minute remnant gap is not worth an extra block, a 15 minute one is.
    const done: Allocation[] = [{ id: 'd', taskId: 'x', startMin: 0, endMin: 40, state: 'completed' }];
    const sliver = run(day({ mode: 'target', fixed: done, anchors: [anchor('a', 40, 100), anchor('b', 110, 600)], tasks: [task('x', { targetMin: 60, minMin: 30 })] }));
    expect(sliver.allocations).toEqual(done);
    expect(sliver.unscheduled).toEqual([]);
    expect(why(sliver, 'x').detail).toContain('Needs 15 min (its 30 min minimum is already met, and a shorter extra block is not worth placing)');
    const worth = run(day({ mode: 'target', fixed: done, anchors: [anchor('a', 40, 100), anchor('b', 115, 600)], tasks: [task('x', { targetMin: 60, minMin: 30 })] }));
    expect(blocks(worth, 'x')).toEqual([[0, 40], [100, 115]]);
  });

  it('a contiguous task frozen short below its minimum reports the deficit and books no second block', () => {
    const fixed: Allocation[] = [{ id: 'al-e', taskId: 'e', startMin: 0, endMin: 20, state: 'frozen' }];
    const r = run(day({ nowMin: 10, fixed, tasks: [task('e', { targetMin: 60, minMin: 30 })] }));
    expect(r.allocations).toEqual(fixed);
    expect(r.deficits).toEqual([{ taskId: 'e', shortByMin: 10 }]);
    expect(why(r, 'e').detail).toContain('not booked as a second block');
  });

  it('the oracle flags a planned block next to a frozen block of the same contiguous task', () => {
    const i = day({ nowMin: 10, fixed: [{ id: 'f', taskId: 'e', startMin: 0, endMin: 20, state: 'frozen' }], tasks: [task('e')] });
    const r = solve(i);
    const forged = { ...r, allocations: [...r.allocations, { id: 'p', taskId: 'e', startMin: 20, endMin: 60, state: 'planned' as const }] };
    expect(checkScheduleInvariants(i, forged).map((v) => v.code)).toContain('contiguous-task-split');
  });

  it('proportional: an empty open stretch is shared by weight among splittable tasks that may use it', () => {
    const tasks = [
      task('s1', { targetMin: 60, minMin: 30, maxMin: 600, splittable: true, weight: 1 }),
      task('s2', { targetMin: 60, minMin: 30, maxMin: 600, splittable: true, weight: 3, priority: 2 }),
      task('z', { targetMin: 30, minMin: 30, maxMin: 600, splittable: true, weight: 0, priority: 3 }),
      task('c', { targetMin: 30, minMin: 30, maxMin: 600, weight: 5, priority: 3 }),
    ];
    const r = run(day({ anchors: [anchor('x', 210, 230)], breakFloorMin: 10, tasks }));
    // 0-210 holds s1, s2, c and z at target with 3 breaks: no spare. 230-600 is empty: 370 - 10 break
    // = 360, split 1:3 between the splittable, weighted tasks; z (weight 0) and c (contiguous) take none.
    expect(blocks(r, 's1')).toEqual([[0, 60], [230, 320]]);
    expect(blocks(r, 's2')).toEqual([[70, 130], [330, 600]]);
    expect(blocks(r, 'z')).toHaveLength(1);
    expect(blocks(r, 'c')).toHaveLength(1);
    // Target mode never hands out spare time.
    expect(run(day({ mode: 'target', anchors: [anchor('x', 210, 230)], breakFloorMin: 10, tasks })).free).toContainEqual({ startMin: 230, endMin: 600, kind: 'free' });
  });

  it('proportional: an empty stretch is not offered outside a task’s assigned gap, nor before a task that must follow it', () => {
    const pinned = run(day({ anchors: [anchor('x', 60, 120)], tasks: [task('s', { targetMin: 60, maxMin: 300, splittable: true, placement: { kind: 'gaps', gapIds: ['gap:start:x'] } })] }));
    expect(blocks(pinned, 's')).toEqual([[0, 60]]);
    const ordered = run(day({ anchors: [anchor('x', 60, 120), anchor('y', 180, 600)], tasks: [
      task('first', { targetMin: 60, maxMin: 300, splittable: true }),
      task('then', { targetMin: 60, minMin: 60, maxMin: 60, after: ['first'] }),
    ] }));
    expect(blocks(ordered, 'first')).toEqual([[0, 60]]);
    expect(blocks(ordered, 'then')).toEqual([[120, 180]]);
  });

  it('diff: a later piece of a split task that moves is reported even when the first start and the total stay', () => {
    const t = task('s', { targetMin: 90, minMin: 90, maxMin: 90, splittable: true, minChunkMin: 30 });
    const before = day({ mode: 'target', anchors: [anchor('a', 30, 100), anchor('b', 160, 600)], tasks: [t] });
    const after = day({ mode: 'target', anchors: [anchor('a', 30, 120), anchor('b', 180, 600)], tasks: [t] });
    const rb = run(before);
    const ra = run(after);
    expect(blocks(rb, 's')).toEqual([[0, 30], [100, 160]]);
    expect(blocks(ra, 's')).toEqual([[0, 30], [120, 180]]);
    expect(diff({ input: before, result: rb }, { input: after, result: ra }).changed).toContainEqual({ subjectId: 's', kind: 'task', startDeltaMin: 20, durationDeltaMin: 0 });
  });
});
