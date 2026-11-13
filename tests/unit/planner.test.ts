import { describe, expect, it } from 'vitest';
import { checkScheduleInvariants } from '../../src/domain/invariants';
import type { ScheduleDoc } from '../../src/domain/types';
import { input as fixtureInput } from '../../src/fixtures/studyGymDay';
import { newDay, TEMPLATES } from '../../src/state/day';
import { edits, freshState, historyProblems, initialState, inputOf, nextId, previewOf, reduce, restoreState, settle, solveDoc, stacksFromLog } from '../../src/state/planner';
import type { Action, JournalEntry } from '../../src/state/planner';
import type { FlexTask } from '../../src/domain/types';
import { createMemoryStore } from '../../src/adapters/store-memory';
import type { PlannerState } from '../../src/state/planner';

const { nowMin: _n, ...horizon } = fixtureInput.horizon;
const fixtureDoc: ScheduleDoc = {
  schemaVersion: 1, id: 'day-2026-11-12', revision: 1, horizon, mode: 'proportional', breakFloorMin: 15,
  anchors: fixtureInput.anchors, tasks: fixtureInput.tasks, allocations: fixtureInput.fixed,
};
const start = (now: number | null = 80) => initialState(fixtureDoc, now);
const moveGym = (s: PlannerState, to: number, hold = true) => reduce(s, { type: 'propose', label: 'Gym moved', subjectId: 'a-gym', edit: edits.moveAnchor('a-gym', to), hold });
const gym = (d: ScheduleDoc) => d.anchors.find((a) => a.id === 'a-gym')!;
const safe = (d: ScheduleDoc, now: number | null) => checkScheduleInvariants(inputOf(d, now), solveDoc(d, now).result);

describe('draft, keep, cancel', () => {
  it('moving an anchor makes a draft; nothing is committed and the delta is the one the specimen showed', () => {
    const s = moveGym(start(), 570);
    expect(gym(s.committed).startMin).toBe(600);
    expect(gym(s.draft!.doc).startMin).toBe(570);
    expect(s.committed.revision).toBe(1);
    const p = previewOf(s)!;
    expect(p.delta.changed).toEqual([
      { subjectId: 'a-gym', kind: 'anchor', startDeltaMin: -30, durationDeltaMin: 0 },
      { subjectId: 't-pset', kind: 'task', startDeltaMin: 0, durationDeltaMin: -10 },
      { subjectId: 't-essay', kind: 'task', startDeltaMin: -10, durationDeltaMin: -20 },
      { subjectId: 't-reading', kind: 'task', startDeltaMin: -30, durationDeltaMin: 30 },
    ]);
    expect(p.consequences).toBe(3);
  });

  it('cancel drops the draft and leaves the committed document identical', () => {
    const s0 = start();
    const s = reduce(moveGym(s0, 570), { type: 'cancel' });
    expect(s.draft).toBeNull();
    expect(s.committed).toBe(s0.committed);
  });

  it('keep commits the draft as the next revision, with an undoable notice', () => {
    const s = reduce(moveGym(start(), 570), { type: 'keep' });
    expect(s.draft).toBeNull();
    expect(s.committed.revision).toBe(2);
    expect(gym(s.committed).startMin).toBe(570);
    expect(s.notice).toEqual({ tone: 'done', text: 'Gym moved. 3 blocks adjusted.', canUndo: true });
    expect(s.undo).toHaveLength(1);
    expect(safe(s.committed, 80)).toEqual([]);
  });

  it('moves snap to 5 minutes, stay inside the day and never push another anchor', () => {
    expect(gym(moveGym(start(), 573).draft!.doc).startMin).toBe(575);
    expect(gym(moveGym(start(), 5000).draft!.doc)).toMatchObject({ startMin: 900, endMin: 960 });
    expect(gym(moveGym(start(), -50).draft!.doc)).toMatchObject({ startMin: 0, endMin: 60 });
    const s = moveGym(start(), 700);
    expect(s.draft!.doc.anchors.filter((a) => a.id !== 'a-gym')).toEqual(fixtureDoc.anchors.filter((a) => a.id !== 'a-gym'));
  });

  it('dragging back to where it started leaves no draft', () => {
    expect(moveGym(moveGym(start(), 570), 600).draft).toBeNull();
  });
});

