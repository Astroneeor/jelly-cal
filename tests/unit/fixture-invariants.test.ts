import { describe, expect, it } from 'vitest';
import { deriveGaps } from '../../src/domain/gaps';
import { checkScheduleInvariants } from '../../src/domain/invariants';
import type { SolveResult } from '../../src/domain/types';
import { base, gymMoved, gymMoveDelta, input, movedInput } from '../../src/fixtures/studyGymDay';

const codes = (r: SolveResult, i = input) => checkScheduleInvariants(i, r).map((v) => v.code);
const total = (r: SolveResult, taskId: string) => r.allocations.filter((a) => a.taskId === taskId).reduce((n, a) => n + a.endMin - a.startMin, 0);

describe('gap identity', () => {
  it('names gaps by their bounding anchors', () => {
    expect(deriveGaps(960, input.anchors).map((g) => [g.id, g.startMin, g.endMin])).toEqual([
      ['gap:start:a-lecture', 0, 120],
      ['gap:a-lecture:a-lunch', 210, 330],
      ['gap:a-lunch:a-gym', 375, 600],
      ['gap:a-gym:a-dinner', 660, 720],
      ['gap:a-dinner:end', 765, 960],
    ]);
  });
  it('keeps gap ids stable when an anchor moves', () => {
    expect(deriveGaps(960, movedInput.anchors).map((g) => g.id)).toEqual(deriveGaps(960, input.anchors).map((g) => g.id));
  });
  it('yields no gap between overlapping anchors and one whole-day gap with no anchors', () => {
    const a = { id: 'x', title: 'x', startMin: 100, endMin: 200, source: 'manual' as const };
    const b = { id: 'y', title: 'y', startMin: 150, endMin: 260, source: 'manual' as const };
    expect(deriveGaps(960, [a, b]).map((g) => g.id)).toEqual(['gap:start:x', 'gap:y:end']);
    expect(deriveGaps(960, [])).toEqual([{ id: 'gap:start:end', startMin: 0, endMin: 960, afterAnchorId: null, beforeAnchorId: null }]);
  });
});

const first = (r: SolveResult, taskId: string) => Math.min(...r.allocations.filter((a) => a.taskId === taskId).map((a) => a.startMin));

describe('specimen fixtures obey the acceptance invariants', () => {
  it('base day is valid', () => expect(codes(base)).toEqual([]));
  it('gym-moved day is valid against the moved anchors', () => expect(codes(gymMoved, movedInput)).toEqual([]));
  it('the gym-moved schedule is not valid against the old anchors (the two states really differ)', () => {
    expect(codes(gymMoved, input)).toContain('overlap');
  });
  it('the stated delta matches the two schedules: durations, starts and the anchor', () => {
    for (const d of gymMoveDelta.changed) {
      if (d.kind === 'task') {
        expect(total(gymMoved, d.subjectId) - total(base, d.subjectId), `${d.subjectId} duration`).toBe(d.durationDeltaMin);
        // For a split task the start that can move is the start of the piece that changed; pset part 1 is untouched.
        const startOf = (r: SolveResult) => (d.subjectId === 't-pset' ? r.allocations.find((a) => a.id === 'al-pset-2')!.startMin : first(r, d.subjectId));
        expect(startOf(gymMoved) - startOf(base), `${d.subjectId} start`).toBe(d.startDeltaMin);
      } else {
        const before = input.anchors.find((a) => a.id === d.subjectId)!;
        const after = movedInput.anchors.find((a) => a.id === d.subjectId)!;
        expect(after.startMin - before.startMin).toBe(d.startDeltaMin);
        expect(after.endMin - after.startMin - (before.endMin - before.startMin)).toBe(d.durationDeltaMin);
      }
    }
    const unchanged = input.tasks.map((t) => t.id).filter((id) => !gymMoveDelta.changed.some((c) => c.subjectId === id));
    for (const id of unchanged) {
      expect(gymMoved.allocations.filter((a) => a.taskId === id)).toEqual(base.allocations.filter((a) => a.taskId === id));
    }
    expect(movedInput.anchors.filter((a) => a.id !== 'a-gym')).toEqual(input.anchors.filter((a) => a.id !== 'a-gym'));
  });
  it('spare time in Lunch → Gym is shared 1 : 2 by weight in both states (ADR-0001, memoryless)', () => {
    for (const [r, i] of [[base, input], [gymMoved, movedInput]] as const) {
      const gap = deriveGaps(960, i.anchors).find((g) => g.id === 'gap:a-lunch:a-gym')!;
      const inGap = (taskId: string) => r.allocations.filter((a) => a.taskId === taskId && a.startMin >= gap.startMin && a.endMin <= gap.endMin).reduce((n, a) => n + a.endMin - a.startMin, 0);
      const psetSpare = inGap('t-pset') - 30; // 30 = what it still needed to reach target after Lecture → Lunch
      const essaySpare = inGap('t-essay') - 120; // its target
      expect(essaySpare).toBe(2 * psetSpare);
      expect(psetSpare + essaySpare + 30 + 120 + i.breakFloorMin).toBe(gap.endMin - gap.startMin);
    }
  });
});

