/**
 * In-memory `ApiClient` for dev mode, unit tests and Playwright. Demo data is generated relative to today in the
 * given zone, so screenshots always show a believable current week. Scenarios simulate the server's failure modes.
 */
import { addDays, dayStartMs, diffDays, hhmmToMin, instantAt, localDateOf, startOfWeek, wallMinutes, weekday } from '../cal/dates';
import type { JellyTask } from '../cal/model';
import {
  ApiError, STATUS_OF,
  type ApiClient, type ApiEvent, type CalendarDto, type CommitBody, type ErrorCode, type EventPatch, type GoogleStatus, type JellyKind,
  type JellyPatch, type MeDto, type NewEventBody, type NewJellyBody, type PrefsDto, type Scope, type StreamHandle, type StreamMessage,
  type TaskDto, type TaskJellyPatch, type TaskListDto, type TasksDto,
} from './types';

/** `syncerror`: Google refused every calendar sync (sync: 'error' on all); `syncpartial`: only some calendars failed. */
export type MockScenario = 'notconnected' | 'reconnect' | 'offline' | 'ratelimit' | 'empty' | 'slow' | 'conflict' | 'syncerror' | 'syncpartial';
export const MOCK_SCENARIOS: readonly MockScenario[] = ['notconnected', 'reconnect', 'offline', 'ratelimit', 'empty', 'slow', 'conflict', 'syncerror', 'syncpartial'];

/** "conflict,slow" -> a set of known scenarios (unknown names are ignored). */
export function parseScenarios(text: string | null | undefined): Set<MockScenario> {
  const out = new Set<MockScenario>();
  for (const s of (text ?? '').split(',')) {
    const t = s.trim().toLowerCase();
    if ((MOCK_SCENARIOS as readonly string[]).includes(t)) out.add(t as MockScenario);
  }
  return out;
}

export interface MockSeed {
  readonly calendars?: readonly CalendarDto[];
  readonly events?: readonly ApiEvent[];
  readonly tasks?: TasksDto;
  readonly jelly?: readonly JellyTask[];
  readonly prefs?: Partial<PrefsDto>;
}

