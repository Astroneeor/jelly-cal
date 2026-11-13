// Coder fixes for the QA 04 re-review (state2): the cases around the reviewer's repros.
import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { describe, expect, it } from 'vitest';
import { openIdbStore } from '../../src/adapters/store-idb';
import { createMemoryStore } from '../../src/adapters/store-memory';
import type { PushOutcome, ScheduleStore } from '../../src/adapters/ports';
import type { ScheduleDoc } from '../../src/domain/types';
import { input as fixtureInput } from '../../src/fixtures/studyGymDay';
import { freshState, reduce, restoreState, settle } from '../../src/state/planner';
import { pushDay, type AccountPort } from '../../src/state/syncPush';
import { reloadsOnStale } from '../../src/ui/useDay';

const { nowMin: _n, ...horizon } = fixtureInput.horizon;
const fixtureDoc: ScheduleDoc = {
  schemaVersion: 1, id: 'day-2026-11-12', revision: 1, horizon, mode: 'proportional', breakFloorMin: 15,
  anchors: fixtureInput.anchors, tasks: fixtureInput.tasks, allocations: fixtureInput.fixed,
};
const pastOf = (d: ScheduleDoc) => d.allocations.filter((a) => a.state !== 'planned');
const ok = <T>(r: { ok: true; value: T } | { ok: false; error: unknown }): T => { if (!r.ok) throw new Error(JSON.stringify(r.error)); return r.value; };
const titled = (revision: number, title: string): ScheduleDoc => ({ ...fixtureDoc, revision, anchors: fixtureDoc.anchors.map((a, i) => (i === 0 ? { ...a, title } : a)) });

function fakeServer() {
  const srv = { revision: 0, doc: null as ScheduleDoc | null, pushes: 0, cleared: 0 };
  const port: AccountPort = {
    account: () => 'u1',
    clearConflict: () => { srv.cleared++; },
    async push(doc, base): Promise<PushOutcome> {
      srv.pushes++;
      if (srv.doc === null && base !== 0) return { kind: 'rejected', detail: 'unknown schedule' };
      if (srv.doc !== null && base !== srv.revision) return { kind: 'conflict', remote: srv.doc };
      srv.revision += 1;
      srv.doc = { ...doc, revision: srv.revision };
      return { kind: 'accepted', revision: srv.revision };
    },
  };
  return { srv, port };
}

describe('pushDay', () => {
  it('a tab whose copy is older than what this device stored is not pushed, and says so', async () => {
    const store = createMemoryStore();
    ok(await store.commit(titled(1, 'OLD'), { expected: 0, kind: 'open' }));
    ok(await store.commit(titled(2, 'NEW'), { expected: 1, kind: 'edit' }));
    const { srv, port } = fakeServer();
    expect(await pushDay(store, port, titled(1, 'OLD'))).toEqual({ kind: 'stale-local', stored: 2 });
    expect(srv.pushes).toBe(0);
  });

  it('a conflict with a server copy identical to mine is no conflict: its revision becomes the base', async () => {
    const store = createMemoryStore();
    ok(await store.commit(titled(3, 'same'), { expected: 0, kind: 'open' }));
    const { srv, port } = fakeServer();
    srv.revision = 7; srv.doc = { ...titled(1, 'same'), revision: 7 }; // e.g. pushed by an older build whose base was dropped
    expect(await pushDay(store, port, titled(3, 'same'))).toEqual({ kind: 'accepted', revision: 7 });
    expect(ok(await store.getSyncBase('u1', fixtureDoc.id))).toBe(7);
    expect(srv.cleared).toBe(1);
    expect(srv.revision).toBe(7); // nothing written on the server
  });

  it('a conflict with a different server copy is still a conflict (equality only, never last-write-wins)', async () => {
    const store = createMemoryStore();
    ok(await store.commit(titled(3, 'mine'), { expected: 0, kind: 'open' }));
    const { srv, port } = fakeServer();
    srv.revision = 7; srv.doc = { ...titled(1, 'theirs'), revision: 7 };
    expect((await pushDay(store, port, titled(3, 'mine'))).kind).toBe('conflict');
    expect(srv.doc.anchors[0]!.title).toBe('theirs');
    expect(ok(await store.getSyncBase('u1', fixtureDoc.id))).toBeNull();
  });

  it('a revision already synced is not pushed again (no new server revision on every page load)', async () => {
    const store = createMemoryStore();
    ok(await store.commit(titled(1, 'a'), { expected: 0, kind: 'open' }));
    const { srv, port } = fakeServer();
    expect(await pushDay(store, port, titled(1, 'a'))).toEqual({ kind: 'accepted', revision: 1 });
    expect(await pushDay(store, port, titled(1, 'a'))).toEqual({ kind: 'accepted', revision: 1 });
    expect(srv.pushes).toBe(1);
    ok(await store.commit(titled(2, 'b'), { expected: 1, kind: 'edit' }));
    expect(await pushDay(store, port, titled(2, 'b'))).toEqual({ kind: 'accepted', revision: 2 });
    expect(srv.pushes).toBe(2);
    // After "keep mine" the base no longer names my revision: the next push goes to the server.
    ok(await store.setSyncBase('u1', fixtureDoc.id, 2));
    expect(ok(await store.getSyncedLocal('u1', fixtureDoc.id))).toBeNull();
  });
});