describe('the oracle rejects broken schedules (it is not a tautology)', () => {
  type Al = SolveResult['allocations'][number];
  const mutate = (f: (a: Al) => Al) => ({ ...base, allocations: base.allocations.map(f) });
  const without = (id: string) => ({ ...base, allocations: base.allocations.filter((a) => a.id !== id) });
  it('overlap with an anchor', () => {
    expect(codes(mutate((a) => (a.id === 'al-essay' ? { ...a, endMin: 620 } : a)))).toContain('overlap');
  });
  it('rewritten past', () => {
    expect(codes(mutate((a) => (a.id === 'al-pages' ? { ...a, startMin: 20 } : a)))).toContain('fixed-rewritten');
  });
  it('a fixed block relabelled as planned', () => {
    expect(codes(mutate((a) => (a.id === 'al-pages' ? { ...a, state: 'planned' } : a)))).toEqual(expect.arrayContaining(['fixed-rewritten', 'planned-in-past']));
  });
  it('solver output disguised as frozen to dodge the checks', () => {
    expect(codes(mutate((a) => (a.id === 'al-essay' ? { ...a, state: 'frozen' } : a)))).toContain('invented-fixed');
  });
  it('planned work before now', () => {
    expect(codes(mutate((a) => (a.id === 'al-review' ? { ...a, startMin: 62 } : a)))).toContain('planned-in-past');
  });
  it('duration over max', () => {
    expect(codes({ ...mutate((a) => (a.id === 'al-cards' ? { ...a, endMin: 830 } : a)), free: [base.free[0]!, { startMin: 830, endMin: 960, kind: 'free' }] })).toEqual(['over-max']);
  });
  it('unreported deficit', () => {
    expect(codes(mutate((a) => (a.id === 'al-essay' ? { ...a, startMin: 560 } : a)))).toContain('unreported-deficit');
  });
  it('outside the horizon', () => {
    expect(codes(mutate((a) => (a.id === 'al-cards' ? { ...a, startMin: 930, endMin: 975 } : a)))).toContain('allocation-out-of-horizon');
  });
  it('placed outside its assigned gap', () => {
    expect(codes(mutate((a) => (a.id === 'al-essay' ? { ...a, startMin: 820, endMin: 950 } : a)))).toContain('outside-assigned-gap');
  });
  it('a task that silently disappears', () => {
    expect(codes(without('al-cards'))).toContain('task-vanished');
  });
  it('time that is neither a block, free nor a break', () => {
    expect(codes({ ...base, free: [] })).toContain('unaccounted-time');
    expect(codes({ ...base, free: base.free.filter((f) => f.kind !== 'break') })).toEqual(['unaccounted-time']);
  });
  it('free time drawn over a block', () => {
    expect(codes({ ...base, free: [base.free[0]!, { startMin: 800, endMin: 960, kind: 'free' }] })).toContain('free-overlaps-block');
  });
  it('break floor ignored between two different tasks', () => {
    const r = { ...mutate((a) => (a.id === 'al-pset-2' ? { ...a, endMin: 435 } : a)), free: [{ startMin: 435, endMin: 440, kind: 'break' as const }, base.free[1]!] };
    expect(codes(r)).toEqual(['break-floor-violated']);
  });
  it('a piece of a split task below its minimum chunk', () => {
    const r = { ...mutate((a) => (a.id === 'al-pset-2' ? { ...a, endMin: 395 } : a)), free: [{ startMin: 395, endMin: 440, kind: 'break' as const }, base.free[1]!] };
    expect(codes(r)).toEqual(['chunk-too-small']);
  });
  it('a contiguous task cut in two', () => {
    const allocations = base.allocations.flatMap((a) => (a.id === 'al-essay' ? [{ ...a, endMin: 500 }, { ...a, id: 'al-essay-b', startMin: 520 }] : [a]));
    expect(codes({ ...base, allocations, free: [...base.free, { startMin: 500, endMin: 520, kind: 'free' }] })).toEqual(['contiguous-task-split']);
  });
  it('duplicate allocation ids', () => {
    expect(codes({ ...base, allocations: [...base.allocations, base.allocations[1]!] })).toContain('duplicate-allocation-id');
  });
  it('a task placed while the task it must follow is not', () => {
    const tasks = input.tasks.map((t) => (t.id === 't-cards' ? { ...t, after: ['t-lab'] } : t));
    expect(codes(base, { ...input, tasks })).toEqual(['order-violated']);
  });
  it('a task placed before the task it must follow', () => {
    const tasks = input.tasks.map((t) => (t.id === 't-review' ? { ...t, after: ['t-essay'] } : t));
    expect(codes(base, { ...input, tasks })).toEqual(['order-violated']);
  });
  it('anchor overlap that is unreported, misreported or invented', () => {
    const anchors = input.anchors.map((a) => (a.id === 'a-gym' ? { ...a, startMin: 700, endMin: 760 } : a));
    const collided = { ...input, anchors };
    const r: SolveResult = {
      ...without('al-reading'),
      unscheduled: [...base.unscheduled, { taskId: 't-reading', reason: 'no-contiguous-room' }],
      free: [...base.free, { startMin: 600, endMin: 700, kind: 'free' }],
    };
    expect(codes(r, collided)).toEqual(['collision-report-mismatch', 'status-mismatch']);
    const reported: SolveResult = { ...r, status: 'collision', collisions: [{ anchorIds: ['a-gym', 'a-dinner'], overlapMin: 40 }] };
    expect(codes(reported, collided)).toEqual([]);
    expect(codes({ ...reported, collisions: [{ anchorIds: ['a-gym', 'a-dinner'], overlapMin: 20 }] }, collided)).toEqual(['collision-report-mismatch']);
    expect(codes({ ...base, status: 'collision', collisions: [{ anchorIds: ['a-gym', 'a-dinner'], overlapMin: 5 }] })).toEqual(['collision-report-mismatch', 'status-mismatch']);
  });
});

describe('the oracle accepts history it must not blame on the solver', () => {
  it('a completed block that overlaps an anchor and exceeds its task maximum', () => {
    const fixed = [{ id: 'al-pages', taskId: 't-pages', startMin: 15, endMin: 75, state: 'completed' as const }];
    const anchors = [{ id: 'a-early', title: 'Early call', startMin: 50, endMin: 70, source: 'manual' as const }, ...input.anchors];
    const i = { ...input, fixed, anchors };
    const r = { ...base, allocations: base.allocations.map((a) => (a.id === 'al-pages' ? fixed[0]! : a)) };
    // The review task was assigned to gap:start:a-lecture, which no longer exists once an anchor is added before it.
    expect(codes(r, i)).toEqual(['outside-assigned-gap']);
    const reassigned = { ...i, tasks: i.tasks.map((t) => (t.id === 't-review' ? { ...t, placement: { kind: 'gaps' as const, gapIds: ['gap:a-early:a-lecture'] } } : t)) };
    expect(codes(r, reassigned)).toEqual([]);
  });
});