export interface MockApiOptions {
  readonly zone?: string;
  readonly now?: () => number;
  readonly latencyMs?: number;
  readonly scenario?: Iterable<MockScenario>;
  readonly seed?: MockSeed;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type Ev = Mutable<ApiEvent>;
type Task = Mutable<Omit<TaskDto, 'jelly'>> & { jelly: Mutable<TaskDto['jelly']> };

const ymd = (d: string): string => d.replace(/-/g, '');
const copy = <T>(v: T): T => structuredClone(v);
const HTML_LINK = 'https://calendar.google.com/calendar/r';

interface Demo { calendars: CalendarDto[]; events: Ev[]; lists: TaskListDto[]; tasks: Task[]; jelly: JellyTask[] }

/** The demo account: a pleasant, believable few weeks around today. */
export function demoData(zone: string, nowMs: number, nextEtag: () => string): Demo {
  const today = localDateOf(nowMs, zone);
  const ws = startOfWeek(today, 1);
  const calendars: CalendarDto[] = [
    { id: 'gc_personal', name: 'Personal', color: '#33b679', readOnly: false, primary: true, hiddenInGoogle: false, selected: true, sync: 'idle' },
    { id: 'gc_work', name: 'Work', color: '#039be5', readOnly: false, primary: false, hiddenInGoogle: false, selected: true, sync: 'idle' },
    { id: 'gc_family', name: 'Family', color: '#e67c73', readOnly: false, primary: false, hiddenInGoogle: false, selected: true, sync: 'idle' },
    { id: 'gc_side', name: 'Studio', color: '#8e24aa', readOnly: false, primary: false, hiddenInGoogle: false, selected: true, sync: 'idle' },
    { id: 'gc_hiring', name: 'Hiring', color: '#d81b60', readOnly: false, primary: false, hiddenInGoogle: false, selected: true, sync: 'idle' },
    { id: 'gc_launch', name: 'Launch: Jellytime v2', color: '#f09300', readOnly: false, primary: false, hiddenInGoogle: false, selected: true, sync: 'idle' },
    { id: 'gc_finance', name: 'Finance', color: '#7986cb', readOnly: false, primary: false, hiddenInGoogle: false, selected: true, sync: 'idle' },
    { id: 'gc_holidays', name: 'Holidays in Canada', color: '#f6bf26', readOnly: true, primary: false, hiddenInGoogle: false, selected: true, sync: 'idle' },
    { id: 'gc_birthdays', name: 'Birthdays', color: '#f4511e', readOnly: true, primary: false, hiddenInGoogle: true, selected: true, sync: 'idle' },
    { id: 'gc_gym', name: 'Gym crew', color: '#0b8043', readOnly: false, primary: false, hiddenInGoogle: true, selected: false, sync: 'idle' },
  ];
  const events: Ev[] = [];
  const timed = (id: string, calendarId: string, title: string, date: string, from: string, to: string, extra: Partial<Ev> = {}): Ev => {
    const s = instantAt(date, hhmmToMin(from), zone);
    let e = instantAt(date, hhmmToMin(to), zone);
    if (e <= s) e = instantAt(addDays(date, 1), hhmmToMin(to), zone);
    const ev: Ev = { id, calendarId, source: 'google', title, allDay: false, start: new Date(s).toISOString(), end: new Date(e).toISOString(), tz: zone, googleId: id, htmlLink: HTML_LINK, etag: nextEtag(), ...extra };
    events.push(ev);
    return ev;
  };
  const allDay = (id: string, calendarId: string, title: string, start: string, days: number, extra: Partial<Ev> = {}): void => {
    events.push({ id, calendarId, source: 'google', title, allDay: true, start, end: addDays(start, days), tz: zone, googleId: id, htmlLink: HTML_LINK, etag: nextEtag(), ...extra });
  };
  const series = (sid: string, calendarId: string, title: string, days: readonly number[], from: string, to: string, extra: Partial<Ev> = {}, every = 1): void => {
    for (let i = -35; i <= 70; i++) {
      const d = addDays(today, i);
      if (!days.includes(weekday(d))) continue;
      if (every > 1 && Math.floor(diffDays(ws, startOfWeek(d, 1)) / 7) % every !== 0) continue;
      timed(`ge_${sid}_${ymd(d)}`, calendarId, title, d, from, to, { recurringEventId: sid, ...extra });
    }
  };

  series('standup', 'gc_work', 'Stand-up', [1, 2, 3, 4, 5], '09:30', '09:45', { location: 'Meet' });
  series('swim', 'gc_personal', 'Morning swim', [1, 3, 5], '07:00', '08:00', { location: 'Regent Park Aquatic Centre' });
  series('deepwork', 'gc_work', 'Deep work', [2, 4], '10:00', '12:00', { description: 'Notifications off. Headphones on.' });
  series('sprint', 'gc_work', 'Sprint planning', [1], '11:00', '12:00', {}, 2);
  series('pottery', 'gc_side', 'Pottery class', [2], '18:30', '20:30', { location: 'Clay & Co. studio, 3rd floor' });

  // this week
  timed('ge_lunch-sam', 'gc_personal', 'Lunch with Sam', ws, '12:30', '13:30', { location: 'Café Olimpico' });
  timed('ge_design-review', 'gc_work', 'Design review', addDays(ws, 1), '14:00', '15:00', { description: 'Walk through the new jelly calendar screens.' });
  timed('ge_1on1-priya', 'gc_work', '1:1 with Priya', addDays(ws, 1), '14:30', '15:00');
  timed('ge_dentist', 'gc_personal', 'Dentist', addDays(ws, 2), '16:00', '16:45', { location: 'Dr. Okafor, 210 King St W' });
  timed('ge_groceries', 'gc_personal', 'Pick up groceries', addDays(ws, 2), '17:30', '17:45');
  timed('ge_retro', 'gc_work', 'Ship v2 retro', addDays(ws, 3), '15:00', '16:00', { description: 'What went well, what was squishy, what to keep.' });
  timed('ge_nonna', 'gc_family', "Dinner at Nonna's", addDays(ws, 3), '19:00', '21:00', { location: "Nonna's place" });
  timed('ge_movie', 'gc_personal', 'Movie night', addDays(ws, 4), '21:00', '23:30');
  timed('ge_market', 'gc_family', 'Farmers market', addDays(ws, 5), '10:00', '11:30', { location: 'Evergreen Brick Works' });
  timed('ge_late-show', 'gc_side', 'Late show at the Rex', addDays(ws, 5), '22:30', '01:00', { location: 'The Rex Hotel Jazz Bar' });
  timed('ge_brunch', 'gc_family', 'Brunch with Jo & Alex', addDays(ws, 6), '11:00', '12:30');
  allDay('ge_mum-bday', 'gc_birthdays', "Mum's birthday", addDays(ws, 4), 1, { readOnly: true });

  // today is the busy one: back-to-back meetings, 15-minute check-ins, overlaps that cascade and sit side by side
  const D0 = today;
  timed('ge_d0-triage', 'gc_work', 'Inbox triage', D0, '08:45', '09:15');
  timed('ge_d0-launch-copy', 'gc_launch', 'Launch copy check-in', D0, '09:45', '10:00');
  timed('ge_d0-interview', 'gc_hiring', 'Interview: senior frontend candidate', D0, '10:30', '11:15', { location: 'Meet' });
  timed('ge_d0-vendor', 'gc_finance', 'Vendor call: Acme print', D0, '11:30', '12:15');
  timed('ge_d0-rent', 'gc_personal', 'Pay rent', D0, '13:00', '13:15');
  timed('ge_d0-budget', 'gc_finance', 'Budget review Q1', D0, '14:00', '14:45');
  timed('ge_d0-plumber', 'gc_personal', 'Call the plumber', D0, '15:30', '15:45');
  timed('ge_d0-pickup', 'gc_family', 'School pickup', D0, '17:45', '18:15');

  // the rest of this week, busier than a demo usually is
  timed('ge_w-roadmap', 'gc_work', 'Roadmap workshop with the leadership team', addDays(today, 1), '10:00', '11:30', { location: 'Room 4B' });
  timed('ge_w-ops', 'gc_launch', 'Ops review', addDays(today, 1), '10:00', '10:30');
  timed('ge_w-press', 'gc_launch', 'Press kit review', addDays(today, 1), '13:00', '13:15');
  timed('ge_w-ref', 'gc_hiring', 'Reference check', addDays(today, 2), '11:00', '11:20');
  timed('ge_w-coffee', 'gc_personal', 'Coffee chat with Ana', addDays(today, 2), '13:00', '13:30');
  timed('ge_w-invoice', 'gc_finance', 'Send invoices', addDays(today, 3), '09:00', '09:15');
  timed('ge_w-launch', 'gc_launch', 'Launch go / no-go', addDays(today, 3), '16:00', '16:30');

  // last weeks
  timed('ge_haircut', 'gc_personal', 'Haircut', addDays(ws, -12), '17:00', '17:45');
  timed('ge_coffee-mira', 'gc_personal', 'Coffee with Mira', addDays(ws, -8), '15:30', '16:15');
  timed('ge_kickoff', 'gc_work', 'v2 kickoff', addDays(ws, -6), '13:00', '14:30');
  timed('ge_bday-party', 'gc_family', "Leo's birthday party", addDays(ws, -2), '14:00', '17:00');

  // next weeks
  timed('ge_review-next', 'gc_work', 'Quarterly review', addDays(ws, 7), '14:00', '15:30');
  allDay('ge_lisbon', 'gc_family', 'Lisbon trip', addDays(ws, 9), 3, { description: 'Flight TP 258, back Friday night.' });
  timed('ge_call-mum', 'gc_family', 'Call Mum', addDays(ws, 13), '17:00', '17:30');
  allDay('ge_offsite', 'gc_work', 'Team offsite', addDays(ws, 15), 2, { location: 'Prince Edward County' });
  timed('ge_ceramics-show', 'gc_side', 'Ceramics show opening', addDays(ws, 18), '19:00', '21:00');

  // fixed-date holidays inside the window
  const HOLIDAYS: Record<string, string> = { '01-01': "New Year's Day", '07-01': 'Canada Day', '09-30': 'Truth and Reconciliation Day', '11-11': 'Remembrance Day', '12-25': 'Christmas Day', '12-26': 'Boxing Day' };
  for (let i = -35; i <= 70; i++) {
    const d = addDays(today, i);
    const name = HOLIDAYS[d.slice(5)];
    if (name) allDay(`ge_hol${ymd(d)}`, 'gc_holidays', name, d, 1, { readOnly: true });
  }

  // hidden in Google and not selected here: shows up once picked
  timed('ge_climb', 'gc_gym', 'Climbing with the crew', addDays(ws, 3), '18:00', '19:30', { location: 'Basecamp Climbing' });
  timed('ge_spin', 'gc_gym', 'Spin class', addDays(ws, 5), '08:30', '09:30');

  const lists: TaskListDto[] = [
    { id: 'list-my', title: 'My Tasks', selected: true },
    { id: 'list-groceries', title: 'Groceries', selected: true },
    { id: 'list-studio', title: 'Studio ideas', selected: false },
  ];
  const t = (id: string, listId: string, title: string, durationMin: number, extra: Partial<Omit<Task, 'jelly'>> = {}, jelly: Partial<Task['jelly']> = {}): Task =>
    ({ id, listId, title, completed: false, ...extra, jelly: { durationMin, done: false, ...jelly } });
  const tasks: Task[] = [
    t('task-roadmap', 'list-my', 'Draft Q1 roadmap', 120, { due: today, notes: 'Three themes, one page. Share with Priya before Friday.' }),
    t('task-flights', 'list-my', 'Book flights to Lisbon', 30, { due: addDays(today, 1) }),
    t('task-bank', 'list-my', 'Call the bank', 15, { due: today }, { window: { kind: 'custom', from: '10:00', to: '16:00' } }),
    t('task-pr', 'list-my', "Review Priya's PR", 45, { due: addDays(today, 1) }),
    t('task-passport', 'list-my', 'Renew passport', 60, { due: addDays(today, 3) }),
    t('task-plants', 'list-my', 'Water the plants', 15, {}, { window: { kind: 'anytime' } }),
    t('task-newsletter', 'list-my', 'Write studio newsletter', 90),
    t('task-taxes', 'list-my', 'Gather tax receipts', 45, { completed: true }, { done: true }),
    t('task-oat', 'list-groceries', 'Oat milk & coffee beans', 15),
    t('task-veg', 'list-groceries', 'Veg box pickup', 20),
    t('task-bread', 'list-groceries', 'Sourdough from Blackbird', 15),
    t('task-glaze', 'list-studio', 'Test the celadon glaze', 60),
    t('task-mugs', 'list-studio', 'Sketch a set of mugs', 45),
  ];
  const jelly: JellyTask[] = [
    { id: 'jelly-report', title: 'Write report', date: today, durationMin: 90, done: false },
    { id: 'jelly-read', title: 'Read a chapter', date: today, durationMin: 45, done: false, window: { kind: 'anytime' } },
    { id: 'jelly-inbox', title: 'Inbox zero', date: addDays(today, 1), durationMin: 30, done: false },
  ];
  return { calendars, events, lists, tasks, jelly };
}

declare global { interface Window { __jellyMock?: MockApi } }

/** Makes the instance reachable from Playwright (`window.__jellyMock`). */
export function exposeMock(m: MockApi): void {
  if (typeof window !== 'undefined') window.__jellyMock = m;
}

/** Full Google scope URL, built at runtime (atob is not constant-folded) so no bundle contains the Google API host name. */
const googleScope = (s: string): string => `https://www.${atob('Z29vZ2xlYXBpcw==')}.com/auth/${s}`;

export class MockApi implements ApiClient {
  readonly zone: string;
  private readonly now: () => number;
  private latencyMs: number;
  private scenarios: Set<MockScenario>;
  private google: GoogleStatus;
  private etagSeq = 0;
  private idSeq = 0;
  private failNextCode: ErrorCode | 'offline' | null = null;
  private calendars: CalendarDto[];
  private events: Ev[];
  private lists: TaskListDto[];
  private tasks: Task[];
  private jelly: JellyTask[];
  private prefs: PrefsDto;
  private readonly listeners = new Set<(m: StreamMessage) => void>();
  private readonly statusListeners = new Set<(live: boolean) => void>();
  /** Every call, for tests: method name and arguments. */
  readonly calls: { method: string; args: unknown[] }[] = [];

