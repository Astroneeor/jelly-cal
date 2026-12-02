/**
 * Event reads (from the mirror, through RLS) and writes (Google first, with the etag as If-Match, then the mirror).
 * A 412 from Google becomes a `conflict` error carrying the event as it is now. Recurring edits follow
 * src/cal/series.ts semantics through Google's own model, as v1 did (src/cal/google/sync.ts):
 *   this       patch / delete the instance id (Google records the exception)
 *   all        the master gets the same change (shiftMaster) / the master is deleted
 *   following  the master's RRULE ends just before this instance and a new series starts here (splitRecurrence)
 */
import { localDateOf } from '../../../src/cal/dates';
import { shiftMaster, splitRecurrence } from '../../../src/cal/google/series';
import type { CalEvent, RecurrenceRule } from '../../../src/cal/model';
import { formatRRule } from '../../../src/cal/recurrence';
import type { AuthCtx, CalendarRow, EventRow, Store } from '../db/types';
import type { GoogleApi } from '../google/client';
import type { GoogleConnections } from '../google/connection';
import { calEventFromGoogle, eventDto, eventRowFromGoogle, googleBody, parseCalendarApiId, parseEventApiId, type EventDto } from '../google/mapping';
import { GoogleError, type GEvent } from '../google/types';
import { ApiError, invalid, notFound } from '../http/errors';
import type { CalendarSync } from '../sync/calendar';

export type Scope = 'this' | 'following' | 'all';

export interface EventFields {
  readonly title: string;
  readonly allDay: boolean;
  readonly start: string;
  readonly end: string;
  readonly tz: string;
  readonly location?: string;
  readonly description?: string;
}
export type EventPatch = Partial<EventFields> & { readonly calendarId?: string };

export function toApiError(e: unknown): ApiError {
  if (e instanceof ApiError) return e;
  if (e instanceof GoogleError) {
    switch (e.kind) {
      case 'not_found': case 'gone': return notFound('That event no longer exists in Google Calendar.');
      case 'forbidden': return new ApiError('forbidden', 'Google Calendar does not allow that change.');
      case 'rate': return new ApiError('rate_limited', 'Google is rate limiting requests. Try again in a minute.', { retryAfterSec: 60 });
      case 'bad_request': return invalid('Google Calendar rejected the change.');
      case 'precondition': return new ApiError('conflict', 'The event changed in Google Calendar.');
      default: return new ApiError('upstream', 'Google Calendar is not reachable right now.');
    }
  }
  return new ApiError('upstream', 'Unexpected error talking to Google.');
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isZone = (tz: string) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } };

/** Checks a complete set of fields (after a patch is merged). */
export function checkFields(f: EventFields): void {
  if (f.title.length > 1024) throw invalid('Title is too long.');
  if (!isZone(f.tz)) throw invalid('Unknown time zone.');
  if (f.allDay) {
    if (!DATE.test(f.start) || !DATE.test(f.end)) throw invalid('All-day events take dates (YYYY-MM-DD).');
    if (f.end <= f.start) throw invalid('An all-day event ends after it starts (end is exclusive).');
  } else {
    const s = Date.parse(f.start);
    const e = Date.parse(f.end);
    if (DATE.test(f.start) || Number.isNaN(s) || Number.isNaN(e)) throw invalid('Timed events take ISO instants.');
    if (e < s) throw invalid('An event cannot end before it starts.');
  }
}

const fieldsOf = (r: EventRow): EventFields => ({
  title: r.title, allDay: r.allDay, start: (r.allDay ? r.startDate : r.startAt) ?? '', end: (r.allDay ? r.endDate : r.endAt) ?? '', tz: r.tz,
  ...(r.location ? { location: r.location } : {}), ...(r.description ? { description: r.description } : {}),
});

/** Google patch body with only what changed; times always travel together. */
function patchBody(merged: EventFields, patch: EventPatch): GEvent {
  const timeChanged = patch.allDay !== undefined || patch.start !== undefined || patch.end !== undefined || patch.tz !== undefined;
  return googleBody({
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(patch.location !== undefined ? { location: patch.location } : {}),
    ...(patch.description !== undefined ? { description: patch.description } : {}),
    ...(timeChanged ? { allDay: merged.allDay, start: merged.start, end: merged.end, tz: merged.tz } : {}),
  }, true);
}

const writable = (c: CalendarRow) => c.accessRole === 'owner' || c.accessRole === 'writer';
const startMsOf = (e: { allDay: boolean; start: string }) => (e.allDay ? Date.parse(`${e.start}T00:00:00Z`) : Date.parse(e.start));

