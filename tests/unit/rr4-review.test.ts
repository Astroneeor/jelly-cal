// Independent review (rr4) of commit 634999a. Each test here failed against that commit (the
// 'FAILS' comments describe that behaviour) and passes after the rr4 fixes.
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import type { ScheduleDoc } from '../../src/domain/types';
import { input as fixtureInput } from '../../src/fixtures/studyGymDay';
import { historyProblems, initialState, reduce } from '../../src/state/planner';
import { createMemoryStore } from '../../src/adapters/store-memory';
import type { PushOutcome, ScheduleStore } from '../../src/adapters/ports';
import { pushDay, type AccountPort } from '../../src/state/syncPush';
import { reloadsOnStale } from '../../src/ui/useDay';
import { stacksFromLog } from '../../src/state/planner';

const { nowMin: _n, ...horizon } = fixtureInput.horizon;
const fixtureDoc: ScheduleDoc = {
  schemaVersion: 1, id: 'day-2026-11-12', revision: 1, horizon, mode: 'proportional', breakFloorMin: 15,
  anchors: fixtureInput.anchors, tasks: fixtureInput.tasks, allocations: fixtureInput.fixed,
};
const pastOf = (d: ScheduleDoc) => d.allocations.filter((a) => a.state !== 'planned');
const key = (a: { taskId: string; startMin: number; endMin: number }) => `${a.taskId}|${a.startMin}|${a.endMin}`;

describe('rr4: undo/redo of a replace never drops real history', () => {
  it('undo -> redo -> undo of an adopt keeps the blocks that really ran after the adopt', () => {
    let s = initialState(fixtureDoc, 80);
    const other: ScheduleDoc = { ...fixtureDoc, tasks: fixtureDoc.tasks.slice(0, 1), allocations: [] };
    s = reduce(s, { type: 'adopt', doc: other, text: 'Took theirs' });
    const atAdopt = new Set(pastOf(s.committed).map(key));
    s = reduce(s, { type: 'tick', nowMin: 400 });
    const since = pastOf(s.committed).filter((a) => !atAdopt.has(key(a)));
    expect(since.length).toBeGreaterThan(0); // their plan really ran between 80 and 400

    s = reduce(s, { type: 'undo' });
    for (const b of since) expect(pastOf(s.committed).map(key)).toContain(key(b)); // holds (first undo is fine)
    s = reduce(s, { type: 'redo' });
    for (const b of since) expect(pastOf(s.committed).map(key)).toContain(key(b)); // holds
    s = reduce(s, { type: 'undo' });
    // FAILS: the undo step created by redo has `after` = a doc that already contains `since`, so
    // applyReplace treats those real blocks as "from's own history" and drops them.
    for (const b of since) expect(pastOf(s.committed).map(key)).toContain(key(b));
    expect(historyProblems(s.committed)).toEqual([]);
  });

  it('blocks of my own plan that ran while the adopt was undone survive a later redo + undo', () => {
    let s = initialState(fixtureDoc, 80);
    const other: ScheduleDoc = { ...fixtureDoc, tasks: fixtureDoc.tasks.slice(0, 1), allocations: [] };
    s = reduce(s, { type: 'adopt', doc: other, text: 'Took theirs' });
    s = reduce(s, { type: 'undo' }); // back on my plan at 80
    const beforeRun = new Set(pastOf(s.committed).map(key));
    s = reduce(s, { type: 'tick', nowMin: 400 });
    const ranMine = pastOf(s.committed).filter((a) => !beforeRun.has(key(a)));
    expect(ranMine.length).toBeGreaterThan(0); // my plan really ran 80..400
    s = reduce(s, { type: 'redo' });
    for (const b of ranMine) expect(pastOf(s.committed).map(key)).toContain(key(b)); // holds
    s = reduce(s, { type: 'undo' });
    // FAILS: my own blocks that ran 80..400 are dropped by the second undo.
    for (const b of ranMine) expect(pastOf(s.committed).map(key)).toContain(key(b));
  });
});