describe('stacked edits while a preview is open', () => {
  const addTask = (id: string, title: string) => edits.putTask({ id, title, targetMin: 200, minMin: 60, maxMin: 240, priority: 2, weight: 1, splittable: false, placement: { kind: 'auto' } });

  it('a second edit builds on the pending preview instead of silently dropping it', () => {
    const s1 = moveGym(start(), 570);
    const s2 = reduce(s1, { type: 'propose', label: 'Spare time: keep targets', subjectId: null, edit: edits.setMode('target') });
    expect(s2.committed).toBe(s1.committed);
    expect(gym(s2.draft!.doc).startMin).toBe(570);
    expect(s2.draft!.doc.mode).toBe('target');
    expect(s2.draft!.label).toBe('Gym moved · Spare time: keep targets');
    expect(s2.draft!.subjectId).toBeNull();
    const kept = reduce(s2, { type: 'keep' });
    expect(kept.committed.revision).toBe(2);
    expect(gym(kept.committed).startMin).toBe(570);
    expect(kept.committed.mode).toBe('target');
    expect(safe(kept.committed, 80)).toEqual([]);
    // Cancel drops every stacked step.
    expect(reduce(s2, { type: 'cancel' }).committed).toBe(s1.committed);
  });

  it('a stacked edit is never auto-committed, even if it moves nothing on its own', () => {
    const s1 = moveGym(start(), 570);
    const s2 = reduce(s1, { type: 'propose', label: 'Breaks of 15 min', subjectId: null, edit: edits.setBreakFloor(15) });
    expect(s2.draft).toBe(s1.draft); // 15 is already the floor: a no-op leaves the preview as it was
    const s3 = reduce(s1, { type: 'propose', label: 'Breaks of 0 min', subjectId: null, edit: edits.setBreakFloor(0) });
    expect(s3.draft).not.toBeNull();
    expect(s3.committed).toBe(s1.committed);
  });

  it('repeated moves of the same anchor replace its step rather than piling up labels', () => {
    let s = moveGym(start(), 570);
    s = moveGym(s, 560);
    s = moveGym(s, 550);
    expect(s.draft!.steps).toHaveLength(1);
    expect(s.draft!.subjectId).toBe('a-gym');
    expect(gym(s.draft!.doc).startMin).toBe(550);
  });

  it('ids for new things come from the preview, so two pending additions never share an id', () => {
    const s0 = start();
    const firstId = nextId('t', s0.committed.tasks.map((t) => t.id));
    const s1 = reduce(s0, { type: 'propose', label: 'Added A', subjectId: firstId, edit: addTask(firstId, 'A') });
    const base = s1.draft?.doc ?? s1.committed;
    const secondId = nextId('t', base.tasks.map((t) => t.id));
    expect(secondId).not.toBe(firstId);
    const s2 = reduce(s1, { type: 'propose', label: 'Added B', subjectId: secondId, edit: addTask(secondId, 'B') });
    const final = s2.draft?.doc ?? s2.committed;
    expect(final.tasks.map((t) => t.title)).toEqual(expect.arrayContaining(['A', 'B']));
  });

  it('undoing the stacked edits back to the saved day by hand leaves no draft', () => {
    const s1 = reduce(moveGym(start(), 570), { type: 'propose', label: 'targets', subjectId: null, edit: edits.setMode('target') });
    const s2 = reduce(s1, { type: 'propose', label: 'share', subjectId: null, edit: edits.setMode('proportional') });
    expect(s2.draft).not.toBeNull(); // Gym is still moved
    expect(moveGym(s2, 600).draft).toBeNull();
  });
});

describe('collision', () => {
  it('an anchor dragged onto another is previewed with both anchors and every task still accounted for, and cannot be kept', () => {
    const s = moveGym(start(), 700); // 18:40–19:40 over Dinner 19:00–19:45
    const p = previewOf(s)!;
    expect(p.after.result.status).toBe('collision');
    expect(p.after.result.collisions).toEqual([{ anchorIds: ['a-dinner', 'a-gym'], overlapMin: 40 }]);
    expect(s.draft!.doc.anchors).toHaveLength(4);
    const seen = new Set([...p.after.result.allocations.map((a) => a.taskId), ...p.after.result.unscheduled.map((u) => u.taskId)]);
    expect([...seen].sort()).toEqual(fixtureDoc.tasks.map((t) => t.id).sort());
    const kept = reduce(s, { type: 'keep' });
    expect(kept.committed).toBe(s.committed);
    expect(kept.draft).not.toBeNull();
    expect(kept.notice).toMatchObject({ tone: 'refused' });
    expect(kept.notice!.text).toContain('Dinner overlaps Gym by 40 min');
  });
});

