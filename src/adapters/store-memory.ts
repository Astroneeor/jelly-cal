import type { ScheduleDoc } from '../domain/types';
import type { Result, ScheduleStore, StoreError } from './ports';

export const REVISION_LOG_LIMIT = 50;

/** In-memory store: same contract as the IndexedDB store, nothing survives a reload. */
export function createMemoryStore(): ScheduleStore {
  const docs = new Map<string, ScheduleDoc>();
  const logs = new Map<string, ScheduleDoc[]>(); // oldest first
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
    async commit(doc) {
      const prev = docs.get(doc.id);
      if (!Number.isInteger(doc.revision) || doc.revision < 1 || (prev && doc.revision <= prev.revision)) {
        return { ok: false, error: { kind: 'corrupt', detail: `Revision ${doc.revision} is not newer than the stored one.` } };
      }
      const copy = clone(doc);
      docs.set(doc.id, copy);
      const log = logs.get(doc.id) ?? [];
      log.push(clone(doc));
      while (log.length > REVISION_LOG_LIMIT) log.shift();
      logs.set(doc.id, log);
      return ok(undefined);
    },
    async revisions(id, limit) {
      const log = logs.get(id) ?? [];
      return ok(log.slice().reverse().slice(0, Math.max(0, limit)).map(clone));
    },
    async replaceUnreadable(doc) {
      // Nothing in memory is ever unreadable; this is a plain write as the next revision.
      const revision = (docs.get(doc.id)?.revision ?? 0) + 1;
      const copy = clone({ ...doc, revision });
      docs.set(doc.id, copy);
      const log = logs.get(doc.id) ?? [];
      log.push(clone(copy));
      while (log.length > REVISION_LOG_LIMIT) log.shift();
      logs.set(doc.id, log);
      return ok(revision);
    },
    async getSyncBase(id) {
      return ok(bases.get(id) ?? null);
    },
    async setSyncBase(id, rev) {
      bases.set(id, rev);
      return ok(undefined);
    },
  };
}
