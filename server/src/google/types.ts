/** Raw Google API resources (the fields this server reads or writes). */

export interface GTime { date?: string | null; dateTime?: string | null; timeZone?: string | null }

export interface GEvent {
  id?: string;
  etag?: string;
  status?: string;
  summary?: string;
  description?: string;
  location?: string;
  htmlLink?: string;
  updated?: string;
  start?: GTime;
  end?: GTime;
  recurrence?: string[];
  recurringEventId?: string;
  originalStartTime?: GTime;
}

export interface GCalendarListEntry {
  id: string;
  summary?: string;
  summaryOverride?: string;
  backgroundColor?: string;
  primary?: boolean;
  accessRole?: string;
  timeZone?: string;
  hidden?: boolean;
  selected?: boolean;
  deleted?: boolean;
}

export interface GTaskList { id: string; title?: string; updated?: string }

export interface GTask {
  id: string;
  title?: string;
  notes?: string;
  due?: string;
  status?: 'needsAction' | 'completed';
  completed?: string;
  position?: string;
  parent?: string;
  deleted?: boolean;
  hidden?: boolean;
  updated?: string;
}

export interface GChannel { id: string; resourceId: string; expiration?: string }

export interface TokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  scope?: string;
  id_token?: string;
  token_type?: string;
}

export type GoogleErrorKind = 'auth' | 'invalid_grant' | 'gone' | 'precondition' | 'not_found' | 'forbidden' | 'rate' | 'server' | 'network' | 'bad_request';

export class GoogleError extends Error {
  readonly kind: GoogleErrorKind;
  readonly status: number;
  /** Google's machine reason (e.g. accessNotConfigured, insufficientPermissions); a fixed label, safe to log. */
  readonly reason: string;
  constructor(kind: GoogleErrorKind, status: number, message: string, reason = '') {
    super(message);
    this.name = 'GoogleError';
    this.kind = kind;
    this.status = status;
    this.reason = /^[A-Za-z_]{1,64}$/.test(reason) ? reason : '';
  }
}

/**
 * The only scopes Jellytime asks for (narrow set, for Google verification):
 * calendar.events covers events list/get/insert/patch/delete/move/instances/watch and channels.stop;
 * calendar.calendarlist.readonly covers calendarList.list/watch; tasks.readonly covers Tasks reads.
 */
export const CALENDAR_EVENTS_SCOPE = 'https://www.googleapis.com/auth/calendar.events';
export const CALENDAR_LIST_SCOPE = 'https://www.googleapis.com/auth/calendar.calendarlist.readonly';
export const TASKS_SCOPE = 'https://www.googleapis.com/auth/tasks.readonly';
export const SCOPES = ['openid', 'email', CALENDAR_EVENTS_SCOPE, CALENDAR_LIST_SCOPE, TASKS_SCOPE] as const;
