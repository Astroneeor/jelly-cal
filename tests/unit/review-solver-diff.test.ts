import { describe, expect, it } from 'vitest';
import { diff } from '../../src/domain/diff';
import { solve } from '../../src/domain/solve';
import type { Anchor, FlexTask, SolveInput } from '../../src/domain/types';

const anchor = (id: string, startMin: number, endMin: number): Anchor => ({ id, title: id, startMin, endMin, source: 'manual' });
const task = (id: string, over: Partial<FlexTask> = {}): FlexTask => ({
  id, title: id, targetMin: 60, minMin: 30, maxMin: 120, priority: 1, weight: 1, splittable: false, placement: { kind: 'auto' }, ...over,
});
const day = (over: Partial<SolveInput> = {}): SolveInput => ({
  horizon: { date: '2026-06-15', zone: 'UTC', startInstant: '2026-06-15T08:00:00Z', endInstant: '2026-06-15T18:00:00Z', lengthMin: 600, nowMin: 100 },
  anchors: [], tasks: [], fixed: [], mode: 'target', breakFloorMin: 0, ...over,
});

describe('review: schedule delta (diff.ts:32)', () => {
  it('reports a planned block that moved when the task also has a completed block earlier in the day', () => {
    // Reading: 30 min done at 0-30 (completed), 60 min still to place. An anchor 100-200 moves to 100-300.
    const t = task('reading', { targetMin: 90, minMin: 30, maxMin: 90, splittable: true });
    const fixed = [{ id: 'done-1', taskId: 'reading', startMin: 0, endMin: 30, state: 'completed' as const }];
    const before = day({ anchors: [anchor('gym', 100, 200)], tasks: [t], fixed });
    const after = day({ anchors: [anchor('gym', 100, 300)], tasks: [t], fixed });
    const rb = solve(before);
    const ra = solve(after);
    const plannedStart = (r: typeof rb) => r.allocations.find((a) => a.taskId === 'reading' && a.state === 'planned')!.startMin;
    expect(plannedStart(ra)).not.toBe(plannedStart(rb)); // the block really moved (200 -> 300)
    const d = diff({ input: before, result: rb }, { input: after, result: ra });
    // Expected: reading listed as changed (+100 start). Actual: first() takes the completed block's start, so 0 delta.
    expect(d.changed.map((c) => c.subjectId)).toContain('reading');
  });
});
