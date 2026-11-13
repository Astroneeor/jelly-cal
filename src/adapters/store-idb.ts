import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { ScheduleDoc } from '../domain/types';
import { sameDocContent } from './doc-equal';
import { validateDoc } from './json-io';
import type { Result, RevisionKind, ScheduleStore, StoreError, StoredRevision } from './ports';
import { createMemoryStore, REVISION_LOG_LIMIT } from './store-memory';

interface JellyDB extends DBSchema {
  schedules: { key: string; value: ScheduleDoc };
  revisions: { key: [string, number]; value: ScheduleDoc };
  meta: { key: string; value: unknown };
}
type Db = IDBPDatabase<JellyDB>;

/** Meta keys are built with JSON so no id or account can collide with another's key. */
const kindKey = (id: string, revision: number) => `revkind:${JSON.stringify([id, revision])}`;
const syncBaseKey = (account: string, id: string) => `syncBase:${JSON.stringify([account, id])}`;
/** A revision-log entry moved aside by `replaceUnreadable`: kept, never deleted, but no longer part of the day's log. */
const asideLogKey = (id: string, revision: number, replacedAt: number) => `unreadable-log:${JSON.stringify([id, replacedAt, revision])}`;
const KINDS: readonly RevisionKind[] = ['edit', 'replace', 'undo', 'redo', 'tick', 'open'];
const asKind = (v: unknown): RevisionKind | null => (KINDS.includes(v as RevisionKind) ? (v as RevisionKind) : null);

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
    commit: (doc, options) =>
      guard(async () => {
        const tx = db.transaction(['schedules', 'revisions', 'meta'], 'readwrite');
        const refuse = async (error: StoreError): Promise<Result<void, StoreError>> => {
          tx.abort();
          await tx.done.catch(() => undefined);
          return { ok: false, error };
        };
        try {
          if (!Number.isInteger(doc.revision) || doc.revision < 1) return await refuse({ kind: 'corrupt', detail: `Revision ${doc.revision} is invalid.` });
          // Read and write in one readwrite transaction: IndexedDB serialises it against every other
          // tab's, so the compare-and-swap below cannot interleave with another tab's save.
          const prev = await tx.objectStore('schedules').get(doc.id);
          let stored = 0;
          if (prev !== undefined) {
            const pr = (prev as { revision?: unknown }).revision;
            if (typeof pr !== 'number' || !Number.isInteger(pr)) return await refuse({ kind: 'corrupt', detail: 'The stored record has no readable revision.' });
            stored = pr;
          }
          // Another tab already wrote exactly this revision with the same content (the same clock tick
          // in two tabs): nothing would change, so it is saved, not refused.
          if (stored === doc.revision && options.expected < stored && sameDocContent(prev, doc)) {
            await tx.done;
            return { ok: true, value: undefined };
          }
          if (stored !== options.expected) return await refuse({ kind: 'stale', stored });
          if (!(doc.revision > stored)) return await refuse({ kind: 'corrupt', detail: `Revision ${doc.revision} is not newer than the stored one.` });
          const copy = structuredClone(doc);
          await tx.objectStore('schedules').put(copy, doc.id);
          const revs = tx.objectStore('revisions');
          const meta = tx.objectStore('meta');
          await revs.put(copy, [doc.id, doc.revision]);
          if (options.kind) await meta.put(options.kind, kindKey(doc.id, doc.revision));
          else await meta.delete(kindKey(doc.id, doc.revision));
          // prune: keep the newest REVISION_LOG_LIMIT for this id
          const range = IDBKeyRange.bound([doc.id, 0], [doc.id, Number.MAX_SAFE_INTEGER]);
          const keys = await revs.getAllKeys(range);
          for (const k of keys.slice(0, Math.max(0, keys.length - REVISION_LOG_LIMIT))) {
            await revs.delete(k);
            await meta.delete(kindKey(k[0], k[1]));
          }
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
    history: (id, limit) =>
      guard(async () => {
        const range = IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);
        const tx = db.transaction(['revisions', 'meta']);
        const out: StoredRevision[] = [];
        let cursor = await tx.objectStore('revisions').openCursor(range, 'prev');
        while (cursor && out.length < Math.max(0, limit)) {
          const r = checked(cursor.value);
          // Undo history is the readable, unbroken run of revisions back from the newest. An entry this
          // build cannot read (from a newer build, or damaged) ends it: older steps are not undoable,
          // but the newer ones still are, instead of all undo history being lost.
          if (!r.ok) break;
          out.push({ doc: r.value, kind: null });
          cursor = await cursor.continue();
        }
        const withKinds: StoredRevision[] = [];
        for (const e of out) withKinds.push({ doc: e.doc, kind: asKind(await tx.objectStore('meta').get(kindKey(id, e.doc.revision))) });
        return { ok: true, value: withKinds };
      }),
    replaceUnreadable: (doc) =>
      guard<number>(async () => {
        const tx = db.transaction(['schedules', 'revisions', 'meta'], 'readwrite');
        const prev = (await tx.objectStore('schedules').get(doc.id)) as { revision?: unknown } | undefined;
        const pr = prev !== undefined && typeof prev.revision === 'number' && Number.isInteger(prev.revision) && prev.revision > 0 ? prev.revision : 0;
        // Compare-and-swap: only a record that is still unreadable is replaced. If another tab has
        // replaced it (and maybe edited it) since this tab found it unreadable, it is refused.
        if (prev !== undefined && checked(prev).ok) {
          tx.abort();
          await tx.done.catch(() => undefined);
          return { ok: false, error: { kind: 'stale', stored: pr } };
        }
        const revision = pr + 1;
        const meta = tx.objectStore('meta');
        const revs = tx.objectStore('revisions');
        if (prev !== undefined) await meta.put(prev, `unreadable:${doc.id}:${pr}`);
        // The old revision log goes aside with it: it ends at a record this build cannot read, and
        // the replacement starts a new history (kind `open`), so none of it is undoable. Kept, not deleted.
        const range = IDBKeyRange.bound([doc.id, 0], [doc.id, Number.MAX_SAFE_INTEGER]);
        for (const k of await revs.getAllKeys(range)) {
          await meta.put({ doc: await revs.get(k), kind: await meta.get(kindKey(k[0], k[1])) }, asideLogKey(k[0], k[1], revision));
          await revs.delete(k);
          await meta.delete(kindKey(k[0], k[1]));
        }
        const copy = structuredClone({ ...doc, revision });
        await tx.objectStore('schedules').put(copy, doc.id);
        await revs.put(copy, [doc.id, revision]);
        await meta.put('open', kindKey(doc.id, revision));
        await tx.done;
        return { ok: true, value: revision };
      }),
    // Bases written before they were keyed by account (`syncBase:<id>`) are ignored: whose they were
    // is unknown, so the next push goes with base 0 and the server answers conflict if a copy exists.
    getSyncBase: (account, id) =>
      guard(async () => {
        const v = (await db.get('meta', syncBaseKey(account, id))) as unknown;
        const server = typeof v === 'number' ? v : typeof v === 'object' && v !== null && typeof (v as { server?: unknown }).server === 'number' ? (v as { server: number }).server : null;
        return { ok: true, value: server };
      }),
    getSyncedLocal: (account, id) =>
      guard(async () => {
        const v = (await db.get('meta', syncBaseKey(account, id))) as { server?: unknown; local?: unknown } | number | undefined;
        if (typeof v !== 'object' || v === null || typeof v.server !== 'number' || typeof v.local !== 'number') return { ok: true, value: null };
        return { ok: true, value: { server: v.server, local: v.local } };
      }),
    setSyncBase: (account, id, rev, local) =>
      guard(async () => {
        await db.put('meta', local === undefined ? rev : { server: rev, local }, syncBaseKey(account, id));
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
