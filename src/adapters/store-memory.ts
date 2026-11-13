import type { ScheduleDoc } from '../domain/types';
import type { CommitOptions, Result, ScheduleStore, StoreError, StoredRevision } from './ports';

export const REVISION_LOG_LIMIT = 50;

/** In-memory store: same contract as the IndexedDB store, nothing survives a reload. */
export function createMemoryStore(): ScheduleStore {
  const docs = new Map<string, ScheduleDoc>();
  const logs = new Map<string, StoredRevision[]>(); // oldest first
  const bases = new Map<string, number>();
  const ok = <T>(value: T): Result<T, StoreError> => ({ ok: true, value });
  const clone = (d: ScheduleDoc): ScheduleDoc => structuredClone(d);

  return {
    durability: 'memory-only',
    async list() {
      return ok([...docs.values()].map((d) => ({ id: d.id, date: d.horizon.date, revision: d.revision })).sort((a, b) => a.id.localeCompare(b.id)));
    },
    async load(id) {
      const d = docs.get(id);
      return ok(d ? clone(d) : null);
    },
    async commit(doc, options: CommitOptions) {
      const stored = docs.get(doc.id)?.revision ?? 0;
      if (!Number.isInteger(doc.revision) || doc.revision < 1) {
        return { ok: false, error: { kind: 'corrupt', detail: `Revision ${doc.revision} is invalid.` } };
      }
      if (stored !== options.expected) return { ok: false, error: { kind: 'stale', stored } };
      if (doc.revision <= stored) {
        return { ok: false, error: { kind: 'corrupt', detail: `Revision ${doc.revision} is not newer than the stored one.` } };
      }
      const copy = clone(doc);
      docs.set(doc.id, copy);
      const log = logs.get(doc.id) ?? [];
      log.push({ doc: clone(doc), kind: options.kind ?? null });
      while (log.length > REVISION_LOG_LIMIT) log.shift();
      logs.set(doc.id, log);
      return ok(undefined);
    },
    async revisions(id, limit) {
      const log = logs.get(id) ?? [];
      return ok(log.slice().reverse().slice(0, Math.max(0, limit)).map((e) => clone(e.doc)));
    },
    async history(id, limit) {
      const log = logs.get(id) ?? [];
      return ok(log.slice().reverse().slice(0, Math.max(0, limit)).map((e) => ({ doc: clone(e.doc), kind: e.kind })));
    },
    async replaceUnreadable(doc) {
      // Nothing in memory is ever unreadable; this is a plain write as the next revision.
      const revision = (docs.get(doc.id)?.revision ?? 0) + 1;
      const copy = clone({ ...doc, revision });
      docs.set(doc.id, copy);
      const log = logs.get(doc.id) ?? [];
      log.push({ doc: clone(copy), kind: 'open' });
      while (log.length > REVISION_LOG_LIMIT) log.shift();
      logs.set(doc.id, log);
      return ok(revision);
    },
    async getSyncBase(account, id) {
      return ok(bases.get(JSON.stringify([account, id])) ?? null);
    },
    async setSyncBase(account, id, rev) {
      bases.set(JSON.stringify([account, id]), rev);
      return ok(undefined);
    },
  };
}
