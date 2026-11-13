import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { afterEach, describe, expect, it } from 'vitest';
import { openIdbStore, openStore } from '../../src/adapters/store-idb';
import { createMemoryStore } from '../../src/adapters/store-memory';
import type { Result, ScheduleStore, StoreError } from '../../src/adapters/ports';
import type { ScheduleDoc } from '../../src/domain/types';

function doc(id = 'day-1', revision = 1, title = 'Lecture'): ScheduleDoc {
  return {
    schemaVersion: 1,
    id,
    revision,
    horizon: { date: '2026-11-12', zone: 'America/Toronto', startInstant: '2026-11-12T12:00:00Z', endInstant: '2026-11-13T04:00:00Z', lengthMin: 960 },
    mode: 'target',
    breakFloorMin: 0,
    anchors: [{ id: 'a1', title, startMin: 10, endMin: 70, source: 'manual' }],
    tasks: [{ id: 't1', title: 'Task', targetMin: 60, minMin: 30, maxMin: 90, priority: 1, weight: 1, splittable: false, placement: { kind: 'auto' } }],
    allocations: [{ id: 'l1', taskId: 't1', startMin: 100, endMin: 160, state: 'planned' }],
  };
}
function val<T>(r: Result<T, StoreError>): T {
  if (!r.ok) throw new Error('unexpected error: ' + JSON.stringify(r.error));
  return r.value;
}
let counter = 0;
const freshName = (): string => `jt-test-${++counter}-${Math.random().toString(36).slice(2)}`;

type Factory = { name: string; make: () => Promise<ScheduleStore>; durability: ScheduleStore['durability'] };
const factories: Factory[] = [
  { name: 'memory', durability: 'memory-only', make: async () => createMemoryStore() },
  { name: 'indexeddb', durability: 'indexeddb', make: async () => val(await openIdbStore(freshName())) },
];

describe.each(factories)('store contract: $name', ({ make, durability }) => {
  it('reports its durability', async () => {
    expect((await make()).durability).toBe(durability);
  });
  it('commit / load / list round trip, and load of an unknown id is null', async () => {
    const s = await make();
    expect(val(await s.load('day-1'))).toBeNull();
    expect(val(await s.list())).toEqual([]);
    val(await s.commit(doc('day-1', 1)));
    val(await s.commit(doc('day-2', 4)));
    expect(val(await s.load('day-1'))).toEqual(doc('day-1', 1));
    expect(val(await s.list())).toEqual([
      { id: 'day-1', date: '2026-11-12', revision: 1 },
      { id: 'day-2', date: '2026-11-12', revision: 4 },
    ]);
  });
  it('does not hand out references to its own state', async () => {
    const s = await make();
    const d = doc();
    val(await s.commit(d));
    const loaded = val(await s.load('day-1'));
    expect(loaded).not.toBe(d);
  });
  it('revision log is newest first and respects limit', async () => {
    const s = await make();
    for (let r = 1; r <= 5; r++) val(await s.commit(doc('day-1', r, `v${r}`)));
    const log = val(await s.revisions('day-1', 3));
    expect(log.map((d) => d.revision)).toEqual([5, 4, 3]);
    expect(log[0]?.anchors[0]?.title).toBe('v5');
    expect(val(await s.revisions('day-1', 100)).map((d) => d.revision)).toEqual([5, 4, 3, 2, 1]);
    expect(val(await s.revisions('other', 10))).toEqual([]);
  });
  it('prunes the log to the newest 50 per id and leaves other ids alone', async () => {
    const s = await make();
    val(await s.commit(doc('other', 1)));
    for (let r = 1; r <= 60; r++) val(await s.commit(doc('day-1', r)));
    const log = val(await s.revisions('day-1', 1000));
    expect(log).toHaveLength(50);
    expect(log[0]?.revision).toBe(60);
    expect(log[49]?.revision).toBe(11);
    expect(val(await s.revisions('other', 10))).toHaveLength(1);
    expect(val(await s.load('day-1'))?.revision).toBe(60);
  });
  it('refuses a stale or equal revision and changes nothing', async () => {
    const s = await make();
    val(await s.commit(doc('day-1', 3, 'three')));
    for (const rev of [3, 2, 1]) {
      const r = await s.commit(doc('day-1', rev, 'stale'));
      expect(r).toMatchObject({ ok: false, error: { kind: 'corrupt' } });
    }
    expect(val(await s.load('day-1'))).toEqual(doc('day-1', 3, 'three'));
    expect(val(await s.revisions('day-1', 10)).map((d) => d.revision)).toEqual([3]);
    val(await s.commit(doc('day-1', 9, 'nine')));
    expect(val(await s.load('day-1'))?.anchors[0]?.title).toBe('nine');
  });
  it('first commit of an id needs revision >= 1', async () => {
    const s = await make();
    expect(await s.commit(doc('day-1', 0))).toMatchObject({ ok: false, error: { kind: 'corrupt' } });
    expect(val(await s.load('day-1'))).toBeNull();
    val(await s.commit(doc('day-1', 12)));
  });
  it('sync base get/set, per schedule', async () => {
    const s = await make();
    expect(val(await s.getSyncBase('day-1'))).toBeNull();
    val(await s.setSyncBase('day-1', 4));
    val(await s.setSyncBase('day-2', 9));
    expect(val(await s.getSyncBase('day-1'))).toBe(4);
    val(await s.setSyncBase('day-1', 5));
    expect(val(await s.getSyncBase('day-1'))).toBe(5);
    expect(val(await s.getSyncBase('day-2'))).toBe(9);
  });
});