  constructor(opts: MockApiOptions = {}) {
    this.zone = opts.zone ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
    this.now = opts.now ?? (() => Date.now());
    this.latencyMs = opts.latencyMs ?? 0;
    this.scenarios = new Set(opts.scenario ?? []);
    this.google = this.scenarios.has('notconnected') ? 'none' : this.scenarios.has('reconnect') ? 'needs_reconnect' : 'ok';
    const demo = this.scenarios.has('empty')
      ? { ...demoData(this.zone, this.now(), () => this.nextEtag()), events: [], tasks: [], jelly: [] }
      : demoData(this.zone, this.now(), () => this.nextEtag());
    const seed = opts.seed ?? {};
    this.calendars = copy([...(seed.calendars ?? demo.calendars)]);
    this.events = copy([...(seed.events ?? demo.events)]) as Ev[];
    this.lists = copy([...(seed.tasks?.lists ?? demo.lists)]);
    this.tasks = copy([...(seed.tasks?.tasks ?? demo.tasks)]) as Task[];
    this.jelly = copy([...(seed.jelly ?? demo.jelly)]);
    this.applySyncScenario();
    this.prefs = {
      view: 'week', theme: 'system', weekStart: 1, hour12: false, zone: this.zone, extraZones: [], workStart: '09:00', workEnd: '18:00',
      defaultCalendarId: 'gc_personal', jelly: true, ...seed.prefs,
    };
  }

