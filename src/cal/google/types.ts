import type { CalEvent } from '../model';

export type GoogleErrorKind = 'auth' | 'rate-limit' | 'offline' | 'forbidden' | 'not-found' | 'conflict' | 'server' | 'unknown';

export class GoogleApiError extends Error {
  readonly kind: GoogleErrorKind;
  readonly status: number | undefined;
  readonly retryAfterMs: number | undefined;
  constructor(kind: GoogleErrorKind, message: string, status?: number, retryAfterMs?: number) {
    super(message);
    this.name = 'GoogleApiError';
    this.kind = kind;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export interface GoogleCalendarInfo {
  readonly id: string;
  readonly name: string;
  readonly color: string;
  readonly primary: boolean;
  readonly accessRole: 'owner' | 'writer' | 'reader' | 'freeBusyReader';
  readonly timeZone?: string;
}

export interface TimeRange { readonly timeMin: string; readonly timeMax: string }

/** The slice of the Calendar v3 API this app uses. Real implementation: RestGoogleApi. Tests and the demo use FakeGoogleApi. */
export interface GoogleApi {
  listCalendars(): Promise<GoogleCalendarInfo[]>;
  listEvents(calendarId: string, range: TimeRange, calendarTz?: string): Promise<CalEvent[]>;
  /** events.get. A series master comes back with `rawRecurrence`. */
  getEvent(calendarId: string, googleId: string): Promise<CalEvent>;
  /** events.insert. `recurrence` (RRULE lines) makes it a series. */
  createEvent(calendarId: string, event: CalEvent, recurrence?: readonly string[]): Promise<CalEvent>;
  /**
   * events.patch. Pass an instance id (`<masterId>_<start>`) to change one occurrence, the master id to change the
   * whole series. `recurrence` replaces the master's RRULE lines.
   */
  updateEvent(calendarId: string, googleId: string, event: CalEvent, recurrence?: readonly string[]): Promise<CalEvent>;
  /** events.delete. An instance id cancels that occurrence only; the master id deletes the series. */
  deleteEvent(calendarId: string, googleId: string): Promise<void>;
  /** events.move: changes the calendar an event (or a whole series, by master id) lives in. The event id stays the same. */
  moveEvent(calendarId: string, googleId: string, destinationCalendarId: string): Promise<CalEvent>;
}

export type AuthStatus = 'unconfigured' | 'signed-out' | 'connecting' | 'connected' | 'expired' | 'error';

/** Token provider. The GIS token model has no refresh token: "refresh" means asking Google for a new access token. */
export interface GoogleAuth {
  readonly configured: boolean;
  status(): AuthStatus;
  /** User gesture: opens the Google consent / account chooser. */
  signIn(): Promise<void>;
  /** Tries without UI first; used on load and when a token expires. Rejects if interaction is needed. */
  silent(): Promise<void>;
  signOut(): Promise<void>;
  /** A currently valid access token; refreshes silently if it is about to expire. Throws GoogleApiError('auth'). */
  getToken(force?: boolean): Promise<string>;
  subscribe(fn: () => void): () => void;
}