describe('restoring a day', () => {
  it('blocks frozen on load are journaled as one tick revision; a day with nothing to freeze journals nothing', () => {
    const stored = { ...settle(fixtureDoc, 80), revision: 4 };
    const s = restoreState(stored, 400, []);
    expect(s.journal).toEqual([{ doc: s.committed, kind: 'tick' }]);
    expect(s.committed.revision).toBe(5);
    expect(s.undo).toEqual([]);
    expect(restoreState(stored, 80, []).journal).toEqual([]);
    expect(restoreState(stored, 80, []).committed.revision).toBe(4);
  });
  it('a fresh day is one open revision at its own number, even if blocks freeze', () => {
    const template = settle(fixtureDoc, 80); // planned blocks from 80 on
    const s = freshState(template, 400);
    expect(s.journal).toEqual([{ doc: s.committed, kind: 'open' }]);
    expect(s.committed.revision).toBe(1);
    expect(pastOf(s.committed).length).toBeGreaterThan(pastOf(template).length);
  });
});

const stores: [string, () => Promise<ScheduleStore>][] = [
  ['memory', async () => createMemoryStore()],
  ['indexeddb', async () => ok(await openIdbStore(`s2-${Math.random().toString(36).slice(2)}`))],
];

describe.each(stores)('store %s', (_name, make) => {
  it('the same revision with the same content written twice is saved once; different content is still stale', async () => {
    const store = await make();
    const base = { ...settle(fixtureDoc, 80), revision: 1 };
    ok(await store.commit(base, { expected: 0, kind: 'open' }));
    const a = reduce(restoreState(base, 80, []), { type: 'tick', nowMin: 400 }).journal[0]!.doc;
    ok(await store.commit(a, { expected: 1, kind: 'tick' }));
    expect(await store.commit(structuredClone(a), { expected: 1, kind: 'tick' })).toEqual({ ok: true, value: undefined });
    expect(ok(await store.history(fixtureDoc.id, 10)).map((e) => e.doc.revision)).toEqual([2, 1]);
    expect(await store.commit({ ...a, anchors: [] }, { expected: 1, kind: 'edit' })).toEqual({ ok: false, error: { kind: 'stale', stored: 2 } });
  });
  it('replaceUnreadable never overwrites a readable record', async () => {
    const store = await make();
    ok(await store.commit(titled(1, 'mine'), { expected: 0, kind: 'open' }));
    expect(await store.replaceUnreadable(titled(1, 'file'))).toEqual({ ok: false, error: { kind: 'stale', stored: 1 } });
    expect(ok(await store.load(fixtureDoc.id))!.anchors[0]!.title).toBe('mine');
  });
});

describe('indexeddb: the old log of a replaced day', () => {
  it('is set aside (kept), and history stops at an entry it cannot read instead of failing', async () => {
    const name = `s2-up-${Math.random().toString(36).slice(2)}`;
    const store = ok(await openIdbStore(name));
    ok(await store.commit(titled(1, 'v1'), { expected: 0, kind: 'open' }));
    ok(await store.commit(titled(2, 'v2'), { expected: 1, kind: 'edit' }));
    const raw = await openDB(name, 1);
    await raw.put('revisions', { ...titled(3, 'v3'), schemaVersion: 2 }, [fixtureDoc.id, 3]);
    await raw.put('revisions', titled(4, 'v4'), [fixtureDoc.id, 4]);
    await raw.put('schedules', titled(4, 'v4'), fixtureDoc.id);
    // history: the readable run back from the newest (4), stopping at 3
    expect(ok(await store.history(fixtureDoc.id, 10)).map((e) => e.doc.revision)).toEqual([4]);
    await raw.put('schedules', { ...titled(5, 'v5'), schemaVersion: 2 }, fixtureDoc.id);
    raw.close();
    expect(ok(await store.replaceUnreadable(titled(1, 'imported')))).toBe(6);
    expect(ok(await store.history(fixtureDoc.id, 10))).toEqual([{ doc: titled(6, 'imported'), kind: 'open' }]);
    const check = await openDB(name, 1);
    const aside = (await check.getAllKeys('meta')).filter((k) => String(k).startsWith('unreadable-log:'));
    expect(aside).toHaveLength(4);
    expect(await check.get('meta', `unreadable-log:${JSON.stringify([fixtureDoc.id, 6, 2])}`)).toEqual({ doc: titled(2, 'v2'), kind: 'edit' });
    check.close();
  });
});

describe('a refused tick does not wedge the tab', () => {
  it('reloads only for a lone clock tick with nothing of the user pending', () => {
    expect(reloadsOnStale({ kind: 'tick', revision: 5 }, 5, false)).toBe(true);
    expect(reloadsOnStale({ kind: 'tick', revision: 5 }, 6, false)).toBe(false); // an edit is queued after it
    expect(reloadsOnStale({ kind: 'tick', revision: 5 }, 5, true)).toBe(false); // a preview is open
    expect(reloadsOnStale({ kind: 'edit', revision: 5 }, 5, false)).toBe(false);
  });
});
