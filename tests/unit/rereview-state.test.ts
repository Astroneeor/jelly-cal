// Independent re-review of 573dc08 (state / store / sync). Each test states the expected behaviour;
// a failure is a confirmed defect.
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { openIdbStore } from '../../src/adapters/store-idb';
import { createMemoryStore } from '../../src/adapters/store-memory';
import type { PushOutcome, ScheduleStore } from '../../src/adapters/ports';
import type { ScheduleDoc } from '../../src/domain/types';
import { input as fixtureInput } from '../../src/fixtures/studyGymDay';
import { reduce, restoreState, settle, initialState } from '../../src/state/planner';
import { pushDay, type AccountPort } from '../../src/state/syncPush';

const { nowMin: _n, ...horizon } = fixtureInput.horizon;
const fixtureDoc: ScheduleDoc = {
  schemaVersion: 1, id: 'day-2026-11-12', revision: 1, horizon, mode: 'proportional', breakFloorMin: 15,
  anchors: fixtureInput.anchors, tasks: fixtureInput.tasks, allocations: fixtureInput.fixed,
};
const pastOf = (d: ScheduleDoc) => d.allocations.filter((a) => a.state !== 'planned');
const ok = <T>(r: { ok: true; value: T } | { ok: false; error: unknown }): T => { if (!r.ok) throw new Error(JSON.stringify(r.error)); return r.value; };

/** Minimal server with commit_schedule's optimistic check. */
function fakeServer() {
  const srv = { revision: 0, doc: null as ScheduleDoc | null };
  const port: AccountPort = {
    account: () => 'u1',
    async push(doc, base): Promise<PushOutcome> {
      if (srv.doc === null && base !== 0) return { kind: 'rejected', detail: 'unknown schedule' };
      if (srv.doc !== null && base !== srv.revision) return { kind: 'conflict', remote: srv.doc };
      srv.revision += 1;
      srv.doc = { ...doc, revision: srv.revision };
      return { kind: 'accepted', revision: srv.revision };
    },
  };
  return { srv, port };
}

describe('sync: a stale tab cannot push an older revision over a newer one', () => {
  it('tab B (holding local rev 1) pushes after tab A pushed local rev 2 with the shared sync base: the server must not end up with rev 1 content', async () => {
    const store: ScheduleStore = createMemoryStore(); // one browser profile, two tabs
    const v1 = { ...fixtureDoc, revision: 1, anchors: fixtureDoc.anchors.map((a, i) => (i === 0 ? { ...a, title: 'OLD' } : a)) };
    const v2 = { ...fixtureDoc, revision: 2, anchors: fixtureDoc.anchors.map((a, i) => (i === 0 ? { ...a, title: 'NEW' } : a)) };
    ok(await store.commit(v1, { expected: 0, kind: 'open' }));
    ok(await store.commit(v2, { expected: 1, kind: 'edit' })); // tab A edits; tab B still shows v1 (savedRevision 1)
    const { srv, port } = fakeServer();
    // User signs in; both tabs get the auth event and push their open day.
    expect((await pushDay(store, port, v2)).kind).toBe('accepted'); // tab A
    const b = await pushDay(store, port, v1); // tab B, a stale tab
    expect(b.kind).not.toBe('accepted');
    expect(srv.doc!.anchors[0]!.title).toBe('NEW');
  });
});

describe('undo never drops or rewrites history recorded by the clock', () => {
  it('undo of an import (replace) keeps the blocks that froze after the import', () => {
    let s = initialState(fixtureDoc, 80);
    const other: ScheduleDoc = { ...fixtureDoc, tasks: fixtureDoc.tasks.slice(0, 1), allocations: [] };
    s = reduce(s, { type: 'adopt', doc: other, text: 'Took theirs' });
    const atAdopt = new Set(pastOf(s.committed).map((a) => JSON.stringify(a)));
    s = reduce(s, { type: 'tick', nowMin: 400 });
    const sinceAdopt = pastOf(s.committed).filter((a) => !atAdopt.has(JSON.stringify(a)));
    expect(sinceAdopt.length).toBeGreaterThan(0);
    s = reduce(s, { type: 'undo' });
    for (const b of sinceAdopt) expect(pastOf(s.committed)).toContainEqual(b);
  });
});

describe('history frozen while the app was closed is saved', () => {
  it('a block that started before load is frozen in memory and then written as a revision', () => {
    const stored = { ...settle(fixtureDoc, 80), revision: 1 }; // saved with planned blocks ahead of 80
    let s = restoreState(stored, 400, []);
    expect(pastOf(s.committed).length).toBeGreaterThan(pastOf(stored).length); // frozen on load
    s = reduce(s, { type: 'tick', nowMin: 401 });
    s = reduce(s, { type: 'tick', nowMin: 402 });
    // Either the frozen past is journaled as a revision, or memory and storage agree on the past.
    const saved = s.journal.length > 0 || JSON.stringify(pastOf(s.committed)) === JSON.stringify(pastOf(stored));
    expect(saved).toBe(true);
  });
});

describe('two tabs on the same day', () => {
  it('the same clock tick in two tabs does not lock the second tab out', async () => {
    const store = createMemoryStore();
    const stored = { ...settle(fixtureDoc, 80), revision: 1 };
    ok(await store.commit(stored, { expected: 0, kind: 'open' }));
    const tabA = reduce(restoreState(stored, 80, []), { type: 'tick', nowMin: 400 });
    const tabB = reduce(restoreState(stored, 80, []), { type: 'tick', nowMin: 400 });
    expect(tabA.journal.map((e) => e.kind)).toEqual(['tick']);
    expect(tabA.journal[0]!.doc).toEqual(tabB.journal[0]!.doc); // identical content
    ok(await store.commit(tabA.journal[0]!.doc, { expected: 1, kind: 'tick' }));
    const rB = await store.commit(tabB.journal[0]!.doc, { expected: 1, kind: 'tick' });
    // useDay shows STALE_TEXT and stops saving tab B for good on this result.
    expect(rB.ok || rB.error.kind !== 'stale').toBe(true);
  });
});

describe('IndexedDB replaceUnreadable', () => {
  it('refuses to overwrite a record that is readable (another tab already replaced and edited it)', async () => {
    const store = ok(await openIdbStore(`rr-${Math.random().toString(36).slice(2)}`));
    const mine = { ...settle(fixtureDoc, 400), revision: 1 };
    ok(await store.commit(mine, { expected: 0, kind: 'open' }));
    ok(await store.commit({ ...mine, revision: 2 }, { expected: 1, kind: 'tick' }));
    const fromStaleTab = { ...fixtureDoc, anchors: [], allocations: [] };
    const r = await store.replaceUnreadable(fromStaleTab);
    const head = ok(await store.load(fixtureDoc.id))!;
    expect(r.ok).toBe(false);
    expect(pastOf(head)).toEqual(pastOf(mine));
  });
});
