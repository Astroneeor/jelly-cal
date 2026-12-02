/**
 * Postgres Store. Connects as the server role (jellytime_server). UserTx: `set local role authenticated` plus the
 * verified JWT claims in request.jwt.claims / request.jwt.claim.sub, so RLS and the table grants decide what the
 * statements may see and change. ServerTx: the server role itself, every statement filtered by owner id.
 */
import pg from 'pg';
import type {
  AuthCtx, CalendarEntry, CalendarRow, ChannelRow, ConnectionRow, EventRow, JellyMetaPatch, JellyMetaRow, JellyTaskPatch,
  JellyTaskRow, OAuthStateRow, ServerTx, Store, SyncStateRow, TaskListRow, TaskRow, UserTx,
} from './types';
import type { JellyWindow } from '../../../src/cal/model';

type Q = (text: string, values?: unknown[]) => Promise<pg.QueryResult>;
type R = Record<string, unknown>;

const iso = (v: string) => new Date(v).toISOString();
const TYPES = {
  getTypeParser: ((oid: number, format?: string) => {
    if (oid === 1082) return (v: string) => v; // date stays YYYY-MM-DD, never shifted by the process zone
    if (oid === 1184 || oid === 1114) return iso;
    return pg.types.getTypeParser(oid, format as 'text');
  }) as typeof pg.types.getTypeParser,
};

const s = (v: unknown) => (v === null || v === undefined ? null : String(v));
const calRow = (r: R): CalendarRow => ({
  ownerId: String(r.owner_id), googleId: String(r.google_id), summary: String(r.summary), color: String(r.color), colorOverride: s(r.color_override),
  accessRole: String(r.access_role), primary: !!r.is_primary, hiddenInGoogle: !!r.hidden_in_google, timeZone: s(r.time_zone), selected: !!r.selected,
  syncStatus: r.sync_status as CalendarRow['syncStatus'],
});
const eventRow = (r: R): EventRow => ({
  ownerId: String(r.owner_id), calendarId: String(r.calendar_id), googleId: String(r.google_id), recurringEventId: s(r.recurring_event_id), title: String(r.title),
  allDay: !!r.all_day, startAt: s(r.start_at), endAt: s(r.end_at), startDate: s(r.start_date), endDate: s(r.end_date), tz: String(r.tz), location: s(r.location),
  description: s(r.description), etag: s(r.etag), htmlLink: s(r.html_link), updated: s(r.google_updated), status: String(r.status), rangeStart: String(r.range_start), rangeEnd: String(r.range_end),
});
const listRow = (r: R): TaskListRow => ({ ownerId: String(r.owner_id), googleId: String(r.google_id), title: String(r.title), selected: !!r.selected });
const taskRow = (r: R): TaskRow => ({
  ownerId: String(r.owner_id), googleId: String(r.google_id), listId: String(r.list_id), title: String(r.title), notes: s(r.notes), due: s(r.due),
  completed: !!r.completed, position: s(r.position), parent: s(r.parent), updated: s(r.google_updated),
});
const metaRow = (r: R): JellyMetaRow => ({
  ownerId: String(r.owner_id), taskId: String(r.task_id), durationMin: r.duration_min === null ? null : Number(r.duration_min), window: (r.time_window as JellyWindow | null) ?? null,
  date: s(r.date_override), pinMin: r.pin_min === null ? null : Number(r.pin_min), done: !!r.done,
});
const jellyRow = (r: R): JellyTaskRow => ({
  ownerId: String(r.owner_id), id: String(r.id), title: String(r.title), date: s(r.date), durationMin: Number(r.duration_min), done: !!r.done,
  window: (r.time_window as JellyWindow | null) ?? null, pinMin: r.pin_min === null ? null : Number(r.pin_min),
});
const connRow = (r: R): ConnectionRow => ({
  ownerId: String(r.owner_id), googleSub: s(r.google_sub), googleEmail: s(r.google_email), refreshTokenEnc: r.refresh_token_enc as Buffer, refreshTokenIv: r.refresh_token_iv as Buffer,
  keyId: String(r.key_id), scopes: (r.scopes as string[]) ?? [], status: r.status as ConnectionRow['status'],
});
const syncRow = (r: R): SyncStateRow => ({
  ownerId: String(r.owner_id), resource: String(r.resource), syncToken: s(r.sync_token), windowStart: s(r.window_start), windowEnd: s(r.window_end), lastSyncAt: s(r.last_sync_at), lastError: s(r.last_error),
});
const chanRow = (r: R): ChannelRow => ({
  id: String(r.id), ownerId: String(r.owner_id), kind: r.kind as ChannelRow['kind'], calendarId: s(r.calendar_id), resourceId: String(r.resource_id), tokenHash: r.token_hash as Buffer, expiresAt: String(r.expires_at),
});
const stateRow = (r: R): OAuthStateRow => ({
  stateHash: r.state_hash as Buffer, ownerId: String(r.owner_id), browserHash: r.browser_hash as Buffer, codeVerifier: String(r.code_verifier), returnTo: String(r.return_to), expiresAt: String(r.expires_at),
});