describe('edits without consequences save directly; edits with consequences wait for Keep', () => {
  it('a captured task with no gap lands in unscheduled and moves nothing: saved at once', () => {
    const s = reduce(start(), { type: 'propose', label: 'Added “Email supervisor”', subjectId: 't-1', edit: edits.putTask({ id: 't-1', title: 'Email supervisor', targetMin: 30, minMin: 15, maxMin: 60, priority: 3, weight: 1, splittable: false, placement: { kind: 'gaps', gapIds: [] } }) });
    expect(s.draft).toBeNull();
    expect(s.committed.revision).toBe(2);
    expect(solveDoc(s.committed, 80).result.unscheduled).toContainEqual({ taskId: 't-1', reason: 'needs-gap' });
    expect(s.notice!.text).toBe('Added “Email supervisor”. Nothing else moved.');
  });
  it('a new task that takes time from others is held as a preview', () => {
    const s = reduce(start(), { type: 'propose', label: 'Added “Call home”', subjectId: 't-1', edit: edits.putTask({ id: 't-1', title: 'Call home', targetMin: 30, minMin: 30, maxMin: 30, priority: 1, weight: 1, splittable: false, placement: { kind: 'gaps', gapIds: ['gap:a-lunch:a-gym'] } }) });
    expect(s.draft).not.toBeNull();
    expect(s.committed.revision).toBe(1);
    expect(previewOf(s)!.consequences).toBeGreaterThan(0);
  });
  it('changing the mode is previewed because blocks change length', () => {
    const s = reduce(start(), { type: 'propose', label: 'Spare time: keep targets', subjectId: null, edit: edits.setMode('target') });
    expect(s.draft!.doc.mode).toBe('target');
    expect(previewOf(s)!.delta.changed.map((c) => c.subjectId)).toEqual(['t-review', 't-pset', 't-essay', 't-cards']);
  });
  it('removing an anchor reports the tasks that lose their gap instead of moving them', () => {
    const s = reduce(start(), { type: 'propose', label: 'Removed Gym', subjectId: 'a-gym', edit: edits.removeAnchor('a-gym') });
    const p = previewOf(s)!;
    expect(p.after.result.unscheduled).toContainEqual({ taskId: 't-essay', reason: 'needs-gap' });
    expect(p.delta.newlyUnscheduled).toEqual(['t-essay']);
  });
  it('removing a task removes its blocks and any “comes after” pointing at it', () => {
    const withOrder = edits.putTask({ ...fixtureDoc.tasks[4]!, after: ['t-essay', 't-pset'] })(fixtureDoc);
    const out = edits.removeTask('t-essay')(withOrder);
    expect(out.tasks.find((t) => t.id === 't-reading')!.after).toEqual(['t-pset']);
    expect(edits.removeTask('t-pset')(out).tasks.find((t) => t.id === 't-reading')).not.toHaveProperty('after');
    expect(edits.removeTask('t-pages')(fixtureDoc).allocations).toEqual([]);
  });
});

describe('undo and redo', () => {
  it('undo restores the earlier day as a new revision; redo brings the change back', () => {
    const kept = reduce(moveGym(start(), 570), { type: 'keep' });
    const undone = reduce(kept, { type: 'undo' });
    expect(gym(undone.committed).startMin).toBe(600);
    expect(undone.committed.revision).toBe(3);
    expect(undone.committed.allocations).toEqual(start().committed.allocations);
    const redone = reduce(undone, { type: 'redo' });
    expect(gym(redone.committed).startMin).toBe(570);
    expect(redone.committed.revision).toBe(4);
    expect(reduce(redone, { type: 'redo' })).toBe(redone);
  });
  it('a new change clears redo; undo with nothing to undo is a no-op', () => {
    const s0 = start();
    expect(reduce(s0, { type: 'undo' })).toBe(s0);
    const undone = reduce(reduce(moveGym(s0, 570), { type: 'keep' }), { type: 'undo' });
    expect(reduce(moveGym(undone, 630), { type: 'keep' }).redo).toEqual([]);
  });
  it('history handed in at load makes undo work after a reload', () => {
    const kept = reduce(moveGym(start(), 570), { type: 'keep' });
    const reloaded = initialState(kept.committed, 80, [start().committed]);
    expect(gym(reduce(reloaded, { type: 'undo' }).committed).startMin).toBe(600);
  });
});

