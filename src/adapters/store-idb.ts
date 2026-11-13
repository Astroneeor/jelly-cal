import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { ScheduleDoc } from '../domain/types';
import { validateDoc } from './json-io';
import type { Result, ScheduleStore, StoreError } from './ports';
import { createMemoryStore, REVISION_LOG_LIMIT } from './store-memory';

interface JellyDB extends DBSchema {
  schedules: { key: string; value: ScheduleDoc };
  revisions: { key: [string, number]; value: ScheduleDoc };
  meta: { key: string; value: unknown };
}
type Db = IDBPDatabase<JellyDB>;

const unavailable = (e: unknown): { ok: false; error: StoreError } => ({
  ok: false,
  error: { kind: 'unavailable', detail: (e instanceof Error ? `${e.name}: ${e.message}` : String(e)).slice(0, 200) },
});

/** Validates what came out of storage; never trusts it. */
function checked(raw: unknown): Result<ScheduleDoc, StoreError> {
  const r = validateDoc(raw);
  if (r.ok) return r;
  const e = r.error;
  if (e.kind === 'newer-schema') return { ok: false, error: { kind: 'newer-schema', found: e.found } };
  const detail = e.kind === 'invalid' ? e.problems.slice(0, 3).join(' ') : e.kind === 'not-a-schedule' ? e.detail : 'Stored record is unreadable.';
  return { ok: false, error: { kind: 'corrupt', detail } };
}

export async function openIdbStore(dbName = 'jelly-timeline'): Promise<Result<ScheduleStore, StoreError>> {
  let db: Db;
  try {
    if (typeof indexedDB === 'undefined') throw new Error('IndexedDB is not available in this browser.');
    db = await openDB<JellyDB>(dbName, 1, {
      upgrade(d) {
        d.createObjectStore('schedules');
        d.createObjectStore('revisions');
        d.createObjectStore('meta');
      },
      blocked() {
        /* another tab holds an older version; open() will wait or fail */
      },
    });
  } catch (e) {
    return unavailable(e);
  }

  const guard = async <T>(fn: () => Promise<Result<T, StoreError>>): Promise<Result<T, StoreError>> => {
    try {
      return await fn();
    } catch (e) {
      return unavailable(e);
    }
  };

  const store: ScheduleStore = {
    durability: 'indexeddb',
    list: () =>
      guard(async () => {
        const keys = await db.getAllKeys('schedules');
        const out: { id: string; date: string; revision: number }[] = [];
        for (const k of keys) {
          const r = checked(await db.get('schedules', k));
          if (!r.ok) return r;
          out.push({ id: r.value.id, date: r.value.horizon.date, revision: r.value.revision });
        }
        return { ok: true, value: out.sort((a, b) => a.id.localeCompare(b.id)) };
      }),
    load: (id) =>
      guard<ScheduleDoc | null>(async () => {
        const raw = await db.get('schedules', id);
        if (raw === undefined) return { ok: true, value: null };
        return checked(raw);
      }),
    commit: (doc) =>
      guard(async () => {
        const tx = db.transaction(['schedules', 'revisions'], 'readwrite');
        try {
          const prev = await tx.objectStore('schedules').get(doc.id);
          if (prev !== undefined) {
            const pr = (prev as { revision?: unknown }).revision;
            if (typeof pr !== 'number' || !(doc.revision > pr)) {
              tx.abort();
              await tx.done.catch(() => undefined);
              return { ok: false, error: { kind: 'corrupt', detail: `Revision ${doc.revision} is not newer than the stored one.` } };
            }
          } else if (!Number.isInteger(doc.revision) || doc.revision < 1) {
            tx.abort();
            await tx.done.catch(() => undefined);
            return { ok: false, error: { kind: 'corrupt', detail: `Revision ${doc.revision} is invalid.` } };
          }
          const copy = structuredClone(doc);
          await tx.objectStore('schedules').put(copy, doc.id);
          const revs = tx.objectStore('revisions');
          await revs.put(copy, [doc.id, doc.revision]);
          // prune: keep the newest REVISION_LOG_LIMIT for this id
          const range = IDBKeyRange.bound([doc.id, 0], [doc.id, Number.MAX_SAFE_INTEGER]);
          const keys = await revs.getAllKeys(range);
          for (const k of keys.slice(0, Math.max(0, keys.length - REVISION_LOG_LIMIT))) await revs.delete(k);
          await tx.done;
          return { ok: true, value: undefined };
        } catch (e) {
          try {
            tx.abort();
          } catch {
            /* already finished */
          }
          await tx.done.catch(() => undefined);
          throw e;
        }
      }),
    revisions: (id, limit) =>
      guard(async () => {
        const range = IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);
        const out: ScheduleDoc[] = [];
        let cursor = await db.transaction('revisions').store.openCursor(range, 'prev');
        while (cursor && out.length < Math.max(0, limit)) {
          const r = checked(cursor.value);
          if (!r.ok) return r;
          out.push(r.value);
          cursor = await cursor.continue();
        }
        return { ok: true, value: out };
      }),
    replaceUnreadable: (doc) =>
      guard<number>(async () => {
        const tx = db.transaction(['schedules', 'revisions', 'meta'], 'readwrite');
        const prev = (await tx.objectStore('schedules').get(doc.id)) as { revision?: unknown } | undefined;
        const pr = prev !== undefined && typeof prev.revision === 'number' && Number.isInteger(prev.revision) && prev.revision > 0 ? prev.revision : 0;
        const revision = pr + 1;
        if (prev !== undefined) await tx.objectStore('meta').put(prev, `unreadable:${doc.id}:${pr}`);
        const copy = structuredClone({ ...doc, revision });
        await tx.objectStore('schedules').put(copy, doc.id);
        await tx.objectStore('revisions').put(copy, [doc.id, revision]);
        await tx.done;
        return { ok: true, value: revision };
      }),
    getSyncBase: (id) =>
      guard(async () => {
        const v = await db.get('meta', `syncBase:${id}`);
        return { ok: true, value: typeof v === 'number' ? v : null };
      }),
    setSyncBase: (id, rev) =>
      guard(async () => {
        await db.put('meta', rev, `syncBase:${id}`);
        return { ok: true, value: undefined };
      }),
  };
  return { ok: true, value: store };
}

export async function openStore(dbName?: string): Promise<{ store: ScheduleStore; fallbackReason: string | null }> {
  const r = await openIdbStore(dbName);
  if (r.ok) return { store: r.value, fallbackReason: null };
  const reason = r.error.kind === 'unavailable' ? r.error.detail : 'Stored data could not be opened.';
  return { store: createMemoryStore(), fallbackReason: reason };
}