const EVENT_COLS = ['owner_id', 'calendar_id', 'google_id', 'recurring_event_id', 'title', 'all_day', 'start_at', 'end_at', 'start_date', 'end_date', 'tz', 'location', 'description', 'etag', 'html_link', 'google_updated', 'status', 'range_start', 'range_end'];
const eventVals = (o: string, e: EventRow) => [o, e.calendarId, e.googleId, e.recurringEventId, e.title, e.allDay, e.startAt, e.endAt, e.startDate, e.endDate, e.tz, e.location, e.description, e.etag, e.htmlLink, e.updated, e.status, e.rangeStart, e.rangeEnd];

export class PgStore implements Store {
  readonly pool: pg.Pool;
  constructor(connectionString: string, opts: { max?: number } = {}) {
    this.pool = new pg.Pool({ connectionString, max: opts.max ?? 10, types: TYPES, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 5_000, application_name: 'jellytime-server' });
    this.pool.on('error', () => { /* idle client errors are reported by the next query */ });
  }

  private async tx<T>(setup: (q: Q) => Promise<void>, fn: (q: Q) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    const q: Q = (text, values) => client.query(text, values);
    try {
      await q('begin');
      await setup(q);
      const out = await fn(q);
      await q('commit');
      return out;
    } catch (e) {
      await q('rollback').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  user<T>(auth: AuthCtx, fn: (tx: UserTx) => Promise<T>): Promise<T> {
    return this.tx(async (q) => {
      await q('set local role authenticated');
      await q("select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true)", [JSON.stringify({ ...auth.claims, sub: auth.userId, role: 'authenticated' }), auth.userId]);
    }, (q) => fn(userTx(q)));
  }

  server<T>(fn: (tx: ServerTx) => Promise<T>): Promise<T> {
    return this.tx(async () => {}, (q) => fn(serverTx(q)));
  }

  async ping() { await this.pool.query('select 1'); }
  async close() { await this.pool.end(); }
}

function userTx(q: Q): UserTx {
  const one = async <T>(text: string, values: unknown[], map: (r: R) => T): Promise<T | null> => { const r = await q(text, values); return r.rows[0] ? map(r.rows[0] as R) : null; };
  const many = async <T>(text: string, values: unknown[], map: (r: R) => T): Promise<T[]> => (await q(text, values)).rows.map((r) => map(r as R));
  return {
    profile: () => one('select owner_id, display_name, avatar_url from jellytime.profiles', [], (r) => ({ ownerId: String(r.owner_id), displayName: s(r.display_name), avatarUrl: s(r.avatar_url) })),
    upsertProfile: async (p) => {
      await q(`insert into jellytime.profiles (owner_id, display_name, avatar_url) values (auth.uid(), $1, $2)
               on conflict (owner_id) do update set display_name = excluded.display_name, avatar_url = excluded.avatar_url, updated_at = now()`, [p.displayName, p.avatarUrl]);
    },
    prefs: async () => { const r = await q('select data from jellytime.prefs'); return (r.rows[0]?.data as Record<string, unknown> | undefined) ?? null; },
    putPrefs: async (data) => {
      await q(`insert into jellytime.prefs (owner_id, data) values (auth.uid(), $1) on conflict (owner_id) do update set data = excluded.data, updated_at = now()`, [JSON.stringify(data)]);
    },
    calendars: () => many('select * from jellytime.calendars order by is_primary desc, summary', [], calRow),
    updateCalendar: (googleId, patch) => {
      const sets: string[] = ['updated_at = now()'];
      const vals: unknown[] = [googleId];
      if (patch.selected !== undefined) { vals.push(patch.selected); sets.push(`selected = $${vals.length}`); }
      if (patch.colorOverride !== undefined) { vals.push(patch.colorOverride); sets.push(`color_override = $${vals.length}`); }
      return one(`update jellytime.calendars set ${sets.join(', ')} where google_id = $1 returning *`, vals, calRow);
    },
    events: (from, to) => many(`select e.* from jellytime.events e join jellytime.calendars c on c.owner_id = e.owner_id and c.google_id = e.calendar_id
                                where c.selected and e.range_end > $1 and e.range_start < $2 order by e.range_start`, [from, to], eventRow),
    event: (cal, gid) => one('select * from jellytime.events where calendar_id = $1 and google_id = $2', [cal, gid], eventRow),
    taskLists: () => many('select * from jellytime.task_lists order by title', [], listRow),
    updateTaskList: (id, selected) => one('update jellytime.task_lists set selected = $2, updated_at = now() where google_id = $1 returning *', [id, selected], listRow),
    tasks: () => many(`select t.* from jellytime.tasks t join jellytime.task_lists l on l.owner_id = t.owner_id and l.google_id = t.list_id
                       where l.selected order by t.list_id, t.position nulls last`, [], taskRow),
    task: (id) => one('select * from jellytime.tasks where google_id = $1', [id], taskRow),
    jellyMeta: () => many('select * from jellytime.jelly_meta', [], metaRow),
    upsertJellyMeta: async (taskId, p: JellyMetaPatch) => {
      const cols: [string, unknown][] = [];
      if (p.durationMin !== undefined) cols.push(['duration_min', p.durationMin]);
      if (p.window !== undefined) cols.push(['time_window', p.window === null ? null : JSON.stringify(p.window)]);
      if (p.date !== undefined) cols.push(['date_override', p.date]);
      if (p.pinMin !== undefined) cols.push(['pin_min', p.pinMin]);
      if (p.done !== undefined) cols.push(['done', p.done]);
      const names = cols.map(([c]) => c);
      const vals = [taskId, ...cols.map(([, v]) => v)];
      const ins = names.length ? `, ${names.join(', ')}` : '';
      const insVals = names.map((_, i) => `, $${i + 2}`).join('');
      const upd = ['updated_at = now()', ...names.map((c) => `${c} = excluded.${c}`)].join(', ');
      const r = await q(`insert into jellytime.jelly_meta (owner_id, task_id${ins}) values (auth.uid(), $1${insVals})
                         on conflict (owner_id, task_id) do update set ${upd} returning *`, vals);
      return metaRow(r.rows[0] as R);
    },
    jellyTasks: () => many('select * from jellytime.jelly_tasks order by date nulls first, created_at', [], jellyRow),
    jellyTask: (id) => one('select * from jellytime.jelly_tasks where id = $1', [id], jellyRow),
    insertJellyTask: (t) => one(`insert into jellytime.jelly_tasks (owner_id, id, title, date, duration_min, done, time_window, pin_min)
                                 values (auth.uid(), $1, $2, $3, $4, $5, $6, $7) on conflict (owner_id, id) do nothing returning *`,
      [t.id, t.title, t.date, t.durationMin, t.done, t.window === null ? null : JSON.stringify(t.window), t.pinMin], jellyRow),
    updateJellyTask: (id, p: JellyTaskPatch) => {
      const cols: [string, unknown][] = [];
      if (p.title !== undefined) cols.push(['title', p.title]);
      if (p.date !== undefined) cols.push(['date', p.date]);
      if (p.durationMin !== undefined) cols.push(['duration_min', p.durationMin]);
      if (p.done !== undefined) cols.push(['done', p.done]);
      if (p.window !== undefined) cols.push(['time_window', p.window === null ? null : JSON.stringify(p.window)]);
      if (p.pinMin !== undefined) cols.push(['pin_min', p.pinMin]);
      const sets = ['updated_at = now()', ...cols.map(([c], i) => `${c} = $${i + 2}`)].join(', ');
      return one(`update jellytime.jelly_tasks set ${sets} where id = $1 returning *`, [id, ...cols.map(([, v]) => v)], jellyRow);
    },
    deleteJellyTask: async (id) => ((await q('delete from jellytime.jelly_tasks where id = $1', [id])).rowCount ?? 0) > 0,
  };
}

function serverTx(q: Q): ServerTx {
  const one = async <T>(text: string, values: unknown[], map: (r: R) => T): Promise<T | null> => { const r = await q(text, values); return r.rows[0] ? map(r.rows[0] as R) : null; };
  const many = async <T>(text: string, values: unknown[], map: (r: R) => T): Promise<T[]> => (await q(text, values)).rows.map((r) => map(r as R));

  const upsertEvents = async (o: string, rows: readonly EventRow[]) => {
    for (let i = 0; i < rows.length; i += 200) {
      const chunk = rows.slice(i, i + 200);
      const vals: unknown[] = [];
      const tuples = chunk.map((e) => {
        const v = eventVals(o, e);
        const base = vals.length;
        vals.push(...v);
        return `(${v.map((_, j) => `$${base + j + 1}`).join(', ')})`;
      });
      const upd = EVENT_COLS.slice(3).map((c) => `${c} = excluded.${c}`).join(', ');
      await q(`insert into jellytime.events (${EVENT_COLS.join(', ')}) values ${tuples.join(', ')}
               on conflict (owner_id, calendar_id, google_id) do update set ${upd}`, vals);
    }
  };
  const deleteSeries = async (o: string, cal: string, master: string) => {
    await q('delete from jellytime.events where owner_id = $1 and calendar_id = $2 and (google_id = $3 or recurring_event_id = $3)', [o, cal, master]);
  };
  const deleteGoogleData = async (o: string) => {
    await q('delete from jellytime.calendars where owner_id = $1', [o]); // cascades to events
    await q('delete from jellytime.task_lists where owner_id = $1', [o]); // cascades to tasks
    await q('delete from jellytime.jelly_meta where owner_id = $1', [o]);
    await q('delete from jellytime_private.sync_state where owner_id = $1', [o]);
    await q('delete from jellytime_private.watch_channels where owner_id = $1', [o]);
    await q('delete from jellytime_private.google_connections where owner_id = $1', [o]);
  };

  return {
    connection: (o) => one('select * from jellytime_private.google_connections where owner_id = $1', [o], connRow),
    upsertConnection: async (c) => {
      await q(`insert into jellytime_private.google_connections (owner_id, google_sub, google_email, refresh_token_enc, refresh_token_iv, key_id, scopes, status)
               values ($1, $2, $3, $4, $5, $6, $7, $8)
               on conflict (owner_id) do update set google_sub = excluded.google_sub, google_email = excluded.google_email, refresh_token_enc = excluded.refresh_token_enc,
                 refresh_token_iv = excluded.refresh_token_iv, key_id = excluded.key_id, scopes = excluded.scopes, status = excluded.status, updated_at = now()`,
      [c.ownerId, c.googleSub, c.googleEmail, c.refreshTokenEnc, c.refreshTokenIv, c.keyId, [...c.scopes], c.status]);
    },
    setConnectionStatus: async (o, st) => { await q('update jellytime_private.google_connections set status = $2, updated_at = now() where owner_id = $1', [o, st]); },
    deleteConnection: async (o) => { await q('delete from jellytime_private.google_connections where owner_id = $1', [o]); },
    connectedOwners: async () => (await q("select owner_id from jellytime_private.google_connections where status = 'ok'")).rows.map((r) => String(r.owner_id)),

    insertOAuthState: async (r) => {
      await q('insert into jellytime_private.oauth_states (state_hash, owner_id, browser_hash, code_verifier, return_to, expires_at) values ($1, $2, $3, $4, $5, $6)',
        [r.stateHash, r.ownerId, r.browserHash, r.codeVerifier, r.returnTo, r.expiresAt]);
    },
    takeOAuthState: async (h, now) => {
      const r = await one('delete from jellytime_private.oauth_states where state_hash = $1 returning *', [h], stateRow);
      return r && Date.parse(r.expiresAt) > Date.parse(now) ? r : null;
    },
    insertTurnstilePass: async (h, exp) => { await q('insert into jellytime_private.turnstile_passes (id_hash, expires_at) values ($1, $2)', [h, exp]); },
    takeTurnstilePass: async (h, now) => ((await q('delete from jellytime_private.turnstile_passes where id_hash = $1 and expires_at > $2', [h, now])).rowCount ?? 0) > 0,
    purgeExpired: async (now) => {
      await q('delete from jellytime_private.oauth_states where expires_at <= $1', [now]);
      await q('delete from jellytime_private.turnstile_passes where expires_at <= $1', [now]);
    },

    calendars: (o) => many('select * from jellytime.calendars where owner_id = $1 order by is_primary desc, summary', [o], calRow),
    syncCalendarList: async (o, entries: readonly CalendarEntry[]) => {
      const before = new Set((await q('select google_id from jellytime.calendars where owner_id = $1', [o])).rows.map((r) => String(r.google_id)));
      for (const e of entries) {
        await q(`insert into jellytime.calendars (owner_id, google_id, summary, color, access_role, is_primary, hidden_in_google, time_zone, selected)
                 values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
                 on conflict (owner_id, google_id) do update set summary = excluded.summary, color = excluded.color, access_role = excluded.access_role,
                   is_primary = excluded.is_primary, hidden_in_google = excluded.hidden_in_google, time_zone = excluded.time_zone, updated_at = now()`,
        [o, e.googleId, e.summary, e.color, e.accessRole, e.primary, e.hiddenInGoogle, e.timeZone, e.defaultSelected]);
      }
      const seen = new Set(entries.map((e) => e.googleId));
      const removed = [...before].filter((id) => !seen.has(id));
      if (removed.length) await q('delete from jellytime.calendars where owner_id = $1 and google_id = any($2)', [o, removed]);
      return { added: entries.map((e) => e.googleId).filter((id) => !before.has(id)), removed };
    },
    setCalendarSyncStatus: async (o, cal, st) => { await q('update jellytime.calendars set sync_status = $3 where owner_id = $1 and google_id = $2', [o, cal, st]); },

    event: (o, cal, gid) => one('select * from jellytime.events where owner_id = $1 and calendar_id = $2 and google_id = $3', [o, cal, gid], eventRow),
    upsertEvents,
    deleteEvents: async (o, cal, ids) => { if (ids.length) await q('delete from jellytime.events where owner_id = $1 and calendar_id = $2 and google_id = any($3)', [o, cal, [...ids]]); },
    deleteSeries,
    replaceSeries: async (o, cal, master, rows) => { await deleteSeries(o, cal, master); await upsertEvents(o, rows); },
    replaceCalendarEvents: async (o, cal, rows) => { await q('delete from jellytime.events where owner_id = $1 and calendar_id = $2', [o, cal]); await upsertEvents(o, rows); },
    deleteEventsOutside: async (o, cal, lo, hi) => { await q('delete from jellytime.events where owner_id = $1 and calendar_id = $2 and (range_end <= $3 or range_start >= $4)', [o, cal, lo, hi]); },
    deleteCalendarEvents: async (o, cal) => { await q('delete from jellytime.events where owner_id = $1 and calendar_id = $2', [o, cal]); },

    syncState: (o, r) => one('select * from jellytime_private.sync_state where owner_id = $1 and resource = $2', [o, r], syncRow),
    putSyncState: async (r) => {
      await q(`insert into jellytime_private.sync_state (owner_id, resource, sync_token, window_start, window_end, last_sync_at, last_error) values ($1, $2, $3, $4, $5, $6, $7)
               on conflict (owner_id, resource) do update set sync_token = excluded.sync_token, window_start = excluded.window_start, window_end = excluded.window_end,
                 last_sync_at = excluded.last_sync_at, last_error = excluded.last_error`,
      [r.ownerId, r.resource, r.syncToken, r.windowStart, r.windowEnd, r.lastSyncAt, r.lastError]);
    },
    deleteSyncState: async (o, r) => { await q('delete from jellytime_private.sync_state where owner_id = $1 and resource = $2', [o, r]); },

    insertChannel: async (c) => {
      await q('insert into jellytime_private.watch_channels (id, owner_id, kind, calendar_id, resource_id, token_hash, expires_at) values ($1, $2, $3, $4, $5, $6, $7)',
        [c.id, c.ownerId, c.kind, c.calendarId, c.resourceId, c.tokenHash, c.expiresAt]);
    },
    channel: (id) => one('select * from jellytime_private.watch_channels where id = $1', [id], chanRow),
    deleteChannel: async (id) => { await q('delete from jellytime_private.watch_channels where id = $1', [id]); },
    channels: (o) => many('select * from jellytime_private.watch_channels where owner_id = $1', [o], chanRow),
    expiringChannels: (before) => many('select * from jellytime_private.watch_channels where expires_at < $1', [before], chanRow),

    taskLists: (o) => many('select * from jellytime.task_lists where owner_id = $1 order by title', [o], listRow),
    syncTaskLists: async (o, lists) => {
      for (const l of lists) {
        await q(`insert into jellytime.task_lists (owner_id, google_id, title) values ($1, $2, $3)
                 on conflict (owner_id, google_id) do update set title = excluded.title, updated_at = now()`, [o, l.googleId, l.title]);
      }
      const keep = lists.map((l) => l.googleId);
      await q(`delete from jellytime.jelly_meta m using jellytime.tasks t
               where m.owner_id = $1 and t.owner_id = $1 and t.google_id = m.task_id and not (t.list_id = any($2))`, [o, keep]);
      await q('delete from jellytime.task_lists where owner_id = $1 and not (google_id = any($2))', [o, keep]);
    },
    replaceTasks: async (o, listId, tasks) => {
      const keep = tasks.map((t) => t.googleId);
      await q(`delete from jellytime.jelly_meta m using jellytime.tasks t
               where m.owner_id = $1 and t.owner_id = $1 and t.google_id = m.task_id and t.list_id = $2 and not (t.google_id = any($3))`, [o, listId, keep]);
      await q('delete from jellytime.tasks where owner_id = $1 and list_id = $2 and not (google_id = any($3))', [o, listId, keep]);
      for (const t of tasks) {
        await q(`insert into jellytime.tasks (owner_id, google_id, list_id, title, notes, due, completed, position, parent, google_updated)
                 values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                 on conflict (owner_id, google_id) do update set list_id = excluded.list_id, title = excluded.title, notes = excluded.notes, due = excluded.due,
                   completed = excluded.completed, position = excluded.position, parent = excluded.parent, google_updated = excluded.google_updated`,
        [o, t.googleId, listId, t.title, t.notes, t.due, t.completed, t.position, t.parent, t.updated]);
      }
    },
    task: (o, id) => one('select * from jellytime.tasks where owner_id = $1 and google_id = $2', [o, id], taskRow),
    deleteListTasks: async (o, listId) => { await q('delete from jellytime.tasks where owner_id = $1 and list_id = $2', [o, listId]); },
    setJellyMetaDone: async (o, taskId) => {
      await q(`insert into jellytime.jelly_meta (owner_id, task_id, done) values ($1, $2, true)
               on conflict (owner_id, task_id) do update set done = true, updated_at = now()`, [o, taskId]);
    },
    jellyTask: (o, id) => one('select * from jellytime.jelly_tasks where owner_id = $1 and id = $2', [o, id], jellyRow),
    setJellyTaskDone: async (o, id) => { await q('update jellytime.jelly_tasks set done = true, updated_at = now() where owner_id = $1 and id = $2', [o, id]); },

    deleteGoogleData,
    deleteAllUserData: async (o) => {
      await deleteGoogleData(o);
      await q('delete from jellytime.jelly_tasks where owner_id = $1', [o]);
      await q('delete from jellytime.prefs where owner_id = $1', [o]);
      await q('delete from jellytime.profiles where owner_id = $1', [o]);
      await q('delete from jellytime_private.oauth_states where owner_id = $1', [o]);
    },
  };
}