describe('indexeddb store specifics', () => {
  it('survives a reopen of the same database', async () => {
    const name = freshName();
    const a = val(await openIdbStore(name));
    val(await a.commit(doc('day-1', 2)));
    val(await a.setSyncBase('day-1', 7));
    const b = val(await openIdbStore(name));
    expect(val(await b.load('day-1'))).toEqual(doc('day-1', 2));
    expect(val(await b.getSyncBase('day-1'))).toBe(7);
    expect(val(await b.revisions('day-1', 5))).toHaveLength(1);
  });
  it('different database names are isolated', async () => {
    const a = val(await openIdbStore(freshName()));
    const b = val(await openIdbStore(freshName()));
    val(await a.commit(doc()));
    expect(val(await b.list())).toEqual([]);
  });
  it('a corrupt record yields corrupt, not a throw', async () => {
    const name = freshName();
    const s = val(await openIdbStore(name));
    val(await s.commit(doc('good', 1)));
    const raw = await openDB(name);
    await raw.put('schedules', { schemaVersion: 1, id: 'bad', revision: 1, junk: true }, 'bad');
    raw.close();
    expect(await s.load('bad')).toMatchObject({ ok: false, error: { kind: 'corrupt' } });
    expect(await s.list()).toMatchObject({ ok: false, error: { kind: 'corrupt' } });
    expect(val(await s.load('good'))).toEqual(doc('good', 1));
    // a stored record whose revision is unreadable is never silently overwritten
    const raw2 = await openDB(name);
    await raw2.put('schedules', { id: 'weird', revision: 'x' }, 'weird');
    raw2.close();
    expect(await s.commit(doc('weird', 5))).toMatchObject({ ok: false, error: { kind: 'corrupt' } });
  });
  it('an unreadable record can be replaced only explicitly, and the old record is kept aside', async () => {
    const name = freshName();
    const s = val(await openIdbStore(name));
    const raw = await openDB(name);
    await raw.put('schedules', { ...doc('future', 6), schemaVersion: 3 }, 'future');
    await raw.put('schedules', { id: 'weird', revision: 'x' }, 'weird');
    raw.close();
    expect(val(await s.replaceUnreadable(doc('future', 1)))).toBe(7);
    expect(val(await s.load('future'))).toEqual(doc('future', 7));
    expect(val(await s.revisions('future', 5))[0]).toEqual(doc('future', 7));
    expect(val(await s.replaceUnreadable(doc('weird', 1)))).toBe(1);
    expect(val(await s.load('weird'))).toEqual(doc('weird', 1));
    const check = await openDB(name);
    expect(await check.get('meta', 'unreadable:future:6')).toMatchObject({ schemaVersion: 3, revision: 6 });
    expect(await check.get('meta', 'unreadable:weird:0')).toEqual({ id: 'weird', revision: 'x' });
    check.close();
  });
  it('a record from a newer schema yields newer-schema', async () => {
    const name = freshName();
    const s = val(await openIdbStore(name));
    const raw = await openDB(name);
    await raw.put('schedules', { ...doc('future', 1), schemaVersion: 3 }, 'future');
    raw.close();
    expect(await s.load('future')).toEqual({ ok: false, error: { kind: 'newer-schema', found: 3 } });
  });
  it('a corrupt revision-log entry yields corrupt', async () => {
    const name = freshName();
    const s = val(await openIdbStore(name));
    const raw = await openDB(name);
    await raw.put('revisions', { nonsense: true }, ['x', 1]);
    raw.close();
    expect(await s.revisions('x', 5)).toMatchObject({ ok: false, error: { kind: 'corrupt' } });
  });
  it('a failing transaction rolls back both the document and the log', async () => {
    const s = val(await openIdbStore(freshName()));
    val(await s.commit(doc('day-1', 1)));
    const bad = { ...doc('day-1', 2), anchors: [() => 1] } as unknown as ScheduleDoc; // not cloneable
    const r = await s.commit(bad);
    expect(r).toMatchObject({ ok: false, error: { kind: 'unavailable' } });
    expect(val(await s.load('day-1'))?.revision).toBe(1);
    expect(val(await s.revisions('day-1', 10))).toHaveLength(1);
  });
});

describe('openStore fallback', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  afterEach(() => {
    if (original) Object.defineProperty(globalThis, 'indexedDB', original);
  });

  it('returns the IndexedDB store with no reason when available', async () => {
    const r = await openStore(freshName());
    expect(r.fallbackReason).toBeNull();
    expect(r.store.durability).toBe('indexeddb');
  });
  it('falls back to memory with a reason when indexedDB is missing', async () => {
    delete (globalThis as { indexedDB?: unknown }).indexedDB;
    expect(typeof indexedDB).toBe('undefined');
    const direct = await openIdbStore(freshName());
    expect(direct).toMatchObject({ ok: false, error: { kind: 'unavailable' } });
    const r = await openStore(freshName());
    expect(r.store.durability).toBe('memory-only');
    expect(r.fallbackReason).toMatch(/IndexedDB/);
    val(await r.store.commit(doc()));
    expect(val(await r.store.load('day-1'))).toEqual(doc());
  });
  it('falls back when opening throws (blocked / quota style)', async () => {
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      value: {
        open() {
          throw new DOMException('denied', 'SecurityError');
        },
      },
    });
    const r = await openStore(freshName());
    expect(r.store.durability).toBe('memory-only');
    expect(r.fallbackReason).toMatch(/SecurityError/);
  });
});
