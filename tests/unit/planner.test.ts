import { describe, expect, it } from 'vitest';
import { checkScheduleInvariants } from '../../src/domain/invariants';
import type { ScheduleDoc } from '../../src/domain/types';
import { input as fixtureInput } from '../../src/fixtures/studyGymDay';
import { newDay, TEMPLATES } from '../../src/state/day';
import { edits, initialState, inputOf, nextId, previewOf, reduce, settle, solveDoc } from '../../src/state/planner';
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
