/**
 * In-memory Store for unit tests. Same semantics as PgStore: UserTx only ever touches the caller's rows (standing in
 * for RLS) and only the columns `authenticated` is granted; every transaction rolls back on error.
 */
import type {
  AuthCtx, CalendarEntry, CalendarRow, ChannelRow, ConnectionRow, ConnStatus, EventRow, JellyMetaPatch, JellyMetaRow,
  JellyTaskPatch, JellyTaskRow, OAuthStateRow, ProfileRow, ServerTx, Store, SyncStateRow, SyncStatus, TaskListRow, TaskRow, UserTx,
} from './types';

interface State {
  profiles: Map<string, ProfileRow>;
  prefs: Map<string, Record<string, unknown>>;
  calendars: Map<string, CalendarRow>;
  events: Map<string, EventRow>;
  taskLists: Map<string, TaskListRow>;
  tasks: Map<string, TaskRow>;
  jellyMeta: Map<string, JellyMetaRow>;
  jellyTasks: Map<string, JellyTaskRow>;
  connections: Map<string, ConnectionRow>;
  syncState: Map<string, SyncStateRow>;
  channels: Map<string, ChannelRow>;
  oauthStates: Map<string, OAuthStateRow>;
  passes: Map<string, string>;
}

const k = (...parts: string[]) => parts.join('\u0000');
const empty = (): State => ({
  profiles: new Map(), prefs: new Map(), calendars: new Map(), events: new Map(), taskLists: new Map(), tasks: new Map(),
  jellyMeta: new Map(), jellyTasks: new Map(), connections: new Map(), syncState: new Map(), channels: new Map(),
  oauthStates: new Map(), passes: new Map(),
});
const clone = (s: State): State => {
  const out = empty();
  for (const key of Object.keys(s) as (keyof State)[]) (out[key] as Map<string, unknown>) = new Map(s[key] as Map<string, unknown>);
  return out;
};
const ms = (iso: string) => Date.parse(iso);
const vals = <T>(m: Map<string, T>) => [...m.values()];

export class MemStore implements Store {
  s: State = empty();
  /** Counts transactions, for tests that check work was batched. */
  txCount = 0;
  failPing = false;

  private async tx<T>(fn: () => Promise<T>): Promise<T> {
    this.txCount += 1;
    const snap = clone(this.s);
    try { return await fn(); } catch (e) { this.s = snap; throw e; }
  }

  user<T>(auth: AuthCtx, fn: (tx: UserTx) => Promise<T>): Promise<T> { return this.tx(() => fn(this.userTx(auth.userId))); }
  server<T>(fn: (tx: ServerTx) => Promise<T>): Promise<T> { return this.tx(() => fn(this.serverTx())); }
  async ping() { if (this.failPing) throw new Error('db down'); }
  async close() {}

  private userTx(uid: string): UserTx {
    const s = () => this.s;
    const meta = (taskId: string): JellyMetaRow => s().jellyMeta.get(k(uid, taskId)) ?? { ownerId: uid, taskId, durationMin: null, window: null, date: null, pinMin: null, done: false };
    return {
      profile: async () => s().profiles.get(uid) ?? null,
      upsertProfile: async (p) => { s().profiles.set(uid, { ownerId: uid, ...p }); },
      prefs: async () => s().prefs.get(uid) ?? null,
      putPrefs: async (data) => { s().prefs.set(uid, { ...data }); },
      calendars: async () => vals(s().calendars).filter((c) => c.ownerId === uid),
      updateCalendar: async (googleId, patch) => {
        const c = s().calendars.get(k(uid, googleId));
        if (!c) return null;
        const next = { ...c, ...(patch.selected !== undefined ? { selected: patch.selected } : {}), ...(patch.colorOverride !== undefined ? { colorOverride: patch.colorOverride } : {}) };
        s().calendars.set(k(uid, googleId), next);
        return next;
      },
      events: async (from, to) => {
        const sel = new Set(vals(s().calendars).filter((c) => c.ownerId === uid && c.selected).map((c) => c.googleId));
        return vals(s().events).filter((e) => e.ownerId === uid && sel.has(e.calendarId) && ms(e.rangeEnd) > ms(from) && ms(e.rangeStart) < ms(to));
      },
      event: async (cal, gid) => s().events.get(k(uid, cal, gid)) ?? null,
      taskLists: async () => vals(s().taskLists).filter((l) => l.ownerId === uid),
      updateTaskList: async (id, selected) => {
        const l = s().taskLists.get(k(uid, id));
        if (!l) return null;
        const next = { ...l, selected };
        s().taskLists.set(k(uid, id), next);
        return next;
      },
      tasks: async () => {
        const sel = new Set(vals(s().taskLists).filter((l) => l.ownerId === uid && l.selected).map((l) => l.googleId));
        return vals(s().tasks).filter((t) => t.ownerId === uid && sel.has(t.listId));
      },
      task: async (id) => s().tasks.get(k(uid, id)) ?? null,
      jellyMeta: async () => vals(s().jellyMeta).filter((m) => m.ownerId === uid),
      upsertJellyMeta: async (taskId, patch: JellyMetaPatch) => {
        const next = { ...meta(taskId), ...patch };
        s().jellyMeta.set(k(uid, taskId), next);
        return next;
      },
      jellyTasks: async () => vals(s().jellyTasks).filter((t) => t.ownerId === uid),
      jellyTask: async (id) => s().jellyTasks.get(k(uid, id)) ?? null,
      insertJellyTask: async (row) => {
        if (s().jellyTasks.has(k(uid, row.id))) return null;
        const r = { ...row, ownerId: uid };
        s().jellyTasks.set(k(uid, row.id), r);
        return r;
      },
      updateJellyTask: async (id, patch: JellyTaskPatch) => {
        const t = s().jellyTasks.get(k(uid, id));
        if (!t) return null;
        const next = { ...t, ...patch };
        s().jellyTasks.set(k(uid, id), next);
        return next;
      },
      deleteJellyTask: async (id) => s().jellyTasks.delete(k(uid, id)),
    };
  }