export interface EventsDeps {
  readonly store: Store;
  readonly conns: GoogleConnections;
  readonly calendars: CalendarSync;
}

export class EventsService {
  constructor(private readonly d: EventsDeps) {}

  async list(auth: AuthCtx, from: string, to: string): Promise<EventDto[]> {
    return this.d.store.user(auth, async (tx) => {
      const cals = new Map((await tx.calendars()).map((c) => [c.googleId, c]));
      return (await tx.events(from, to)).map((e) => eventDto(e, cals.get(e.calendarId)));
    });
  }

  private async calendar(auth: AuthCtx, googleCalId: string, needWrite: boolean): Promise<CalendarRow> {
    const cal = (await this.d.store.user(auth, (tx) => tx.calendars())).find((c) => c.googleId === googleCalId);
    if (!cal) throw notFound('Unknown calendar.');
    if (needWrite && !writable(cal)) throw new ApiError('forbidden', 'This calendar is read-only.');
    return cal;
  }

  private async api(owner: string): Promise<GoogleApi> {
    const st = await this.d.conns.status(owner);
    if (st.status === 'none') throw new ApiError('google_not_connected', 'Google is not connected.');
    if (st.status === 'needs_reconnect') throw new ApiError('google_reconnect_required', 'Google needs to be reconnected.');
    return this.d.conns.api(owner);
  }

  private async saveRow(owner: string, cal: CalendarRow, g: GEvent): Promise<EventDto> {
    const row = eventRowFromGoogle(owner, cal.googleId, g, cal.timeZone);
    if (!row) throw new ApiError('upstream', 'Google returned an event this app cannot read.');
    await this.d.store.server((tx) => tx.upsertEvents(owner, [row]));
    return eventDto(row, cal);
  }

  /** Builds the `conflict` error with the current event (or not_found when it was deleted meanwhile). */
  private async conflict(owner: string, api: GoogleApi, cal: CalendarRow, eventId: string, current?: GEvent): Promise<ApiError> {
    try {
      const g = current ?? (await api.getEvent(cal.googleId, eventId));
      const row = eventRowFromGoogle(owner, cal.googleId, g, cal.timeZone);
      if (!row) {
        await this.d.store.server((tx) => tx.deleteEvents(owner, cal.googleId, [eventId]));
        return notFound('The event was deleted in Google Calendar.');
      }
      await this.d.store.server((tx) => tx.upsertEvents(owner, [row]));
      return new ApiError('conflict', 'The event changed in Google Calendar. Review the current version.', { current: eventDto(row, cal) });
    } catch (e) {
      if (e instanceof GoogleError && (e.kind === 'not_found' || e.kind === 'gone')) {
        await this.d.store.server((tx) => tx.deleteEvents(owner, cal.googleId, [eventId]));
        return notFound('The event was deleted in Google Calendar.');
      }
      return toApiError(e);
    }
  }

  async create(auth: AuthCtx, input: EventFields & { calendarId: string; recurrence?: RecurrenceRule }): Promise<EventDto> {
    checkFields(input);
    const calId = parseCalendarApiId(input.calendarId);
    if (!calId) throw invalid('Unknown calendar.');
    const cal = await this.calendar(auth, calId, true);
    const api = await this.api(auth.userId);
    const body = googleBody(input, false);
    if (input.recurrence) body.recurrence = [formatRRule(input.recurrence)];
    let g: GEvent;
    try { g = await api.insertEvent(calId, body); } catch (e) { throw toApiError(e); }
    if (g.recurrence?.length && g.id) {
      const rows = await this.d.calendars.refreshSeries(auth.userId, calId, g.id, cal.timeZone);
      const first = rows.sort((a, b) => Date.parse(a.rangeStart) - Date.parse(b.rangeStart))[0];
      if (first) return eventDto(first, cal);
    }
    return this.saveRow(auth.userId, cal, g);
  }

