/** Persistence for local calendars, events, jelly tasks and preferences. IndexedDB, with localStorage then memory as fallbacks. */
import { openDB, type IDBPDatabase } from 'idb';
import { normalizeJelly } from './jelly';
import { LOCAL_CALENDARS, type CalEvent, type CalendarInfo, type JellyTask, type Prefs } from './model';

export interface Persisted {
  readonly events: readonly CalEvent[];
  readonly calendars: readonly CalendarInfo[];
  readonly jelly: readonly JellyTask[];
  readonly prefs: Prefs | null;
}

export interface CalStorage {
  readonly kind: 'indexeddb' | 'localstorage' | 'memory';
  load(): Promise<Persisted>;
  save<K extends keyof Persisted>(key: K, value: Persisted[K]): Promise<void>;
}

export const emptyPersisted = (): Persisted => ({ events: [], calendars: LOCAL_CALENDARS, jelly: [], prefs: null });

const KEYS = ['events', 'calendars', 'jelly', 'prefs'] as const;

export async function openIdbStorage(dbName = 'jelly-calendar'): Promise<CalStorage> {
  const db: IDBPDatabase = await openDB(dbName, 1, { upgrade(d) { d.createObjectStore('kv'); } });
  return {
    kind: 'indexeddb',
    async load() {
      const out: Record<string, unknown> = {};
      for (const k of KEYS) out[k] = await db.get('kv', k);
      const base = emptyPersisted();
      return {
        events: (out.events as CalEvent[] | undefined) ?? base.events,
        calendars: (out.calendars as CalendarInfo[] | undefined) ?? base.calendars,
        jelly: out.jelly === undefined ? base.jelly : normalizeJelly(out.jelly),
        prefs: (out.prefs as Prefs | undefined) ?? null,
      };
    },
    async save(key, value) { await db.put('kv', value, key); },
  };
}

export function openMemoryStorage(initial: Persisted = emptyPersisted()): CalStorage {
  let state = initial;
  return { kind: 'memory', load: () => Promise.resolve(state), save: (k, v) => { state = { ...state, [k]: v }; return Promise.resolve(); } };
}

function openLocalStorage(): CalStorage | null {
  try {
    const probe = '__jelly_probe__';
    localStorage.setItem(probe, '1');
    localStorage.removeItem(probe);
  } catch { return null; }
  const key = (k: string) => `jelly.cal.${k}`;
  return {
    kind: 'localstorage',
    load() {
      const base = emptyPersisted();
      const get = <T,>(k: string, d: T): T => { try { const v = localStorage.getItem(key(k)); return v ? (JSON.parse(v) as T) : d; } catch { return d; } };
      return Promise.resolve({ events: get('events', base.events), calendars: get('calendars', base.calendars), jelly: normalizeJelly(get<unknown>('jelly', base.jelly)), prefs: get<Prefs | null>('prefs', null) });
    },
    save(k, v) { try { localStorage.setItem(key(k), JSON.stringify(v)); } catch { /* quota: nothing more to do */ } return Promise.resolve(); },
  };
}

export async function openStorage(): Promise<CalStorage> {
  try {
    if (typeof indexedDB !== 'undefined') return await openIdbStorage();
  } catch { /* blocked (private mode, policy): fall through */ }
  return openLocalStorage() ?? openMemoryStorage();
}
