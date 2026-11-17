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
  createEvent(calendarId: string, event: CalEvent): Promise<CalEvent>;
  updateEvent(calendarId: string, googleId: string, event: CalEvent): Promise<CalEvent>;
  deleteEvent(calendarId: string, googleId: string): Promise<void>;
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
