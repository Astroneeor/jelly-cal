/**
 * Independent review (gate 4): repro tests for planner-state data-integrity defects.
 * Each test states the contract it holds the code to; a failure is the defect.
 */
import { describe, expect, it } from 'vitest';
import { checkScheduleInvariants } from '../../src/domain/invariants';
import type { FlexTask, ScheduleDoc } from '../../src/domain/types';
import { input as fixtureInput } from '../../src/fixtures/studyGymDay';
import { createMemoryStore } from '../../src/adapters/store-memory';
import { edits, initialState, inputOf, reduce, solveDoc } from '../../src/state/planner';
import type { Action, PlannerState } from '../../src/state/planner';

const { nowMin: _n, ...horizon } = fixtureInput.horizon;
const task = (id: string, len: number, more: Partial<FlexTask> = {}): FlexTask => ({
  id, title: id, targetMin: len, minMin: len, maxMin: len, priority: 1, weight: 1, splittable: false, placement: { kind: 'auto' }, ...more,
});
const bare = (tasks: FlexTask[]): ScheduleDoc => ({
  schemaVersion: 1, id: 'day-2026-11-12', revision: 1, horizon, mode: 'proportional', breakFloorMin: 0, anchors: [], tasks, allocations: [],
});
const fixtureDoc: ScheduleDoc = {
  schemaVersion: 1, id: 'day-2026-11-12', revision: 1, horizon, mode: 'proportional', breakFloorMin: 15,
  anchors: fixtureInput.anchors, tasks: fixtureInput.tasks, allocations: fixtureInput.fixed,
};
/** Propose an edit and keep it if it was held as a preview. */
const apply = (s: PlannerState, a: Extract<Action, { type: 'propose' }>) => {
  const n = reduce(s, a);
  return n.draft ? reduce(n, { type: 'keep' }) : n;
};
const past = (d: ScheduleDoc) => d.allocations.filter((a) => a.state !== 'planned');
const safe = (d: ScheduleDoc, now: number | null) => checkScheduleInvariants(inputOf(d, now), solveDoc(d, now).result);

describe('review: undo/redo must never rewrite real history', () => {
  it('R1 undoing "clear block" must not erase a later block that really started under the same derived id', () => {
    // 07:00 day. Task x (60 min) is planned at 0..60 and starts.
    let s = initialState(bare([task('t-x', 60)]), 0);
    s = reduce(s, { type: 'tick', nowMin: 10 });
    expect(past(s.committed)).toEqual([{ id: 'al-x', taskId: 't-x', startMin: 0, endMin: 60, state: 'frozen' }]);
    // At 08:40 the user says that block did not happen.
    s = reduce(s, { type: 'tick', nowMin: 100 });
    s = apply(s, { type: 'propose', label: 'clear', subjectId: null, edit: edits.clearBlock('al-x') });
    expect(past(s.committed)).toEqual([]);
    // The task is re-planned from 100 and really starts at 100: new history, solver re-derives id "al-x".
    s = reduce(s, { type: 'tick', nowMin: 110 });
    const real = past(s.committed);
    expect(real).toEqual([{ id: 'al-x', taskId: 't-x', startMin: 100, endMin: 160, state: 'frozen' }]);
    // Undo the clear: the cleared 0..60 block may come back, but the 100..160 block that really
    // started must still be there (withPast doc: "a block frozen since the target revision stays frozen where it happened").
    s = reduce(s, { type: 'undo' });
    expect(past(s.committed)).toContainEqual(real[0]);
  });

  it('R2 undoing "add task" after its block started must not silently delete that frozen block', () => {
    let s = initialState(bare([task('t-a', 60)]), 0);
    s = apply(s, { type: 'propose', label: 'add b', subjectId: 't-b', edit: edits.putTask(task('t-b', 60)) });
    s = reduce(s, { type: 'tick', nowMin: 70 }); // b (planned 60..120) has started
    const started = past(s.committed).find((a) => a.taskId === 't-b');
    expect(started).toMatchObject({ startMin: 60, endMin: 120, state: 'frozen' });
    s = reduce(s, { type: 'undo' });
    // Contract (planner.ts withPast doc + SPEC "do not silently rewrite the past"): history survives undo.
    expect(past(s.committed)).toContainEqual(started);
  });

  it('R3 undoing an import (adopt) restores the day: the imported file\'s history must not leak into it', () => {
    let s = initialState(fixtureDoc, 80);
    s = reduce(s, { type: 'tick', nowMin: 400 });
    const before = past(s.committed);
    // A file of the same day from elsewhere: same task ids, a different plan already done in the morning.
    const imported: ScheduleDoc = {
      ...fixtureDoc,
      revision: 9,
      allocations: [
        { id: 'al-pages', taskId: 't-pages', startMin: 15, endMin: 60, state: 'completed' },
        { id: 'al-reading', taskId: 't-reading', startMin: 220, endMin: 280, state: 'completed' },
      ],
    };
    s = reduce(s, { type: 'adopt', doc: imported, text: 'Imported. The day you had is one Undo away' });
    s = reduce(s, { type: 'undo' });
    // "The day you had is one Undo away": its history is exactly what it was.
    const hist = past(s.committed);
    // Two recorded blocks of history can never occupy the same minutes (checkScheduleInvariants does not look at fixed-vs-fixed).
    const overlaps = hist.flatMap((a, i) => hist.slice(i + 1).filter((b) => a.startMin < b.endMin && b.startMin < a.endMin).map((b) => `${a.id}/${b.id}`));
    expect(overlaps).toEqual([]);
    expect(hist).toEqual(before);
    expect(safe(s.committed, 400)).toEqual([]);
  });
});

