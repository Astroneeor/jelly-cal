/** Offline cache: the last loaded range per user in IndexedDB, shown read-only when the network is gone. */
import { openDB, type IDBPDatabase } from 'idb';
import type { JellyTask } from '../cal/model';
import type { ApiEvent, CalendarDto, MeDto, PrefsDto, TasksDto } from './types';

export interface CacheSnapshot {
  readonly savedAt: number;
  /** ISO instants of the event range that was loaded. */
  readonly from: string;
  readonly to: string;
  readonly calendars: readonly CalendarDto[];
  readonly events: readonly ApiEvent[];
  readonly tasks: TasksDto;
  readonly jelly: readonly JellyTask[];
  readonly prefs: PrefsDto | null;
  readonly me: MeDto | null;
}

export interface OfflineCache {
  readonly kind: 'idb' | 'memory';
  save(userId: string, snapshot: CacheSnapshot): Promise<void>;
  load(userId: string): Promise<CacheSnapshot | null>;
  clear(userId: string): Promise<void>;
}

const DB = 'jellytime-cache';
const STORE = 'snapshots';

export function memoryCache(): OfflineCache {
  const m = new Map<string, CacheSnapshot>();
  return {
    kind: 'memory',
    async save(u, s) { m.set(u, structuredClone(s)); },
    async load(u) { const s = m.get(u); return s ? structuredClone(s) : null; },
    async clear(u) { m.delete(u); },
  };
}

/** Opens the IndexedDB cache, or an in-memory one when IndexedDB is missing or refuses (private mode, tests). */
export async function openCache(name: string = DB): Promise<OfflineCache> {
  if (typeof indexedDB === 'undefined') return memoryCache();
  let db: IDBPDatabase;
  try {
    db = await openDB(name, 1, { upgrade(d) { if (!d.objectStoreNames.contains(STORE)) d.createObjectStore(STORE); } });
  } catch {
    return memoryCache();
  }
  return {
    kind: 'idb',
    async save(u, s) { try { await db.put(STORE, structuredClone(s), u); } catch { /* quota or closed: offline view is best effort */ } },
    async load(u) { try { return ((await db.get(STORE, u)) as CacheSnapshot | undefined) ?? null; } catch { return null; } },
    async clear(u) { try { await db.delete(STORE, u); } catch { /* ignore */ } },
  };
}