describe('the moving now boundary never rewrites the past', () => {
  it('a block that has started is frozen where it was planned and comes back identical on every later solve', () => {
    let s = start(80);
    const review = s.committed.allocations.find((a) => a.taskId === 't-review')!;
    expect(review).toMatchObject({ startMin: 80, endMin: 120, state: 'planned' });
    s = reduce(s, { type: 'tick', nowMin: 95 });
    expect(s.committed.allocations.find((a) => a.id === review.id)).toEqual({ ...review, state: 'frozen' });
    // A block starting is saved as a new revision (so a reload sees the same history), but is not an undo step.
    expect(s.committed.revision).toBe(2);
    expect(s.undo).toHaveLength(0);
    expect(reduce(s, { type: 'tick', nowMin: 96 }).committed.revision).toBe(2); // nothing new froze
    for (const now of [150, 300, 420, 700, 960]) {
      s = reduce(s, { type: 'tick', nowMin: now });
      expect(s.committed.allocations.find((a) => a.id === review.id)).toEqual({ ...review, state: 'frozen' });
      expect(safe(s.committed, now)).toEqual([]);
      expect(s.committed.allocations.filter((a) => a.state === 'planned').every((a) => a.startMin >= now)).toBe(true);
    }
  });
  it('an edit after time has passed leaves frozen blocks byte-identical (F-08)', () => {
    let s = reduce(start(80), { type: 'tick', nowMin: 400 });
    const past = s.committed.allocations.filter((a) => a.state !== 'planned');
    expect(past.map((a) => a.id)).toEqual(['al-pages', 'al-review', 'al-pset-1', 'al-pset-2']);
    s = reduce(moveGym(s, 540), { type: 'keep' });
    expect(s.committed.allocations.filter((a) => a.state !== 'planned')).toEqual(past);
  });
  it('settle is idempotent and a day wholly in the future freezes nothing', () => {
    const once = settle(fixtureDoc, 300);
    expect(settle(once, 300)).toEqual(once);
    expect(settle(fixtureDoc, null).allocations.filter((a) => a.state === 'frozen')).toEqual([]);
  });
  it('marking a started block done and clearing a block are explicit edits', () => {
    const s = reduce(start(80), { type: 'tick', nowMin: 95 });
    const done = edits.markDone('al-review')(s.committed);
    expect(done.allocations.find((a) => a.id === 'al-review')!.state).toBe('completed');
    expect(edits.markDone('al-essay')(s.committed)).toEqual(s.committed); // planned blocks cannot be marked done
    expect(edits.clearBlock('al-pages')(s.committed).allocations.some((a) => a.id === 'al-pages')).toBe(false);
  });
});

describe('undo and redo restore edits, never the clock', () => {
  it('undo after time has passed keeps blocks frozen where they actually happened', () => {
    let s = reduce(moveGym(start(80), 570), { type: 'keep' }); // rev 2, planned at now 08:20
    s = reduce(s, { type: 'tick', nowMin: 400 });
    const past = s.committed.allocations.filter((a) => a.state !== 'planned');
    expect(past.length).toBeGreaterThan(0);
    const undone = reduce(s, { type: 'undo' });
    expect(gym(undone.committed).startMin).toBe(600);
    for (const a of past) expect(undone.committed.allocations).toContainEqual(a);
    expect(safe(undone.committed, 400)).toEqual([]);
    const redone = reduce(undone, { type: 'redo' });
    for (const a of past) expect(redone.committed.allocations).toContainEqual(a);
  });
  it('undoing "mark done" and "clear block" does restore that piece of history (they were explicit edits)', () => {
    let s = reduce(start(80), { type: 'tick', nowMin: 95 });
    s = reduce(s, { type: 'propose', label: 'done', subjectId: null, edit: edits.markDone('al-review') });
    if (s.draft) s = reduce(s, { type: 'keep' });
    expect(s.committed.allocations.find((a) => a.id === 'al-review')!.state).toBe('completed');
    s = reduce(s, { type: 'undo' });
    expect(s.committed.allocations.find((a) => a.id === 'al-review')!.state).toBe('frozen');
    s = reduce(s, { type: 'propose', label: 'clear', subjectId: null, edit: edits.clearBlock('al-pages') });
    if (s.draft) s = reduce(s, { type: 'keep' });
    const pagesPast = (d: ScheduleDoc) => d.allocations.filter((a) => a.id === 'al-pages' && a.state !== 'planned');
    expect(pagesPast(s.committed)).toEqual([]); // its time went back to the day (it may be planned again later)
    s = reduce(s, { type: 'undo' });
    expect(pagesPast(s.committed)).toEqual([{ id: 'al-pages', taskId: 't-pages', startMin: 15, endMin: 60, state: 'completed' }]);
    expect(s.committed.allocations.filter((a) => a.id === 'al-pages')).toHaveLength(1);
  });
  it('adopting a document while a preview is open says the preview was not kept', () => {
    const s = reduce(moveGym(start(), 570), { type: 'adopt', doc: { ...fixtureDoc, anchors: [] }, text: 'Imported a file' });
    expect(s.draft).toBeNull();
    expect(s.notice!.text).toContain('The preview you had open (Gym moved) was not kept');
  });
});