  private serverTx(): ServerTx {
    const s = () => this.s;
    const dropWhere = <T>(m: Map<string, T>, pred: (v: T) => boolean) => { for (const [key, v] of m) if (pred(v)) m.delete(key); };
    const tx: ServerTx = {
      connection: async (o) => s().connections.get(o) ?? null,
      upsertConnection: async (row) => { s().connections.set(row.ownerId, row); },
      setConnectionStatus: async (o, status: ConnStatus) => { const c = s().connections.get(o); if (c) s().connections.set(o, { ...c, status }); },
      deleteConnection: async (o) => { s().connections.delete(o); },
      connectedOwners: async () => vals(s().connections).filter((c) => c.status === 'ok').map((c) => c.ownerId),

      insertOAuthState: async (row) => { s().oauthStates.set(row.stateHash.toString('hex'), row); },
      takeOAuthState: async (h, now) => {
        const key = h.toString('hex');
        const r = s().oauthStates.get(key);
        if (!r) return null;
        s().oauthStates.delete(key);
        return ms(r.expiresAt) > ms(now) ? r : null;
      },
      insertTurnstilePass: async (h, exp) => { s().passes.set(h.toString('hex'), exp); },
      takeTurnstilePass: async (h, now) => {
        const key = h.toString('hex');
        const exp = s().passes.get(key);
        if (!exp) return false;
        s().passes.delete(key);
        return ms(exp) > ms(now);
      },
      purgeExpired: async (now) => {
        dropWhere(s().oauthStates, (r) => ms(r.expiresAt) <= ms(now));
        for (const [key, exp] of s().passes) if (ms(exp) <= ms(now)) s().passes.delete(key);
      },

      calendars: async (o) => vals(s().calendars).filter((c) => c.ownerId === o),
      syncCalendarList: async (o, entries: readonly CalendarEntry[]) => {
        const added: string[] = [];
        const seen = new Set<string>();
        for (const e of entries) {
          seen.add(e.googleId);
          const prev = s().calendars.get(k(o, e.googleId));
          const { defaultSelected, ...rest } = e;
          if (!prev) added.push(e.googleId);
          s().calendars.set(k(o, e.googleId), { ownerId: o, ...rest, selected: prev ? prev.selected : defaultSelected, colorOverride: prev?.colorOverride ?? null, syncStatus: prev?.syncStatus ?? 'idle' });
        }
        const removed = vals(s().calendars).filter((c) => c.ownerId === o && !seen.has(c.googleId)).map((c) => c.googleId);
        for (const id of removed) {
          s().calendars.delete(k(o, id));
          dropWhere(s().events, (e) => e.ownerId === o && e.calendarId === id);
        }
        return { added, removed };
      },
      setCalendarSyncStatus: async (o, cal, status: SyncStatus) => { const c = s().calendars.get(k(o, cal)); if (c) s().calendars.set(k(o, cal), { ...c, syncStatus: status }); },

      event: async (o, cal, gid) => s().events.get(k(o, cal, gid)) ?? null,
      upsertEvents: async (o, rows) => {
        for (const r of rows) {
          if (!s().calendars.has(k(o, r.calendarId))) throw new Error('events: calendar does not exist (foreign key)');
          s().events.set(k(o, r.calendarId, r.googleId), { ...r, ownerId: o });
        }
      },
      deleteEvents: async (o, cal, ids) => { for (const id of ids) s().events.delete(k(o, cal, id)); },
      deleteSeries: async (o, cal, master) => dropWhere(s().events, (e) => e.ownerId === o && e.calendarId === cal && (e.googleId === master || e.recurringEventId === master)),
      replaceSeries: async (o, cal, master, rows) => { await tx.deleteSeries(o, cal, master); await tx.upsertEvents(o, rows); },
      replaceCalendarEvents: async (o, cal, rows) => { await tx.deleteCalendarEvents(o, cal); await tx.upsertEvents(o, rows); },
      deleteEventsOutside: async (o, cal, lo, hi) => dropWhere(s().events, (e) => e.ownerId === o && e.calendarId === cal && (ms(e.rangeEnd) <= ms(lo) || ms(e.rangeStart) >= ms(hi))),
      deleteCalendarEvents: async (o, cal) => dropWhere(s().events, (e) => e.ownerId === o && e.calendarId === cal),

      syncState: async (o, r) => s().syncState.get(k(o, r)) ?? null,
      putSyncState: async (row) => { s().syncState.set(k(row.ownerId, row.resource), row); },
      deleteSyncState: async (o, r) => { s().syncState.delete(k(o, r)); },

      insertChannel: async (row) => { s().channels.set(row.id, row); },
      channel: async (id) => s().channels.get(id) ?? null,
      deleteChannel: async (id) => { s().channels.delete(id); },
      channels: async (o) => vals(s().channels).filter((c) => c.ownerId === o),
      expiringChannels: async (before) => vals(s().channels).filter((c) => ms(c.expiresAt) < ms(before)),

      taskLists: async (o) => vals(s().taskLists).filter((l) => l.ownerId === o),
      syncTaskLists: async (o, lists) => {
        const seen = new Set<string>();
        for (const l of lists) {
          seen.add(l.googleId);
          const prev = s().taskLists.get(k(o, l.googleId));
          s().taskLists.set(k(o, l.googleId), { ownerId: o, googleId: l.googleId, title: l.title, selected: prev ? prev.selected : true });
        }
        for (const l of vals(s().taskLists)) {
          if (l.ownerId !== o || seen.has(l.googleId)) continue;
          s().taskLists.delete(k(o, l.googleId));
          const gone = vals(s().tasks).filter((t) => t.ownerId === o && t.listId === l.googleId).map((t) => t.googleId);
          for (const id of gone) { s().tasks.delete(k(o, id)); s().jellyMeta.delete(k(o, id)); }
        }
      },
      replaceTasks: async (o, listId, tasks) => {
        if (!s().taskLists.has(k(o, listId))) throw new Error('tasks: list does not exist (foreign key)');
        const seen = new Set(tasks.map((t) => t.googleId));
        for (const t of vals(s().tasks)) if (t.ownerId === o && t.listId === listId && !seen.has(t.googleId)) { s().tasks.delete(k(o, t.googleId)); s().jellyMeta.delete(k(o, t.googleId)); }
        for (const t of tasks) s().tasks.set(k(o, t.googleId), { ...t, ownerId: o, listId });
      },
      task: async (o, id) => s().tasks.get(k(o, id)) ?? null,
      deleteListTasks: async (o, listId) => dropWhere(s().tasks, (t) => t.ownerId === o && t.listId === listId),
      setJellyMetaDone: async (o, taskId) => {
        const prev = s().jellyMeta.get(k(o, taskId)) ?? { ownerId: o, taskId, durationMin: null, window: null, date: null, pinMin: null, done: false };
        s().jellyMeta.set(k(o, taskId), { ...prev, done: true });
      },
      jellyTask: async (o, id) => s().jellyTasks.get(k(o, id)) ?? null,
      setJellyTaskDone: async (o, id) => { const t = s().jellyTasks.get(k(o, id)); if (t) s().jellyTasks.set(k(o, id), { ...t, done: true }); },

      deleteGoogleData: async (o) => {
        const mine = (v: { ownerId: string }) => v.ownerId === o;
        dropWhere(s().calendars, mine); dropWhere(s().events, mine); dropWhere(s().taskLists, mine); dropWhere(s().tasks, mine);
        dropWhere(s().jellyMeta, mine); dropWhere(s().syncState, mine); dropWhere(s().channels, mine);
        s().connections.delete(o);
      },
      deleteAllUserData: async (o) => {
        await tx.deleteGoogleData(o);
        s().profiles.delete(o); s().prefs.delete(o);
        dropWhere(s().jellyTasks, (v) => v.ownerId === o);
        dropWhere(s().oauthStates, (v) => v.ownerId === o);
      },
    };
    return tx;
  }
}
