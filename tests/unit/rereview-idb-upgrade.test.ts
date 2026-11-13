// Independent re-review of 573dc08: data left behind in IndexedDB by another build.
import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { describe, expect, it } from 'vitest';
import { openIdbStore } from '../../src/adapters/store-idb';
import type { ScheduleDoc } from '../../src/domain/types';

const doc = (revision: number, title = 'Lecture'): ScheduleDoc => ({
  schemaVersion: 1, id: 'day-1', revision,
  horizon: { date: '2026-11-12', zone: 'America/Toronto', startInstant: '2026-11-12T12:00:00Z', endInstant: '2026-11-13T04:00:00Z', lengthMin: 960 },
  mode: 'target', breakFloorMin: 0,
  anchors: [{ id: 'a1', title, startMin: 10, endMin: 70, source: 'manual' }], tasks: [], allocations: [],
});
const ok = <T>(r: { ok: true; value: T } | { ok: false; error: unknown }): T => { if (!r.ok) throw new Error(JSON.stringify(r.error)); return r.value; };

describe('replacing a day written by a newer build', () => {
  it('after the replace and an edit, the revision log (undo across reload) is readable again', async () => {
    const name = `rr-up-${Math.random().toString(36).slice(2)}`;
    const store = ok(await openIdbStore(name));
    // A newer build wrote revisions 1..3 of this day with schemaVersion 2.
    const raw = await openDB(name, 1);
    for (let r = 1; r <= 3; r++) {
      const newer = { ...doc(r), schemaVersion: 2 };
      await raw.put('revisions', newer, ['day-1', r]);
      if (r === 3) await raw.put('schedules', newer, 'day-1');
    }
    raw.close();
    expect((await store.load('day-1')).ok).toBe(false); // unreadable: the UI offers "import to replace"
    const rev = ok(await store.replaceUnreadable(doc(1, 'imported')));
    expect(rev).toBe(4);
    ok(await store.commit(doc(5, 'edited'), { expected: 4, kind: 'edit' }));
    const h = await store.history('day-1', 50);
    // useDay treats a failed history() as "no undo history at all".
    expect(h.ok).toBe(true);
  });
});