describe('adopting a document and making days', () => {
  it('an imported day replaces the open one as an undoable revision', () => {
    const other = { ...fixtureDoc, anchors: [], tasks: [], allocations: [], revision: 40 };
    const s = reduce(start(), { type: 'adopt', doc: other, text: 'Imported.' });
    expect(s.committed).toMatchObject({ revision: 2, anchors: [], id: fixtureDoc.id });
    expect(reduce(s, { type: 'undo' }).committed.anchors).toHaveLength(4);
  });
  it('templates build valid days in the chosen zone; pinned tasks point at real gaps', () => {
    for (const t of TEMPLATES) {
      const d = newDay({ date: '2026-11-12', zone: 'America/Toronto', startWall: '07:00', endWall: '23:00', templateId: t.id });
      if (!d.ok) throw new Error(JSON.stringify(d.error));
      expect(d.value.horizon.lengthMin).toBe(960);
      const { input, result } = solveDoc(d.value, null);
      expect(checkScheduleInvariants(input, result)).toEqual([]);
      expect(result.unscheduled).toEqual([]);
      expect(result.allocations.length).toBeGreaterThanOrEqual(t.tasks.length);
    }
    const study = newDay({ date: '2026-11-12', zone: 'America/Toronto', startWall: '07:00', endWall: '23:00', templateId: 'study-gym' });
    expect(study.ok && study.value.anchors.find((a) => a.id === 'a-gym')).toMatchObject({ startMin: 600, endMin: 660 });
  });
  it('a template that does not fit the chosen hours is refused with the anchor named', () => {
    expect(newDay({ date: '2026-11-12', zone: 'UTC', startWall: '10:00', endWall: '18:00', templateId: 'study-gym' })).toEqual({ ok: false, error: { kind: 'template-outside-window', title: 'Lecture' } });
    expect(newDay({ date: '2026-11-12', zone: 'Mars/Olympus', startWall: '07:00', endWall: '23:00', templateId: 'blank' })).toEqual({ ok: false, error: { kind: 'bad-zone' } });
  });
  it('nextId is the lowest free number', () => {
    expect(nextId('a', ['a-1', 'a-3'])).toBe('a-2');
  });
});

// ---- QA 04 fixes: history is never rewritten by undo/redo, and undo survives a reload exactly ----

const pastOf = (d: ScheduleDoc) => d.allocations.filter((a) => a.state !== 'planned');
const blockKeyOf = (a: { taskId: string; startMin: number; endMin: number }) => `${a.taskId}|${a.startMin}|${a.endMin}`;
const flex = (id: string, len: number): FlexTask => ({ id, title: id, targetMin: len, minMin: len, maxMin: len, priority: 1, weight: 1, splittable: false, placement: { kind: 'auto' } });
const bareDoc = (tasks: FlexTask[]): ScheduleDoc => ({ ...fixtureDoc, breakFloorMin: 0, anchors: [], tasks, allocations: [] });
const applyEdit = (s: PlannerState, edit: (d: ScheduleDoc) => ScheduleDoc, label = 'edit') => {
  const n = reduce(s, { type: 'propose', label, subjectId: null, edit });
  return n.draft ? reduce(n, { type: 'keep' }) : n;
};