  async update(auth: AuthCtx, id: string, patch: EventPatch, etag: string, scopeIn: Scope | undefined): Promise<EventDto> {
    const owner = auth.userId;
    const ref = parseEventApiId(id);
    if (!ref) throw notFound();
    let cal = await this.calendar(auth, ref.calendarId, true);
    let row = await this.d.store.user(auth, (tx) => tx.event(ref.calendarId, ref.eventId));
    if (!row) throw notFound();
    const api = await this.api(owner);
    const { calendarId: destApiId, ...fieldPatch } = patch;
    const merged: EventFields = { ...fieldsOf(row), ...fieldPatch };
    checkFields(merged);

    // Moving to another calendar (events.move keeps the id; a series moves as a whole, as in v1).
    const dest = destApiId === undefined ? cal.googleId : parseCalendarApiId(destApiId);
    if (!dest) throw invalid('Unknown calendar.');
    if (dest !== cal.googleId) {
      const destCal = await this.calendar(auth, dest, true);
      const now = await this.getOrGone(owner, api, cal, ref.eventId);
      if (now.etag !== etag) throw await this.conflict(owner, api, cal, ref.eventId, now);
      const moveId = row.recurringEventId ?? ref.eventId;
      let moved: GEvent;
      try { moved = await api.moveEvent(cal.googleId, moveId, dest); } catch (e) { throw toApiError(e); }
      await this.d.store.server((tx) => (row!.recurringEventId ? tx.deleteSeries(owner, cal.googleId, moveId) : tx.deleteEvents(owner, cal.googleId, [ref.eventId])));
      if (row.recurringEventId) await this.d.calendars.refreshSeries(owner, dest, moveId, destCal.timeZone);
      else await this.saveRow(owner, destCal, moved);
      cal = destCal;
      row = await this.d.store.server((tx) => tx.event(owner, dest, ref.eventId));
      if (!row) throw notFound('The event moved but is outside the synced range.');
      etag = row.etag ?? '';
      if (Object.keys(fieldPatch).length === 0) return eventDto(row, cal);
    }

    const scope: Scope = row.recurringEventId ? (scopeIn ?? 'this') : 'this';
    if (scope === 'this') {
      let g: GEvent;
      try { g = await api.patchEvent(cal.googleId, ref.eventId, patchBody(merged, fieldPatch), etag); } catch (e) {
        if (e instanceof GoogleError && e.kind === 'precondition') throw await this.conflict(owner, api, cal, ref.eventId);
        throw toApiError(e);
      }
      return this.saveRow(owner, cal, g);
    }

    // Series scopes: the instance must still be the version the user edited.
    const masterId = row.recurringEventId!;
    const inst = await this.getOrGone(owner, api, cal, ref.eventId);
    if (inst.etag !== etag) throw await this.conflict(owner, api, cal, ref.eventId, inst);
    const master = await this.getOrGone(owner, api, cal, masterId);
    const masterEv = calEventFromGoogle(cal.googleId, master, cal.timeZone);
    const original = calEventFromGoogle(cal.googleId, inst, cal.timeZone);
    if (!masterEv || !original) throw new ApiError('upstream', 'Google returned an event this app cannot read.');
    const edited: CalEvent = { ...original, ...merged };
    const first = startMsOf(original) <= startMsOf(masterEv);

    if (scope === 'all' || first) {
      const s = shiftMaster(masterEv, original, edited);
      const body = googleBody({ title: s.title, allDay: s.allDay, start: s.start, end: s.end, tz: s.tz, location: s.location ?? '', description: s.description ?? '' }, true);
      try { await api.patchEvent(cal.googleId, masterId, body, master.etag); } catch (e) {
        if (e instanceof GoogleError && e.kind === 'precondition') throw await this.conflict(owner, api, cal, ref.eventId);
        throw toApiError(e);
      }
      const rows = await this.d.calendars.refreshSeries(owner, cal.googleId, masterId, cal.timeZone);
      return this.pick(rows, edited, cal);
    }

    // following: split the series at this instance.
    const raw = master.recurrence ?? [];
    const cut = { allDay: original.allDay, date: original.allDay ? original.start : localDateOf(Date.parse(original.start), masterEv.tz), startMs: original.allDay ? 0 : Date.parse(original.start) };
    const split = splitRecurrence(masterEv, raw, cut);
    if (!split) throw invalid('This repeating event uses a rule that cannot be split here. Change it in Google Calendar.');
    try { await api.patchEvent(cal.googleId, masterId, { recurrence: split.head }, master.etag); } catch (e) {
      if (e instanceof GoogleError && e.kind === 'precondition') throw await this.conflict(owner, api, cal, ref.eventId);
      throw toApiError(e);
    }
    let created: GEvent;
    try {
      created = await api.insertEvent(cal.googleId, { ...googleBody(merged, false), recurrence: split.tail });
    } catch (e) {
      await api.patchEvent(cal.googleId, masterId, { recurrence: raw }).catch(() => undefined); // best effort: put the series back
      throw toApiError(e);
    }
    await this.d.calendars.refreshSeries(owner, cal.googleId, masterId, cal.timeZone);
    const rows = created.id ? await this.d.calendars.refreshSeries(owner, cal.googleId, created.id, cal.timeZone) : [];
    return this.pick(rows, edited, cal);
  }

