/**
 * API contract v1 (server <-> website), as written in docs/superpowers/specs/2026-12-01-jellytime-v2-design.md.
 * Every type here mirrors one row of that table. The website talks to the server only through `ApiClient`.
 */
import type { CalEvent, JellyTask, JellyWindow } from '../cal/model';

export type ErrorCode =
  | 'unauthenticated' // 401
  | 'forbidden' // 403
  | 'not_found' // 404
  | 'conflict' // 412
  | 'rate_limited' // 429
  | 'google_reconnect_required' // 409
  | 'google_not_connected' // 409
  | 'upstream' // 502
  | 'invalid'; // 400

/** Client-side codes the server never sends: the network is down, or the reply could not be understood. */
export type ClientErrorCode = 'offline' | 'unknown';

export interface ErrorBody { readonly error: { readonly code: string; readonly message: string; readonly current?: unknown } }

export class ApiError extends Error {
  readonly code: ErrorCode | ClientErrorCode;
  readonly status: number;
  /** For `conflict`: the event as it is now on the server (Google). */
  readonly current?: unknown;
  /** For `rate_limited`: seconds from a Retry-After header, when sent. */
  readonly retryAfter?: number;
  constructor(code: ErrorCode | ClientErrorCode, message: string, status: number, extra: { current?: unknown; retryAfter?: number } = {}) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    if (extra.current !== undefined) this.current = extra.current;
    if (extra.retryAfter !== undefined) this.retryAfter = extra.retryAfter;
  }
}

export const isApiError = (e: unknown): e is ApiError => e instanceof ApiError;

export type GoogleStatus = 'ok' | 'needs_reconnect' | 'none';

export interface MeDto {
  readonly user: { readonly id: string; readonly email: string | null; readonly name: string | null; readonly avatarUrl: string | null };
  readonly google: { readonly connected: boolean; readonly email?: string; readonly scopes: readonly string[]; readonly status: GoogleStatus };
}

export interface CalendarDto {
  readonly id: string;
  readonly name: string;
  readonly color: string;
  readonly colorOverride?: string | null;
  readonly readOnly: boolean;
  readonly primary: boolean;
  readonly hiddenInGoogle: boolean;
  readonly selected: boolean;
  readonly sync: 'idle' | 'syncing' | 'error';
}

/** One expanded instance, shaped like `CalEvent` plus the Google etag used for `If-Match`. */
export type ApiEvent = CalEvent & { readonly etag: string };

export interface NewEventBody {
  /** Additive (server v1): a repeating rule for the new event. */
  readonly recurrence?: import('../cal/model').RecurrenceRule;
  readonly calendarId: string;
  readonly title: string;
  readonly allDay: boolean;
  readonly start: string;
  readonly end: string;
  readonly tz: string;
  readonly location?: string;
  readonly description?: string;
}

export type EventPatch = Partial<Pick<CalEvent, 'title' | 'allDay' | 'start' | 'end' | 'tz' | 'location' | 'description' | 'calendarId'>>;
export type Scope = 'this' | 'following' | 'all';

export interface TaskJelly {
  readonly durationMin: number;
  readonly window?: JellyWindow;
  /** Local date the user moved the task to (overrides `due`). */
  readonly date?: string;
  readonly pinMin?: number;
  readonly done: boolean;
}

export interface TaskListDto { readonly id: string; readonly title: string; readonly selected: boolean }
export interface TaskDto {
  readonly id: string;
  readonly listId: string;
  readonly title: string;
  readonly notes?: string;
  /** YYYY-MM-DD (Google Tasks keeps dates only). */
  readonly due?: string;
  readonly completed: boolean;
  readonly jelly: TaskJelly;
}
export interface TasksDto { readonly lists: readonly TaskListDto[]; readonly tasks: readonly TaskDto[] }

export type TaskJellyPatch = Partial<{ durationMin: number; window: JellyWindow | null; date: string | null; pinMin: number | null; done: boolean }>;
export type NewJellyBody = Omit<JellyTask, 'id' | 'done'> & { readonly done?: boolean };
export type JellyPatch = Partial<{ title: string; date: string; durationMin: number; done: boolean; window: JellyWindow | null; pinMin: number | null }>;
export type JellyKind = 'task' | 'own';
export interface CommitBody { readonly calendarId: string; readonly start: string; readonly end: string; readonly tz?: string }

export type ViewKind = 'day' | '3day' | 'week' | 'month' | 'agenda';
export type ThemePref = 'light' | 'dark' | 'system';

/** Per-user preferences. `PUT /api/prefs` takes any subset and returns the whole object. */
export interface PrefsDto {
  readonly view: ViewKind;
  readonly theme: ThemePref;
  readonly weekStart: 0 | 1;
  readonly hour12: boolean;
  readonly zone: string;
  readonly extraZones: readonly string[];
  readonly workStart: string;
  readonly workEnd: string;
  readonly defaultCalendarId: string | null;
  readonly jelly: boolean;
}

export type StreamMessage =
  | { readonly type: 'events-changed'; readonly calendarId: string }
  | { readonly type: 'tasks-changed' }
  | { readonly type: 'google-status' };

export interface StreamHandle { close(): void }

export interface ApiClient {
  me(): Promise<MeDto>;
  turnstile(token: string): Promise<void>;
  googleConnect(returnTo?: string): Promise<{ url: string }>;
  googleDisconnect(): Promise<void>;

  listCalendars(): Promise<CalendarDto[]>;
  patchCalendar(id: string, body: { selected?: boolean; colorOverride?: string | null }): Promise<CalendarDto>;

  /** Instances overlapping [from, to), ISO instants. */
  listEvents(from: string, to: string): Promise<ApiEvent[]>;
  createEvent(body: NewEventBody): Promise<ApiEvent>;
  /** Throws ApiError('conflict') with `current` when the etag is stale. */
  patchEvent(id: string, body: { patch: EventPatch; etag: string; scope?: Scope }): Promise<ApiEvent>;
  /** The server requires the etag (400 without it). */
  deleteEvent(id: string, opts: { scope?: Scope; etag: string }): Promise<void>;

  getTasks(): Promise<TasksDto>;
  patchTaskList(id: string, body: { selected: boolean }): Promise<TaskListDto>;
  putTaskJelly(id: string, body: TaskJellyPatch): Promise<TaskDto>;

  listJelly(): Promise<JellyTask[]>;
  createJelly(body: NewJellyBody): Promise<JellyTask>;
  patchJelly(id: string, body: JellyPatch): Promise<JellyTask>;
  deleteJelly(id: string): Promise<void>;
  commitJelly(kind: JellyKind, id: string, body: CommitBody): Promise<ApiEvent>;

  getPrefs(): Promise<PrefsDto>;
  putPrefs(body: Partial<PrefsDto>): Promise<PrefsDto>;

  /** Server-sent events. Reconnects by itself until closed; `onStatus` reports whether the stream is live. */
  stream(onMessage: (m: StreamMessage) => void, onStatus?: (live: boolean) => void): StreamHandle;

  deleteAccount(): Promise<void>;
}

export const STATUS_OF: Readonly<Record<ErrorCode, number>> = {
  unauthenticated: 401, forbidden: 403, not_found: 404, conflict: 412, rate_limited: 429,
  google_reconnect_required: 409, google_not_connected: 409, upstream: 502, invalid: 400,
};
