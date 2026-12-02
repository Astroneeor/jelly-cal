/**
 * The data layer as two transaction kinds:
 *  - UserTx runs as Postgres role `authenticated` with request.jwt.claims set, so RLS limits every statement to the
 *    caller's rows (and table grants limit what they may change). No owner id is passed: the database decides.
 *  - ServerTx runs as the server's own role (jellytime_server) for the sync worker, OAuth and server-only tables.
 *    Every method takes the owner id explicitly and every query filters on it.
 * PgStore (db/pg.ts) is the real one; MemStore (db/mem.ts) mirrors it for fast unit tests.
 */
import type { JellyWindow } from '../../../src/cal/model';

export type SyncStatus = 'idle' | 'syncing' | 'error';
export type ConnStatus = 'ok' | 'needs_reconnect';

export interface CalendarRow {
  readonly ownerId: string;
  readonly googleId: string;
  readonly summary: string;
  readonly color: string;
  readonly colorOverride: string | null;
  readonly accessRole: string;
  readonly primary: boolean;
  readonly hiddenInGoogle: boolean;
  readonly timeZone: string | null;
  readonly selected: boolean;
  readonly syncStatus: SyncStatus;
}

export type CalendarEntry = Pick<CalendarRow, 'googleId' | 'summary' | 'color' | 'accessRole' | 'primary' | 'hiddenInGoogle' | 'timeZone'> & {
  /** Used only when the calendar is seen for the first time. */
  readonly defaultSelected: boolean;
};

export interface EventRow {
  readonly ownerId: string;
  readonly calendarId: string;
  readonly googleId: string;
  readonly recurringEventId: string | null;
  readonly title: string;
  readonly allDay: boolean;
  /** Timed: ISO instants. */
  readonly startAt: string | null;
  readonly endAt: string | null;
  /** All-day: YYYY-MM-DD, end exclusive. */
  readonly startDate: string | null;
  readonly endDate: string | null;
  readonly tz: string;
  readonly location: string | null;
  readonly description: string | null;
  readonly etag: string | null;
  readonly htmlLink: string | null;
  readonly updated: string | null;
  readonly status: string;
  /** Instants covering the event in any zone (all-day events padded by ±14 h); used for range queries. */
  readonly rangeStart: string;
  readonly rangeEnd: string;
}

export interface TaskListRow { readonly ownerId: string; readonly googleId: string; readonly title: string; readonly selected: boolean }

export interface TaskRow {
  readonly ownerId: string;
  readonly googleId: string;
  readonly listId: string;
  readonly title: string;
  readonly notes: string | null;
  readonly due: string | null;
  readonly completed: boolean;
  readonly position: string | null;
  readonly parent: string | null;
  readonly updated: string | null;
}

export interface JellyMetaRow {
  readonly ownerId: string;
  readonly taskId: string;
  readonly durationMin: number | null;
  readonly window: JellyWindow | null;
  readonly date: string | null;
  readonly pinMin: number | null;
  readonly done: boolean;
}
export type JellyMetaPatch = Partial<Pick<JellyMetaRow, 'durationMin' | 'window' | 'date' | 'pinMin' | 'done'>>;

export interface JellyTaskRow {
  readonly ownerId: string;
  readonly id: string;
  readonly title: string;
  readonly date: string | null;
  readonly durationMin: number;
  readonly done: boolean;
  readonly window: JellyWindow | null;
  readonly pinMin: number | null;
}
export type JellyTaskPatch = Partial<Pick<JellyTaskRow, 'title' | 'date' | 'durationMin' | 'done' | 'window' | 'pinMin'>>;

export interface ProfileRow { readonly ownerId: string; readonly displayName: string | null; readonly avatarUrl: string | null }

export interface ConnectionRow {
  readonly ownerId: string;
  readonly googleSub: string | null;
  readonly googleEmail: string | null;
  readonly refreshTokenEnc: Buffer;
  readonly refreshTokenIv: Buffer;
  readonly keyId: string;
  readonly scopes: readonly string[];
  readonly status: ConnStatus;
}

export interface SyncStateRow {
  readonly ownerId: string;
  /** `events:<googleCalendarId>`, `calendarList`, `tasks`. */
  readonly resource: string;
  readonly syncToken: string | null;
  readonly windowStart: string | null;
  readonly windowEnd: string | null;
  readonly lastSyncAt: string | null;
  readonly lastError: string | null;
}

export interface ChannelRow {
  readonly id: string;
  readonly ownerId: string;
  readonly kind: 'events' | 'calendarList';
  readonly calendarId: string | null;
  readonly resourceId: string;
  readonly tokenHash: Buffer;
  readonly expiresAt: string;
}

export interface OAuthStateRow {
  readonly stateHash: Buffer;
  readonly ownerId: string;
  readonly browserHash: Buffer;
  readonly codeVerifier: string;
  readonly returnTo: string;
  readonly expiresAt: string;
}

export interface AuthCtx { readonly userId: string; readonly claims: Record<string, unknown> }