describe('undo/redo keep every block of real history (R1, R2, R3)', () => {
  it('undo of "clear block" brings the cleared block back under a fresh id when its derived id is taken by later history', () => {
    let s = initialState(bareDoc([flex('t-x', 60)]), 0);
    s = reduce(s, { type: 'tick', nowMin: 10 });
    s = reduce(s, { type: 'tick', nowMin: 100 });
    s = applyEdit(s, edits.clearBlock('al-x'));
    s = reduce(s, { type: 'tick', nowMin: 110 });
    const real = pastOf(s.committed);
    s = reduce(s, { type: 'undo' });
    expect(pastOf(s.committed)).toEqual(expect.arrayContaining([...real, { id: 'al-x@0', taskId: 't-x', startMin: 0, endMin: 60, state: 'frozen' }]));
    expect(historyProblems(s.committed)).toEqual([]);
    // Redo clears exactly the block the edit cleared, never the one that happened later.
    s = reduce(s, { type: 'redo' });
    expect(pastOf(s.committed)).toEqual(real);
    expect(historyProblems(s.committed)).toEqual([]);
  });

  it('a cleared block does not come back over minutes that have real history since, and the notice says so', () => {
    let s = initialState(bareDoc([flex('t-x', 60), flex('t-y', 60)]), 0);
    s = reduce(s, { type: 'tick', nowMin: 10 }); // x frozen 0..60
    s = applyEdit(s, edits.clearBlock('al-x')); // y is re-planned into 10.. and starts
    s = reduce(s, { type: 'tick', nowMin: 20 });
    const real = pastOf(s.committed);
    expect(real.some((a) => a.startMin < 60)).toBe(true);
    s = reduce(s, { type: 'undo' });
    expect(pastOf(s.committed)).toEqual(expect.arrayContaining(real));
    expect(historyProblems(s.committed)).toEqual([]);
    expect(s.notice!.text).toContain('could not come back');
  });

  it('undo of "add task" after its block started keeps the block and the task as a record that gets no more time', () => {
    let s = initialState(bareDoc([flex('t-a', 60)]), 0);
    s = applyEdit(s, edits.putTask({ ...flex('t-b', 90), title: 'Essay', minMin: 30, maxMin: 120 }));
    s = reduce(s, { type: 'tick', nowMin: 70 });
    const started = pastOf(s.committed).find((a) => a.taskId === 't-b')!;
    s = reduce(s, { type: 'undo' });
    expect(pastOf(s.committed)).toContainEqual(started);
    const record = s.committed.tasks.find((t) => t.id === 't-b')!;
    expect(record).toMatchObject({ title: 'Essay', minMin: started.endMin - started.startMin, maxMin: started.endMin - started.startMin });
    expect(s.committed.allocations.filter((a) => a.taskId === 't-b' && a.state === 'planned')).toEqual([]);
    expect(s.notice!.text).toContain('“Essay” stays as history');
    expect(historyProblems(s.committed)).toEqual([]);
    expect(safe(s.committed, 70)).toEqual([]);
    // Redo brings the real task back (no record left behind).
    s = reduce(s, { type: 'redo' });
    expect(s.committed.tasks.find((t) => t.id === 't-b')).toMatchObject({ maxMin: 120 });
    expect(pastOf(s.committed)).toContainEqual(started);
  });

  it('settle never drops history of a task that is gone; only removeTask (explicit) deletes it', () => {
    const d: ScheduleDoc = { ...bareDoc([flex('t-a', 30)]), allocations: [{ id: 'al-gone', taskId: 't-gone', startMin: 0, endMin: 20, state: 'completed' }] };
    const settled = settle(d, 40);
    expect(pastOf(settled)).toContainEqual(d.allocations[0]);
    expect(historyProblems(settled)).toEqual([]);
    expect(pastOf(edits.removeTask('t-gone')(settled)).some((a) => a.taskId === 't-gone')).toBe(false);
  });

  it('undo of an import restores the day you had exactly; redo restores the imported day with its own history', () => {
    let s = reduce(start(80), { type: 'tick', nowMin: 400 });
    const mine = pastOf(s.committed);
    const imported: ScheduleDoc = { ...fixtureDoc, revision: 9, allocations: [{ id: 'al-pages', taskId: 't-pages', startMin: 15, endMin: 60, state: 'completed' }, { id: 'al-reading', taskId: 't-reading', startMin: 220, endMin: 280, state: 'completed' }] };
    s = reduce(s, { type: 'adopt', doc: imported, text: 'Imported' });
    const theirs = pastOf(s.committed);
    s = reduce(s, { type: 'undo' });
    expect(pastOf(s.committed)).toEqual(mine);
    s = reduce(s, { type: 'redo' });
    expect(pastOf(s.committed)).toEqual(theirs);
    expect(historyProblems(s.committed)).toEqual([]);
  });

  it('"take theirs" (adopt) undone later keeps the blocks of my own plan that started since', () => {
    let s = start(80);
    const other: ScheduleDoc = { ...fixtureDoc, tasks: fixtureDoc.tasks.slice(0, 1), allocations: [] };
    const mineAtAdopt = pastOf(s.committed);
    s = reduce(s, { type: 'adopt', doc: other, text: 'Took theirs' });
    const atAdopt = new Set(pastOf(s.committed).map(blockKeyOf));
    s = reduce(s, { type: 'tick', nowMin: 400 });
    const since = pastOf(s.committed).filter((a) => !atAdopt.has(blockKeyOf(a)));
    expect(since.length).toBeGreaterThan(0); // blocks of their plan really started between 80 and 400
    s = reduce(s, { type: 'undo' });
    expect(s.committed.tasks).toEqual(fixtureDoc.tasks);
    // Every block that happened since the adopt is still recorded, exactly as it was.
    for (const b of since) expect(pastOf(s.committed).map(blockKeyOf)).toContain(blockKeyOf(b));
    // History is only what happened: my history from before the adopt plus what ran since. My old
    // plan for 80..400 never ran (theirs did), so none of it is frozen.
    const real = new Set([...mineAtAdopt, ...since].map(blockKeyOf));
    for (const a of pastOf(s.committed)) expect(real.has(blockKeyOf(a))).toBe(true);
    expect(s.committed.allocations.filter((a) => a.state === 'planned' && a.startMin < 400)).toEqual([]);
    // Tasks of the blocks that ran are there (as records if my plan did not have them).
    for (const b of since) expect(s.committed.tasks.some((t) => t.id === b.taskId)).toBe(true);
    expect(historyProblems(s.committed)).toEqual([]);
    expect(safe(s.committed, 400)).toEqual([]);
    // Redo puts their day back, still with everything that ran since, and invents nothing either.
    s = reduce(s, { type: 'redo' });
    for (const b of since) expect(pastOf(s.committed).map(blockKeyOf)).toContain(blockKeyOf(b));
    for (const a of pastOf(s.committed)) expect(real.has(blockKeyOf(a)) || atAdopt.has(blockKeyOf(a))).toBe(true);
    expect(historyProblems(s.committed)).toEqual([]);
  });

  it('undo of an import after the clock moved on does not freeze the old plan for minutes it did not run', () => {
    let s = start(80);
    const mine = pastOf(s.committed).map(blockKeyOf);
    s = reduce(s, { type: 'adopt', doc: { ...fixtureDoc, tasks: [], allocations: [] }, text: 'Imported' }); // nothing of theirs can start
    s = reduce(s, { type: 'tick', nowMin: 500 });
    s = reduce(s, { type: 'undo' });
    expect(pastOf(s.committed).map(blockKeyOf)).toEqual(mine);
    expect(s.committed.allocations.filter((a) => a.state === 'planned' && a.startMin < 500)).toEqual([]);
  });

  it('random sequences of edits, ticks, undo, redo and imports never create overlapping, duplicate or orphaned history; the clock only ever adds history', () => {
    let seed = 7;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    for (let run = 0; run < 30; run++) {
      let s = start(60);
      let now = 60;
      for (let step = 0; step < 25; step++) {
        const pick = rnd(9);
        let a: Action;
        const frozen = pastOf(s.committed);
        if (pick === 0) a = { type: 'tick', nowMin: (now = Math.min(960, now + 10 + rnd(60))) };
        else if (pick === 1) a = { type: 'undo' };
        else if (pick === 2) a = { type: 'redo' };
        else if (pick === 3) a = { type: 'propose', label: 'gym', subjectId: 'a-gym', edit: edits.moveAnchor('a-gym', 480 + 5 * rnd(60)) };
        else if (pick === 4 && frozen.length > 0) a = { type: 'propose', label: 'clear', subjectId: null, edit: edits.clearBlock(frozen[rnd(frozen.length)]!.id) };
        else if (pick === 5 && frozen.length > 0) a = { type: 'propose', label: 'done', subjectId: null, edit: edits.markDone(frozen[rnd(frozen.length)]!.id) };
        else if (pick === 6) a = { type: 'propose', label: 'add', subjectId: null, edit: edits.putTask({ ...flex(`t-n${step}`, 30), minMin: 15, maxMin: 45 }) };
        else if (pick === 7) a = { type: 'adopt', doc: { ...fixtureDoc, anchors: fixtureDoc.anchors.slice(rnd(3)) }, text: 'import' };
        else a = { type: 'propose', label: 'mode', subjectId: null, edit: edits.setMode(rnd(2) ? 'target' : 'proportional') };
        const before = s;
        s = reduce(s, a);
        if (s.draft) s = reduce(s, s.draft && collision(s) ? { type: 'cancel' } : { type: 'keep' });
        expect(historyProblems(s.committed)).toEqual([]);
        if (a.type === 'tick') {
          // The clock only ever adds history.
          for (const b of pastOf(before.committed)) expect(s.committed.allocations).toContainEqual(b);
        }
      }
    }
  });
});