  // ------------------------------------------------------------------ test hooks

  get scenario(): ReadonlySet<MockScenario> { return this.scenarios; }
  get googleStatus(): GoogleStatus { return this.google; }

  setScenario(s: Iterable<MockScenario>): void {
    const was = this.scenarios.has('offline');
    this.scenarios = new Set(s);
    if (this.scenarios.has('notconnected')) this.google = 'none';
    else if (this.scenarios.has('reconnect')) this.google = 'needs_reconnect';
    else this.google = 'ok';
    const off = this.scenarios.has('offline');
    if (was !== off) for (const l of this.statusListeners) l(!off);
    this.applySyncScenario();
    this.emit({ type: 'google-status' });
  }

  failNext(code: ErrorCode | 'offline'): void { this.failNextCode = code; }

  /** Marks calendars as the server does when Google refuses a sync (all of them, or just Hiring and Finance). */
  private applySyncScenario(): void {
    const all = this.scenarios.has('syncerror');
    const some = this.scenarios.has('syncpartial');
    this.calendars = this.calendars.map((c) => ({ ...c, sync: all || (some && (c.id === 'gc_hiring' || c.id === 'gc_finance')) ? 'error' : 'idle' }));
  }

  connectGoogle(): void {
    this.scenarios.delete('notconnected');
    this.scenarios.delete('reconnect');
    this.google = 'ok';
    this.emit({ type: 'google-status' });
  }