describe('review: undo history across reload', () => {
  it('R4 after a reload, a clock-only (tick) revision is not an undo step', () => {
    // Exactly what useDay does: every committed revision goes to the store; on load the log becomes the undo stack.
    // [coder fix R5: commit now takes the stored revision it is based on (compare-and-swap); no kinds passed here,
    //  so this exercises the kind inference used for logs written before kinds were stored.]
    const store = createMemoryStore();
    let s = initialState(fixtureDoc, 80);
    let storedRev = 0;
    const save = async (d: ScheduleDoc) => { const r = await store.commit(d, { expected: storedRev }); expect(r.ok).toBe(true); storedRev = d.revision; };
    return (async () => {
      await save(s.committed); // rev 1
      s = reduce(s, { type: 'propose', label: 'Gym moved', subjectId: 'a-gym', edit: edits.moveAnchor('a-gym', 570), hold: true });
      s = reduce(s, { type: 'keep' });
      await save(s.committed); // rev 2: the user's edit
      s = reduce(s, { type: 'tick', nowMin: 95 });
      expect(s.committed.revision).toBe(3);
      await save(s.committed); // rev 3: a block started; "not an undo step" (planner.ts tick comment)
      expect(s.undo).toHaveLength(1); // in-session: one undo step

      const loaded = (await store.load(fixtureDoc.id));
      const log = await store.revisions(fixtureDoc.id, 50);
      if (!loaded.ok || !loaded.value || !log.ok) throw new Error('store');
      const history = log.value.filter((d) => d.revision < loaded.value!.revision).reverse();
      const reloaded = initialState(loaded.value, 95, history);
      // One undo after reload should take the gym back, as it would have before the reload.
      const undone = reduce(reloaded, { type: 'undo' });
      expect(undone.committed.anchors.find((a) => a.id === 'a-gym')!.startMin).toBe(600);
    })();
  });
});

describe('review: local store revision check is a number comparison, not a lineage check', () => {
  it('R5 two tabs: a stale tab\'s second edit silently overwrites the other tab\'s saved edit', async () => {
    const store = createMemoryStore();
    const base = initialState(fixtureDoc, 80);
    // [coder fix R5: each tab passes the stored revision it last saw (useDay's compare-and-swap base); B's stays 1
    //  because B's write of rev 2 was refused, exactly as useDay only advances it on a confirmed write.]
    expect((await store.commit(base.committed, { expected: 0 })).ok).toBe(true); // rev 1, both tabs load it
    let tabA = base;
    let tabB = base;
    tabA = apply(tabA, { type: 'propose', label: 'A moves gym', subjectId: 'a-gym', edit: edits.moveAnchor('a-gym', 540), hold: true });
    expect((await store.commit(tabA.committed, { expected: 1 })).ok).toBe(true); // rev 2 = A's edit, saved
    tabB = apply(tabB, { type: 'propose', label: 'B mode', subjectId: null, edit: edits.setMode('target') });
    expect((await store.commit(tabB.committed, { expected: 1 })).ok).toBe(false); // rev 2 refused: shown as a save error
    tabB = apply(tabB, { type: 'propose', label: 'B breaks', subjectId: null, edit: edits.setBreakFloor(5) });
    const w = await store.commit(tabB.committed, { expected: 1 }); // rev 3 built on rev 1
    const stored = await store.load(fixtureDoc.id);
    // Never last-write-wins silently: either the write is refused, or A's saved edit is still there.
    const aSurvived = stored.ok && stored.value!.anchors.find((a) => a.id === 'a-gym')!.startMin === 540;
    expect(!w.ok || aSurvived).toBe(true);
  });
});