const collision = (s: PlannerState) => previewOf(s)!.after.result.status !== 'ok';

describe('undo history survives a reload exactly (R4)', () => {
  /** What useDay does: write each journal entry with its kind; on load rebuild from the stored log. */
  async function persistAndReload(states: PlannerState[], now: number) {
    const store = createMemoryStore();
    let stored = 0;
    const seen = new Set<number>();
    for (const st of states) for (const e of st.journal as JournalEntry[]) {
      if (seen.has(e.doc.revision)) continue;
      seen.add(e.doc.revision);
      const r = await store.commit(e.doc, { expected: stored, kind: e.kind });
      if (!r.ok) throw new Error(JSON.stringify(r.error));
      stored = e.doc.revision;
    }
    const head = await store.load(fixtureDoc.id);
    const log = await store.history(fixtureDoc.id, 50);
    if (!head.ok || !head.value || !log.ok) throw new Error('store');
    const older = log.value.filter((e) => e.doc.revision < head.value!.revision).reverse();
    return restoreState(head.value, now, older, log.value[0]!.kind);
  }

  it('after edit, undo and a tick, a reload has the same undo and redo stacks as the session that wrote them', async () => {
    const states: PlannerState[] = [];
    let s = freshState(fixtureDoc, 80); states.push(s);
    s = reduce(moveGym(s, 570), { type: 'keep' }); states.push(s);
    s = reduce(moveGym(s, 540), { type: 'keep' }); states.push(s);
    s = reduce(s, { type: 'undo' }); states.push(s);
    s = reduce(s, { type: 'tick', nowMin: 95 }); states.push(s);
    expect(s.undo).toHaveLength(1);
    expect(s.redo).toHaveLength(1);
    const reloaded = await persistAndReload(states, 95);
    expect(reloaded.undo.map((u) => [u.before.revision, u.after.revision, u.kind])).toEqual(s.undo.map((u) => [u.before.revision, u.after.revision, u.kind]));
    expect(reloaded.redo.map((u) => [u.before.revision, u.after.revision, u.kind])).toEqual(s.redo.map((u) => [u.before.revision, u.after.revision, u.kind]));
    // And they do the same thing.
    expect(gym(reduce(reloaded, { type: 'undo' }).committed).startMin).toBe(gym(reduce(s, { type: 'undo' }).committed).startMin);
    expect(gym(reduce(reloaded, { type: 'redo' }).committed).startMin).toBe(540);
    // Undoing the only remaining step and then once more: before the reload this is a no-op, and after it too.
    const back = reduce(reloaded, { type: 'undo' });
    expect(gym(back.committed).startMin).toBe(600);
    expect(reduce(back, { type: 'undo' })).toBe(back);
  });

  it('an undone import is still a whole-document step after a reload', async () => {
    const states: PlannerState[] = [];
    let s = freshState(fixtureDoc, 80); states.push(s);
    s = reduce(s, { type: 'adopt', doc: { ...fixtureDoc, anchors: [] }, text: 'Imported' }); states.push(s);
    const reloaded = await persistAndReload(states, 80);
    expect(reloaded.undo.map((u) => u.kind)).toEqual(['replace']);
    expect(reduce(reloaded, { type: 'undo' }).committed.anchors).toHaveLength(4);
  });

  it('stacksFromLog: a kind-less log treats revisions that only freeze blocks as the clock', () => {
    let s = start(80);
    const r1 = s.committed;
    s = reduce(moveGym(s, 570), { type: 'keep' });
    const r2 = s.committed;
    s = reduce(s, { type: 'tick', nowMin: 95 });
    const r3 = s.committed;
    expect(stacksFromLog([r1, r2, r3].map((doc) => ({ doc, kind: null }))).undo.map((u) => u.after.revision)).toEqual([2]);
    // A kind-less clear (removes history) is an edit, not the clock.
    const r4 = { ...r3, revision: 4, allocations: r3.allocations.filter((a) => a.state === 'planned') };
    expect(stacksFromLog([r1, r2, r3, r4].map((doc) => ({ doc, kind: null }))).undo).toHaveLength(2);
  });
});