const ok = <T>(r: { ok: true; value: T } | { ok: false; error: unknown }): T => { if (!r.ok) throw new Error(JSON.stringify(r.error)); return r.value; };
const titled = (revision: number, title: string): ScheduleDoc => ({ ...fixtureDoc, revision, anchors: fixtureDoc.anchors.map((a, i) => (i === 0 ? { ...a, title } : a)) });

describe('rr4: stale tab push (Q1) is checked, not enforced', () => {
  it('a tab whose stale-local check passed still pushes older content over newer once another tab saves and syncs in between', async () => {
    const inner = createMemoryStore();
    ok(await inner.commit(titled(1, 'OLD'), { expected: 0, kind: 'open' }));
    const srv = { revision: 0, doc: null as ScheduleDoc | null };
    const port: AccountPort = {
      account: () => 'u1',
      async push(doc, base): Promise<PushOutcome> {
        if (srv.doc === null && base !== 0) return { kind: 'rejected', detail: 'unknown schedule' };
        if (srv.doc !== null && base !== srv.revision) return { kind: 'conflict', remote: srv.doc };
        srv.revision += 1; srv.doc = { ...doc, revision: srv.revision };
        return { kind: 'accepted', revision: srv.revision };
      },
    };
    // Tab A saved rev 1 (not yet synced) and starts its push. Right after A's stale-local load() check
    // passes, tab B (same browser) saves rev 2 on top of it and syncs it (base 0 -> server rev 1).
    let raced = false;
    const tabA: ScheduleStore = {
      ...inner,
      async load(id) {
        const r = await inner.load(id);
        if (!raced) {
          raced = true;
          ok(await inner.commit(titled(2, 'NEW'), { expected: 1, kind: 'edit' }));
          expect((await pushDay(inner, port, titled(2, 'NEW'))).kind).toBe('accepted'); // tab B
        }
        return r;
      },
    };
    // A then reads the shared sync base B just advanced, and pushes rev 1 on it.
    const r = await pushDay(tabA, port, titled(1, 'OLD'));
    // FAILS: A is accepted and the server now holds OLD content on top of NEW.
    expect(r.kind).not.toBe('accepted');
    expect(srv.doc!.anchors[0]!.title).toBe('NEW');
  });
});

describe('rr4 fixes: the replace step remembers each side\'s own history', () => {
  it('after a reload (stacks rebuilt from the revision log) undo -> redo -> undo still keeps blocks that ran after the adopt', () => {
    let s = initialState(fixtureDoc, 80);
    const opened = s.committed;
    const other: ScheduleDoc = { ...fixtureDoc, tasks: fixtureDoc.tasks.slice(0, 1), allocations: [] };
    s = reduce(s, { type: 'adopt', doc: other, text: 'Took theirs' });
    const atAdopt = new Set(pastOf(s.committed).map(key));
    s = reduce(s, { type: 'tick', nowMin: 400 });
    const since = pastOf(s.committed).filter((a) => !atAdopt.has(key(a)));
    expect(since.length).toBeGreaterThan(0);
    s = reduce(s, { type: 'undo' });
    s = reduce(s, { type: 'redo' });
    // Reload: rebuild the stacks from the journal, as restoreState does from the stored log.
    const stacks = stacksFromLog([{ doc: opened, kind: 'open' as const }, ...s.journal]);
    expect(stacks.undo.map((u) => u.kind)).toEqual(['replace']);
    s = { ...s, undo: stacks.undo, redo: stacks.redo };
    s = reduce(s, { type: 'undo' });
    for (const b of since) expect(pastOf(s.committed).map(key)).toContain(key(b));
    expect(historyProblems(s.committed)).toEqual([]);
  });
});

describe('rr4 fixes: a refused edit is not discarded by a later tick reload', () => {
  it('a lone tick does not reload once a user write of this day was refused as stale', () => {
    expect(reloadsOnStale({ kind: 'tick', revision: 7 }, 7, false, false)).toBe(true);
    expect(reloadsOnStale({ kind: 'tick', revision: 7 }, 7, false, true)).toBe(false);
  });
});