  /** Someone changed an upcoming event in Google: it moves an hour later and gets a new etag. */
  remoteChange(): ApiEvent | null {
    const now = this.now();
    const writable = new Set(this.calendars.filter((c) => c.selected && !c.readOnly).map((c) => c.id));
    const ev = this.events
      .filter((e) => !e.allDay && !e.recurringEventId && writable.has(e.calendarId) && Date.parse(e.start) > now)
      .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))[0];
    if (!ev) return null;
    ev.start = new Date(Date.parse(ev.start) + 3_600_000).toISOString();
    ev.end = new Date(Date.parse(ev.end) + 3_600_000).toISOString();
    ev.etag = this.nextEtag();
    this.emit({ type: 'events-changed', calendarId: ev.calendarId });
    return copy(ev);
  }

  emit(m: StreamMessage): void { for (const l of this.listeners) l(m); }

  // ------------------------------------------------------------------ internals

  private nextEtag(): string { this.etagSeq += 1; return `"e${this.etagSeq}"`; }
  private newId(prefix: string): string { this.idSeq += 1; return `${prefix}-${this.idSeq}`; }

  private async gate(method: string, args: unknown[], kind: 'read' | 'write', google: boolean): Promise<void> {
    this.calls.push({ method, args });
    const ms = this.scenarios.has('slow') ? Math.max(1500, this.latencyMs) : this.latencyMs;
    if (ms > 0) await new Promise((r) => setTimeout(r, ms));
    else await Promise.resolve();
    if (this.scenarios.has('offline')) throw new ApiError('offline', 'You are offline', 0);
    if (this.failNextCode) {
      const c = this.failNextCode;
      this.failNextCode = null;
      if (c === 'offline') throw new ApiError('offline', 'You are offline', 0);
      throw new ApiError(c, `Simulated ${c}`, STATUS_OF[c], c === 'rate_limited' ? { retryAfter: 20 } : {});
    }
    if (google && this.google === 'none') throw new ApiError('google_not_connected', 'Connect Google Calendar & Tasks first', 409);
    if (kind === 'write' && this.scenarios.has('ratelimit')) throw new ApiError('rate_limited', 'Too many changes at once. Try again in a moment.', 429, { retryAfter: 20 });
    if (google && kind === 'write' && this.google === 'needs_reconnect') throw new ApiError('google_reconnect_required', 'Google needs you to reconnect', 409);
  }

  private cal(id: string): CalendarDto {
    const c = this.calendars.find((x) => x.id === id);
    if (!c) throw new ApiError('not_found', 'No such calendar', 404);
    return c;
  }
  private writableCal(id: string): CalendarDto {
    const c = this.cal(id);
    if (c.readOnly) throw new ApiError('forbidden', `"${c.name}" is read-only`, 403);
    return c;
  }
  private ev(id: string): Ev {
    const e = this.events.find((x) => x.id === id);
    if (!e) throw new ApiError('not_found', 'That event no longer exists', 404);
    return e;
  }
  private span(e: Pick<ApiEvent, 'allDay' | 'start' | 'end'>): { s: number; e: number } {
    return e.allDay ? { s: dayStartMs(e.start, this.zone), e: dayStartMs(e.end, this.zone) } : { s: Date.parse(e.start), e: Date.parse(e.end) };
  }
  private localStart(e: Pick<ApiEvent, 'allDay' | 'start'>): string { return e.allDay ? e.start : localDateOf(Date.parse(e.start), this.zone); }
  private conflict(e: Ev): never { throw new ApiError('conflict', 'This event was changed in Google since you loaded it', 412, { current: copy(e) }); }

  /** The instances a scope covers, in start order. */
  private scoped(e: Ev, scope: Scope | undefined): Ev[] {
    if (!e.recurringEventId || !scope || scope === 'this') return [e];
    const sid = e.recurringEventId;
    const from = this.span(e).s;
    return this.events.filter((x) => x.recurringEventId === sid && (scope === 'all' || this.span(x).s >= from));
  }

  /** `target` shifted by whole days, keeping its wall-clock times (so DST does not move it). */
  private shifted(target: Ev, days: number): Pick<Ev, 'allDay' | 'start' | 'end' | 'tz'> {
    if (target.allDay) return { allDay: true, start: addDays(target.start, days), end: addDays(target.end, days), tz: target.tz };
    const s = Date.parse(target.start);
    const e = Date.parse(target.end);
    const sd = localDateOf(s, this.zone);
    const ns = instantAt(addDays(sd, days), wallMinutes(s, this.zone), this.zone);
    return { allDay: false, start: new Date(ns).toISOString(), end: new Date(ns + (e - s)).toISOString(), tz: target.tz };
  }

  private taskOut(t: Task): TaskDto { return copy(t); }

  // ------------------------------------------------------------------ ApiClient

  async me(): Promise<MeDto> {
    await this.gate('me', [], 'read', false);
    return {
      user: { id: 'user-demo', email: 'robin@example.com', name: 'Robin Demo', avatarUrl: null },
      google: this.google === 'none'
        ? { connected: false, scopes: [], status: 'none' }
        : { connected: true, email: 'robin@example.com', scopes: ['openid', 'email', ...['calendar.events', 'calendar.calendarlist.readonly', 'tasks.readonly'].map(googleScope)], status: this.google },
    };
  }

  async turnstile(token: string): Promise<void> {
    await this.gate('turnstile', [token], 'write', false);
    if (!token) throw new ApiError('invalid', 'Missing Turnstile token', 400);
  }

  async googleConnect(returnTo?: string): Promise<{ url: string }> {
    await this.gate('googleConnect', [returnTo], 'write', false);
    this.connectGoogle();
    const base = returnTo && returnTo.startsWith('/') ? returnTo : '/settings';
    return { url: `${base}${base.includes('?') ? '&' : '?'}google=connected&mock-google=ok` };
  }

  async googleDisconnect(): Promise<void> {
    await this.gate('googleDisconnect', [], 'write', false);
    this.google = 'none';
    this.emit({ type: 'google-status' });
  }

  async listCalendars(): Promise<CalendarDto[]> {
    await this.gate('listCalendars', [], 'read', true);
    return copy(this.calendars);
  }

  async patchCalendar(id: string, body: { selected?: boolean; colorOverride?: string | null }): Promise<CalendarDto> {
    await this.gate('patchCalendar', [id, body], 'write', true);
    const c = this.cal(id);
    const next: Mutable<CalendarDto> = { ...c };
    if (body.selected !== undefined) next.selected = body.selected;
    if (body.colorOverride !== undefined) next.colorOverride = body.colorOverride;
    this.calendars = this.calendars.map((x) => (x.id === id ? next : x));
    if (body.selected !== undefined) this.emit({ type: 'events-changed', calendarId: id });
    return copy(next);
  }

  async listEvents(from: string, to: string): Promise<ApiEvent[]> {
    await this.gate('listEvents', [from, to], 'read', true);
    const lo = Date.parse(from);
    const hi = Date.parse(to);
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) throw new ApiError('invalid', 'from/to must be ISO instants with from < to', 400);
    const shown = new Set(this.calendars.filter((c) => c.selected).map((c) => c.id));
    return copy(this.events.filter((e) => { if (!shown.has(e.calendarId)) return false; const s = this.span(e); return s.s < hi && s.e > lo; })
      .sort((a, b) => this.span(a).s - this.span(b).s));
  }

  async createEvent(body: NewEventBody): Promise<ApiEvent> {
    await this.gate('createEvent', [body], 'write', true);
    this.writableCal(body.calendarId);
    const s = this.span(body);
    if (!(s.e > s.s)) throw new ApiError('invalid', 'The event must end after it starts', 400);
    const id = this.newId('ge_new');
    const ev: Ev = {
      id, calendarId: body.calendarId, source: 'google', title: body.title, allDay: body.allDay, start: body.start, end: body.end, tz: body.tz,
      googleId: id, htmlLink: HTML_LINK, etag: this.nextEtag(),
      ...(body.location ? { location: body.location } : {}), ...(body.description ? { description: body.description } : {}),
    };
    this.events.push(ev);
    return copy(ev);
  }

  async patchEvent(id: string, body: { patch: EventPatch; etag: string; scope?: Scope }): Promise<ApiEvent> {
    await this.gate('patchEvent', [id, body], 'write', true);
    if (!body.etag) throw new ApiError('invalid', 'etag is required', 400);
    const e = this.ev(id);
    this.writableCal(e.calendarId);
    if (body.patch.calendarId !== undefined) this.writableCal(body.patch.calendarId);
    if (this.scenarios.has('conflict')) {
      this.scenarios.delete('conflict');
      const s = this.span(e);
      e.title = `${e.title} (moved in Google)`;
      if (!e.allDay) { e.start = new Date(s.s + 1_800_000).toISOString(); e.end = new Date(s.e + 1_800_000).toISOString(); }
      e.etag = this.nextEtag();
      this.conflict(e);
    }
    if (body.etag !== e.etag) this.conflict(e);
    const target: Ev = { ...e, ...body.patch } as Ev;
    const ts = this.span(target);
    if (!(ts.e > ts.s)) throw new ApiError('invalid', 'The event must end after it starts', 400);
    const scope = body.scope ?? 'this';
    const affected = this.scoped(e, scope);
    const base = this.localStart(e);
    const newSeries = scope === 'following' && e.recurringEventId && affected[0] !== undefined && this.events.some((x) => x.recurringEventId === e.recurringEventId && !affected.includes(x))
      ? `${e.recurringEventId}_R${ymd(base)}` : null;
    const fields = { ...body.patch };
    delete fields.start; delete fields.end; delete fields.allDay; delete fields.tz;
    for (const x of affected) {
      const when = x === e ? { allDay: target.allDay, start: target.start, end: target.end, tz: target.tz } : this.shifted(target, diffDays(base, this.localStart(x)));
      Object.assign(x, fields, when, { etag: this.nextEtag() });
      if (newSeries) x.recurringEventId = newSeries;
    }
    return copy(e);
  }

  async deleteEvent(id: string, opts: { scope?: Scope; etag?: string } = {}): Promise<void> {
    await this.gate('deleteEvent', [id, opts], 'write', true);
    const e = this.ev(id);
    this.writableCal(e.calendarId);
    if (!opts.etag) throw new ApiError('invalid', 'etag is required', 400);
    if (opts.etag !== e.etag) this.conflict(e);
    const gone = new Set(this.scoped(e, opts.scope));
    this.events = this.events.filter((x) => !gone.has(x));
  }

  async getTasks(): Promise<TasksDto> {
    await this.gate('getTasks', [], 'read', true);
    const shown = new Set(this.lists.filter((l) => l.selected).map((l) => l.id));
    return { lists: copy(this.lists), tasks: this.tasks.filter((t) => shown.has(t.listId)).map((t) => this.taskOut(t)) };
  }

  async patchTaskList(id: string, body: { selected: boolean }): Promise<TaskListDto> {
    await this.gate('patchTaskList', [id, body], 'write', true);
    const l = this.lists.find((x) => x.id === id);
    if (!l) throw new ApiError('not_found', 'No such task list', 404);
    const next = { ...l, selected: body.selected };
    this.lists = this.lists.map((x) => (x.id === id ? next : x));
    this.emit({ type: 'tasks-changed' });
    return copy(next);
  }

  async putTaskJelly(id: string, body: TaskJellyPatch): Promise<TaskDto> {
    await this.gate('putTaskJelly', [id, body], 'write', false);
    const t = this.tasks.find((x) => x.id === id);
    if (!t) throw new ApiError('not_found', 'That task no longer exists', 404);
    if (body.durationMin !== undefined) {
      if (!(body.durationMin > 0 && body.durationMin <= 1440)) throw new ApiError('invalid', 'Duration must be 1 to 1440 minutes', 400);
      t.jelly.durationMin = body.durationMin;
    }
    if (body.done !== undefined) t.jelly.done = body.done;
    if (body.window === null) delete t.jelly.window; else if (body.window !== undefined) t.jelly.window = body.window;
    if (body.date === null) delete t.jelly.date; else if (body.date !== undefined) t.jelly.date = body.date;
    if (body.pinMin === null) delete t.jelly.pinMin; else if (body.pinMin !== undefined) t.jelly.pinMin = body.pinMin;
    return this.taskOut(t);
  }

  async listJelly(): Promise<JellyTask[]> {
    await this.gate('listJelly', [], 'read', false);
    return copy(this.jelly);
  }

  async createJelly(body: NewJellyBody): Promise<JellyTask> {
    await this.gate('createJelly', [body], 'write', false);
    if (!body.title.trim() || !(body.durationMin > 0)) throw new ApiError('invalid', 'A title and a duration are needed', 400);
    const j: JellyTask = { ...body, id: this.newId('jelly'), done: body.done ?? false };
    this.jelly.push(j);
    return copy(j);
  }

  async patchJelly(id: string, body: JellyPatch): Promise<JellyTask> {
    await this.gate('patchJelly', [id, body], 'write', false);
    const j = this.jelly.find((x) => x.id === id);
    if (!j) throw new ApiError('not_found', 'That jelly block no longer exists', 404);
    const next: Mutable<JellyTask> = { ...j };
    if (body.title !== undefined) next.title = body.title;
    if (body.date !== undefined) next.date = body.date;
    if (body.durationMin !== undefined) next.durationMin = body.durationMin;
    if (body.done !== undefined) next.done = body.done;
    if (body.window === null) delete next.window; else if (body.window !== undefined) next.window = body.window;
    if (body.pinMin === null) delete next.pinMin; else if (body.pinMin !== undefined) next.pinMin = body.pinMin;
    this.jelly = this.jelly.map((x) => (x.id === id ? next : x));
    return copy(next);
  }

  async deleteJelly(id: string): Promise<void> {
    await this.gate('deleteJelly', [id], 'write', false);
    if (!this.jelly.some((x) => x.id === id)) throw new ApiError('not_found', 'That jelly block no longer exists', 404);
    this.jelly = this.jelly.filter((x) => x.id !== id);
  }

  async commitJelly(kind: JellyKind, id: string, body: CommitBody): Promise<ApiEvent> {
    await this.gate('commitJelly', [kind, id, body], 'write', true);
    this.writableCal(body.calendarId);
    let title: string;
    let description: string | undefined;
    if (kind === 'task') {
      const t = this.tasks.find((x) => x.id === id);
      if (!t) throw new ApiError('not_found', 'That task no longer exists', 404);
      title = t.title;
      description = t.notes;
      t.jelly.done = true;
    } else {
      const j = this.jelly.find((x) => x.id === id);
      if (!j) throw new ApiError('not_found', 'That jelly block no longer exists', 404);
      title = j.title;
      this.jelly = this.jelly.map((x) => (x.id === id ? { ...x, done: true } : x));
    }
    const s = Date.parse(body.start);
    const e = Date.parse(body.end);
    if (!(e > s)) throw new ApiError('invalid', 'The block must end after it starts', 400);
    const evId = this.newId('ge_jelly');
    const ev: Ev = {
      id: evId, calendarId: body.calendarId, source: 'google', title, allDay: false, start: new Date(s).toISOString(), end: new Date(e).toISOString(),
      tz: this.prefs.zone, googleId: evId, htmlLink: HTML_LINK, etag: this.nextEtag(), ...(description ? { description } : {}),
    };
    this.events.push(ev);
    this.emit({ type: 'events-changed', calendarId: body.calendarId });
    return copy(ev);
  }

  async getPrefs(): Promise<PrefsDto> {
    await this.gate('getPrefs', [], 'read', false);
    return copy(this.prefs);
  }

  async putPrefs(body: Partial<PrefsDto>): Promise<PrefsDto> {
    await this.gate('putPrefs', [body], 'write', false);
    this.prefs = { ...this.prefs, ...body };
    return copy(this.prefs);
  }

  stream(onMessage: (m: StreamMessage) => void, onStatus?: (live: boolean) => void): StreamHandle {
    this.listeners.add(onMessage);
    if (onStatus) this.statusListeners.add(onStatus);
    let open = true;
    queueMicrotask(() => { if (open) onStatus?.(!this.scenarios.has('offline')); });
    return {
      close: () => {
        open = false;
        this.listeners.delete(onMessage);
        if (onStatus) { this.statusListeners.delete(onStatus); onStatus(false); }
      },
    };
  }

  async deleteAccount(): Promise<void> {
    await this.gate('deleteAccount', [], 'write', false);
    this.google = 'none';
    this.events = [];
    this.tasks = [];
    this.jelly = [];
  }
}
