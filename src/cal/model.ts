/** Calendar domain types. Timed events are UTC instants plus the zone they were made in; all-day events are dates. */

export type Freq = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';

export interface RecurrenceRule {
  readonly freq: Freq;
  readonly interval: number;
  /** 0 = Sunday .. 6 = Saturday. Weekly only. */
  readonly byDay?: readonly number[];
  /** Inclusive last local date, YYYY-MM-DD. */
  readonly until?: string;
  readonly count?: number;
}

export type Source = 'local' | 'google';

export interface CalEvent {
  readonly id: string;
  readonly calendarId: string;
  readonly source: Source;
  readonly title: string;
  readonly allDay: boolean;
  /** Timed: ISO instant. All-day: YYYY-MM-DD. */
  readonly start: string;
  /** Timed: ISO instant. All-day: YYYY-MM-DD, exclusive (Google convention). */
  readonly end: string;
  /** Zone the event was created in; recurrence keeps this zone's wall time. */
  readonly tz: string;
  readonly description?: string;
  readonly location?: string;
  readonly recurrence?: RecurrenceRule;
  /** Local dates (YYYY-MM-DD) removed from a local recurring series. */
  readonly exdates?: readonly string[];
  readonly googleId?: string;
  /**
   * Local: id of the series this event is an exception of. Google: the Google id of the series master
   * (an instance of a repeating Google event carries it).
   */
  readonly recurringEventId?: string;
  /** Local exception only: the local date (in the series' zone) of the occurrence it replaces. The master lists it in `exdates`. */
  readonly originalDate?: string;
  /** Google series master only (from events.get): the raw RRULE/EXDATE lines, kept so a series can be split without losing parts this app cannot model. */
  readonly rawRecurrence?: readonly string[];
  readonly readOnly?: boolean;
  readonly htmlLink?: string;
}

/** One concrete showing of an event, in epoch milliseconds. All-day occurrences span whole local days of the display zone. */
export interface Occurrence {
  readonly key: string;
  readonly event: CalEvent;
  readonly allDay: boolean;
  readonly startMs: number;
  readonly endMs: number;
  /** Local date of the first and (exclusive) end day in the display zone. */
  readonly startDate: string;
  readonly endDate: string;
  /** Recurring or exception occurrences: the series date (in the event's zone) this showing belongs to. Used for exdates and splits. */
  readonly instanceDate?: string;
}

export interface CalendarInfo {
  readonly id: string;
  readonly name: string;
  readonly color: string;
  readonly source: Source;
  readonly readOnly?: boolean;
  readonly primary?: boolean;
}

export interface JellyTask {
  readonly id: string;
  readonly title: string;
  /** Local date the task belongs to. */
  readonly date: string;
  readonly targetMin: number;
  readonly minMin: number;
  readonly maxMin: number;
  readonly done: boolean;
}

export type View = 'day' | 'week' | 'month' | 'agenda';

export interface Prefs {
  readonly view: View;
  readonly theme: 'dark' | 'light';
  readonly weekStart: 0 | 1;
  readonly hour12: boolean;
  readonly zone: string;
  readonly sidebar: boolean;
  readonly jelly: boolean;
  readonly workStart: string;
  readonly workEnd: string;
  readonly hiddenCalendars: readonly string[];
  readonly defaultCalendarId: string;
}

export const CAL_COLORS = ['#7c9cff', '#e5848b', '#e8b05c', '#6fcf97', '#59c3d6', '#b58cf0', '#e58bc4', '#a3b18a'] as const;

export const LOCAL_CALENDARS: readonly CalendarInfo[] = [
  { id: 'local:personal', name: 'Personal', color: '#7c9cff', source: 'local', primary: true },
  { id: 'local:work', name: 'Work', color: '#e8b05c', source: 'local' },
  { id: 'local:faith', name: 'Practice', color: '#6fcf97', source: 'local' },
];