export interface UserTx {
  profile(): Promise<ProfileRow | null>;
  upsertProfile(p: { displayName: string | null; avatarUrl: string | null }): Promise<void>;
  prefs(): Promise<Record<string, unknown> | null>;
  putPrefs(data: Record<string, unknown>): Promise<void>;
  calendars(): Promise<CalendarRow[]>;
  updateCalendar(googleId: string, patch: { selected?: boolean; colorOverride?: string | null }): Promise<CalendarRow | null>;
  /** Instances of selected calendars overlapping [from, to). */
  events(fromIso: string, toIso: string): Promise<EventRow[]>;
  event(calendarId: string, googleId: string): Promise<EventRow | null>;
  taskLists(): Promise<TaskListRow[]>;
  updateTaskList(googleId: string, selected: boolean): Promise<TaskListRow | null>;
  /** Tasks of selected lists. */
  tasks(): Promise<TaskRow[]>;
  task(googleId: string): Promise<TaskRow | null>;
  jellyMeta(): Promise<JellyMetaRow[]>;
  upsertJellyMeta(taskId: string, patch: JellyMetaPatch): Promise<JellyMetaRow>;
  jellyTasks(): Promise<JellyTaskRow[]>;
  jellyTask(id: string): Promise<JellyTaskRow | null>;
  /** Returns null when the id is taken. */
  insertJellyTask(row: Omit<JellyTaskRow, 'ownerId'>): Promise<JellyTaskRow | null>;
  updateJellyTask(id: string, patch: JellyTaskPatch): Promise<JellyTaskRow | null>;
  deleteJellyTask(id: string): Promise<boolean>;
}

export interface ServerTx {
  connection(owner: string): Promise<ConnectionRow | null>;
  upsertConnection(row: ConnectionRow): Promise<void>;
  setConnectionStatus(owner: string, status: ConnStatus): Promise<void>;
  deleteConnection(owner: string): Promise<void>;
  /** Owners with a usable connection (status ok). */
  connectedOwners(): Promise<string[]>;

  insertOAuthState(row: OAuthStateRow): Promise<void>;
  /** Deletes and returns the state if it exists and has not expired. Single use. */
  takeOAuthState(stateHash: Buffer, nowIso: string): Promise<OAuthStateRow | null>;
  insertTurnstilePass(idHash: Buffer, expiresAtIso: string): Promise<void>;
  takeTurnstilePass(idHash: Buffer, nowIso: string): Promise<boolean>;
  purgeExpired(nowIso: string): Promise<void>;

  calendars(owner: string): Promise<CalendarRow[]>;
  /** Upserts the list (keeping selected / colour override), deletes calendars no longer listed (and their events). */
  syncCalendarList(owner: string, entries: readonly CalendarEntry[]): Promise<{ added: string[]; removed: string[] }>;
  setCalendarSyncStatus(owner: string, calendarId: string, status: SyncStatus): Promise<void>;

  event(owner: string, calendarId: string, googleId: string): Promise<EventRow | null>;
  upsertEvents(owner: string, rows: readonly EventRow[]): Promise<void>;
  deleteEvents(owner: string, calendarId: string, googleIds: readonly string[]): Promise<void>;
  /** Removes a series: the master id itself and every instance whose recurring id is the master. */
  deleteSeries(owner: string, calendarId: string, masterId: string): Promise<void>;
  /** deleteSeries + insert the given instances, atomically. */
  replaceSeries(owner: string, calendarId: string, masterId: string, rows: readonly EventRow[]): Promise<void>;
  replaceCalendarEvents(owner: string, calendarId: string, rows: readonly EventRow[]): Promise<void>;
  deleteEventsOutside(owner: string, calendarId: string, windowStartIso: string, windowEndIso: string): Promise<void>;
  deleteCalendarEvents(owner: string, calendarId: string): Promise<void>;

  syncState(owner: string, resource: string): Promise<SyncStateRow | null>;
  putSyncState(row: SyncStateRow): Promise<void>;
  deleteSyncState(owner: string, resource: string): Promise<void>;

  insertChannel(row: ChannelRow): Promise<void>;
  channel(id: string): Promise<ChannelRow | null>;
  deleteChannel(id: string): Promise<void>;
  channels(owner: string): Promise<ChannelRow[]>;
  expiringChannels(beforeIso: string): Promise<ChannelRow[]>;

  taskLists(owner: string): Promise<TaskListRow[]>;
  /** Upserts lists (new ones selected by default), deletes missing ones (and their tasks). */
  syncTaskLists(owner: string, lists: readonly { googleId: string; title: string }[]): Promise<void>;
  /** Replaces the tasks of one list: upsert listed, delete missing (and their jelly meta). */
  replaceTasks(owner: string, listId: string, tasks: readonly Omit<TaskRow, 'ownerId' | 'listId'>[]): Promise<void>;
  task(owner: string, googleId: string): Promise<TaskRow | null>;
  /** Drops the mirrored tasks of a list (deselected). Jelly meta (the user's own durations) is kept. */
  deleteListTasks(owner: string, listId: string): Promise<void>;
  setJellyMetaDone(owner: string, taskId: string): Promise<void>;
  jellyTask(owner: string, id: string): Promise<JellyTaskRow | null>;
  setJellyTaskDone(owner: string, id: string): Promise<void>;

  /** Disconnect: mirror rows, sync state, channels, jelly meta and the connection. Keeps prefs, profile, own jelly tasks. */
  deleteGoogleData(owner: string): Promise<void>;
  /** Account deletion: every row the user owns in every table. */
  deleteAllUserData(owner: string): Promise<void>;
}

export interface Store {
  user<T>(auth: AuthCtx, fn: (tx: UserTx) => Promise<T>): Promise<T>;
  server<T>(fn: (tx: ServerTx) => Promise<T>): Promise<T>;
  ping(): Promise<void>;
  close(): Promise<void>;
}