  async remove(auth: AuthCtx, id: string, etag: string, scopeIn: Scope | undefined): Promise<void> {
    const owner = auth.userId;
    const ref = parseEventApiId(id);
    if (!ref) throw notFound();
    const cal = await this.calendar(auth, ref.calendarId, true);
    const row = await this.d.store.user(auth, (tx) => tx.event(ref.calendarId, ref.eventId));
    if (!row) throw notFound();
    const api = await this.api(owner);
    const scope: Scope = row.recurringEventId ? (scopeIn ?? 'this') : 'this';

    if (scope === 'this') {
      try { await api.deleteEvent(cal.googleId, ref.eventId, etag); } catch (e) {
        if (e instanceof GoogleError && e.kind === 'precondition') throw await this.conflict(owner, api, cal, ref.eventId);
        if (!(e instanceof GoogleError && (e.kind === 'not_found' || e.kind === 'gone'))) throw toApiError(e);
      }
      await this.d.store.server((tx) => tx.deleteEvents(owner, cal.googleId, [ref.eventId]));
      return;
    }
    const masterId = row.recurringEventId!;
    const inst = await this.getOrGone(owner, api, cal, ref.eventId);
    if (inst.etag !== etag) throw await this.conflict(owner, api, cal, ref.eventId, inst);
    const master = await this.getOrGone(owner, api, cal, masterId);
    const masterEv = calEventFromGoogle(cal.googleId, master, cal.timeZone);
    const original = calEventFromGoogle(cal.googleId, inst, cal.timeZone);
    if (!masterEv || !original) throw new ApiError('upstream', 'Google returned an event this app cannot read.');
    if (scope === 'all' || startMsOf(original) <= startMsOf(masterEv)) {
      try { await api.deleteEvent(cal.googleId, masterId, master.etag); } catch (e) {
        if (e instanceof GoogleError && e.kind === 'precondition') throw await this.conflict(owner, api, cal, ref.eventId);
        if (!(e instanceof GoogleError && (e.kind === 'not_found' || e.kind === 'gone'))) throw toApiError(e);
      }
      await this.d.store.server((tx) => tx.deleteSeries(owner, cal.googleId, masterId));
      return;
    }
    const cut = { allDay: original.allDay, date: original.allDay ? original.start : localDateOf(Date.parse(original.start), masterEv.tz), startMs: original.allDay ? 0 : Date.parse(original.start) };
    const split = splitRecurrence(masterEv, master.recurrence ?? [], cut);
    if (!split) throw invalid('This repeating event uses a rule that cannot be split here. Change it in Google Calendar.');
    try { await api.patchEvent(cal.googleId, masterId, { recurrence: split.head }, master.etag); } catch (e) {
      if (e instanceof GoogleError && e.kind === 'precondition') throw await this.conflict(owner, api, cal, ref.eventId);
      throw toApiError(e);
    }
    await this.d.calendars.refreshSeries(owner, cal.googleId, masterId, cal.timeZone);
  }

  private async getOrGone(owner: string, api: GoogleApi, cal: CalendarRow, eventId: string): Promise<GEvent> {
    try {
      const g = await api.getEvent(cal.googleId, eventId);
      if (g.status === 'cancelled') throw new GoogleError('gone', 410, 'cancelled');
      return g;
    } catch (e) {
      if (e instanceof GoogleError && (e.kind === 'not_found' || e.kind === 'gone')) {
        await this.d.store.server((tx) => tx.deleteEvents(owner, cal.googleId, [eventId]));
        throw notFound('That event no longer exists in Google Calendar.');
      }
      throw toApiError(e);
    }
  }

  /** After a series write: the instance that now stands where the user put the edited one. */
  private pick(rows: readonly EventRow[], edited: CalEvent, cal: CalendarRow): EventDto {
    const want = startMsOf(edited);
    const sorted = [...rows].sort((a, b) => Math.abs(Date.parse(a.rangeStart) - want) - Math.abs(Date.parse(b.rangeStart) - want));
    const exact = rows.find((r) => (r.allDay ? r.startDate === edited.start : r.startAt === new Date(want).toISOString()));
    const best = exact ?? sorted[0];
    if (best) return eventDto(best, cal);
    throw notFound('The series has no occurrences in the synced range.');
  }
}
