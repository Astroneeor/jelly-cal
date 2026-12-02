/**
 * Calendar mirror. For each selected calendar the server keeps Google's EXPANDED instances for a rolling window
 * (−60 … +400 days). We never expand RRULEs ourselves: instances come from `singleEvents=true` listings or
 * `events.instances`.
 *
 * Change detection: `events.list` with a syncToken, `singleEvents=false`, no time bounds.
 *   - cancelled item with recurringEventId   → that instance is gone
 *   - cancelled item without                → a single event or a whole series is gone
 *   - item with `recurrence` (a master)     → re-fetch that series' instances in the window, replace them
 *   - item with recurringEventId (exception) / plain event → upsert (or drop when outside the window)
 *   - 410 Gone                              → full resync of that calendar
 * Full sync: page through `singleEvents=false` (no bounds) for a syncToken first, then list the window with
 * `singleEvents=true` and replace the calendar's mirror. The window rolls daily: rows that fell out are dropped,
 * the newly covered days are fetched.
 */
import type { Hub } from '../http/hub';
import type { Logger } from '../log';
import type { CalendarRow, EventRow, Store } from '../db/types';
import type { GoogleApi } from '../google/client';
import { calendarApiId, calendarEntry, eventRowFromGoogle } from '../google/mapping';
import { GoogleError, type GEvent } from '../google/types';
import { ApiError } from '../http/errors';

export const PAST_DAYS = 60;
export const FUTURE_DAYS = 400;
const DAY = 86_400_000;

export interface Window { readonly start: string; readonly end: string }

export function windowFor(nowMs: number, pastDays = PAST_DAYS, futureDays = FUTURE_DAYS): Window {
  const today = Math.floor(nowMs / DAY) * DAY;
  return { start: new Date(today - pastDays * DAY).toISOString(), end: new Date(today + futureDays * DAY).toISOString() };
}

const overlaps = (r: EventRow, w: Window) => Date.parse(r.rangeEnd) > Date.parse(w.start) && Date.parse(r.rangeStart) < Date.parse(w.end);
export const eventsResource = (calendarId: string) => `events:${calendarId}`;

export interface CalendarSyncDeps {
  readonly store: Store;
  readonly hub: Hub;
  readonly log: Logger;
  readonly api: (owner: string) => GoogleApi;
  readonly now?: () => number;
}

export interface CalendarSyncResult { readonly changed: boolean; readonly mode: 'full' | 'incremental' | 'skipped' }

export class CalendarSync {
  private readonly now: () => number;
  constructor(private readonly d: CalendarSyncDeps) { this.now = d.now ?? Date.now; }

  window(): Window { return windowFor(this.now()); }

  /** calendarList (incl. hidden) → calendars rows. Publishes events-changed for every calendar that appeared, vanished or changed. */
  async syncCalendarList(owner: string): Promise<{ added: string[]; removed: string[] }> {
    const list = await this.d.api(owner).listCalendarList();
    const entries = list.filter((c) => !c.deleted && c.id).map(calendarEntry);
    const { before, result } = await this.d.store.server(async (tx) => {
      const before = await tx.calendars(owner);
      const result = await tx.syncCalendarList(owner, entries);
      for (const id of result.removed) await tx.deleteSyncState(owner, eventsResource(id));
      return { before, result };
    });
    const prev = new Map(before.map((c) => [c.googleId, c]));
    const changed = new Set([...result.added, ...result.removed]);
    for (const e of entries) {
      const p = prev.get(e.googleId);
      if (p && (p.summary !== e.summary || p.color !== e.color || p.accessRole !== e.accessRole || p.hiddenInGoogle !== e.hiddenInGoogle || p.primary !== e.primary)) changed.add(e.googleId);
    }
    for (const id of changed) this.d.hub.publish(owner, { type: 'events-changed', calendarId: calendarApiId(id) });
    return result;
  }

  /** Syncs one calendar's mirror. Not for unselected calendars (their rows are dropped). */
  async syncCalendar(owner: string, calendarId: string, opts: { full?: boolean } = {}): Promise<CalendarSyncResult> {
    const cal = (await this.d.store.server((tx) => tx.calendars(owner))).find((c) => c.googleId === calendarId);
    if (!cal) return { changed: false, mode: 'skipped' };
    if (!cal.selected) {
      await this.d.store.server(async (tx) => { await tx.deleteCalendarEvents(owner, calendarId); await tx.deleteSyncState(owner, eventsResource(calendarId)); });
      return { changed: false, mode: 'skipped' };
    }
    await this.d.store.server((tx) => tx.setCalendarSyncStatus(owner, calendarId, 'syncing'));
    try {
      const r = await this.run(owner, cal, !!opts.full);
      await this.d.store.server((tx) => tx.setCalendarSyncStatus(owner, calendarId, 'idle'));
      if (r.changed) this.d.hub.publish(owner, { type: 'events-changed', calendarId: calendarApiId(calendarId) });
      return r;
    } catch (e) {
      const msg = e instanceof GoogleError ? `${e.kind}:${e.status}` : e instanceof ApiError ? e.code : 'error';
      await this.d.store.server(async (tx) => {
        await tx.setCalendarSyncStatus(owner, calendarId, 'error');
        const st = await tx.syncState(owner, eventsResource(calendarId));
        await tx.putSyncState({ ownerId: owner, resource: eventsResource(calendarId), syncToken: st?.syncToken ?? null, windowStart: st?.windowStart ?? null, windowEnd: st?.windowEnd ?? null, lastSyncAt: st?.lastSyncAt ?? null, lastError: msg });
      });
      this.d.log.warn('calendar sync failed', { user: owner, err: msg });
      throw e;
    }
  }

  private async run(owner: string, cal: CalendarRow, forceFull: boolean): Promise<CalendarSyncResult> {
    const st = await this.d.store.server((tx) => tx.syncState(owner, eventsResource(cal.googleId)));
    const win = this.window();
    if (forceFull || !st?.syncToken || !st.windowStart || !st.windowEnd) return this.full(owner, cal, win);
    let changed = false;
    if (st.windowStart !== win.start || st.windowEnd !== win.end) changed = await this.roll(owner, cal, { start: st.windowStart, end: st.windowEnd }, win);
    let page: { items: GEvent[]; nextSyncToken?: string };
    try {
      page = await this.d.api(owner).listEvents(cal.googleId, { syncToken: st.syncToken, singleEvents: false });
    } catch (e) {
      if (e instanceof GoogleError && e.kind === 'gone') {
        this.d.log.info('sync token expired, full resync', { user: owner });
        return this.full(owner, cal, win);
      }
      throw e;
    }
    changed = (await this.apply(owner, cal, win, page.items)) || changed;
    await this.d.store.server((tx) => tx.putSyncState({
      ownerId: owner, resource: eventsResource(cal.googleId), syncToken: page.nextSyncToken ?? st.syncToken, windowStart: win.start, windowEnd: win.end,
      lastSyncAt: new Date(this.now()).toISOString(), lastError: null,
    }));
    return { changed, mode: 'incremental' };
  }

  private async full(owner: string, cal: CalendarRow, win: Window): Promise<CalendarSyncResult> {
    const api = this.d.api(owner);
    // The token first: anything that changes while the window is listed is replayed by the next incremental sync.
    const tokenPass = await api.listEvents(cal.googleId, { singleEvents: false });
    const inst = await api.listEvents(cal.googleId, { singleEvents: true, timeMin: win.start, timeMax: win.end });
    const rows = inst.items.map((g) => eventRowFromGoogle(owner, cal.googleId, g, cal.timeZone)).filter((r): r is EventRow => r !== null);
    await this.d.store.server(async (tx) => {
      await tx.replaceCalendarEvents(owner, cal.googleId, rows);
      await tx.putSyncState({
        ownerId: owner, resource: eventsResource(cal.googleId), syncToken: tokenPass.nextSyncToken ?? null, windowStart: win.start, windowEnd: win.end,
        lastSyncAt: new Date(this.now()).toISOString(), lastError: null,
      });
    });
    return { changed: true, mode: 'full' };
  }

  /** Daily roll: drop what fell out of the window, fetch the newly covered range(s). */
  private async roll(owner: string, cal: CalendarRow, old: Window, win: Window): Promise<boolean> {
    const api = this.d.api(owner);
    const ranges: Window[] = [];
    if (Date.parse(win.end) > Date.parse(old.end)) ranges.push({ start: Date.parse(old.end) > Date.parse(win.start) ? old.end : win.start, end: win.end });
    if (Date.parse(win.start) < Date.parse(old.start)) ranges.push({ start: win.start, end: Date.parse(old.start) < Date.parse(win.end) ? old.start : win.end });
    const fetched: EventRow[] = [];
    for (const r of ranges) {
      const page = await api.listEvents(cal.googleId, { singleEvents: true, timeMin: r.start, timeMax: r.end });
      for (const g of page.items) { const row = eventRowFromGoogle(owner, cal.googleId, g, cal.timeZone); if (row) fetched.push(row); }
    }
    await this.d.store.server(async (tx) => {
      await tx.deleteEventsOutside(owner, cal.googleId, win.start, win.end);
      await tx.upsertEvents(owner, fetched);
    });
    return true;
  }

  /** Applies one incremental batch. Masters are handled last so their fresh instance list wins. */
  private async apply(owner: string, cal: CalendarRow, win: Window, items: readonly GEvent[]): Promise<boolean> {
    if (items.length === 0) return false;
    const api = this.d.api(owner);
    const upserts: EventRow[] = [];
    const dropInstances: string[] = [];
    const dropSeries: string[] = [];
    const masters = new Set<string>();
    for (const g of items) {
      if (!g.id) continue;
      if (g.status === 'cancelled') {
        if (g.recurringEventId) dropInstances.push(g.id); else dropSeries.push(g.id);
        continue;
      }
      if (g.recurrence?.length) { masters.add(g.id); continue; }
      const row = eventRowFromGoogle(owner, cal.googleId, g, cal.timeZone);
      if (row && overlaps(row, win)) upserts.push(row);
      else dropInstances.push(g.id);
    }
    const series = new Map<string, EventRow[]>();
    for (const id of masters) {
      try {
        const inst = await api.listInstances(cal.googleId, id, win.start, win.end);
        series.set(id, inst.map((g) => eventRowFromGoogle(owner, cal.googleId, g, cal.timeZone)).filter((r): r is EventRow => r !== null));
      } catch (e) {
        if (e instanceof GoogleError && (e.kind === 'not_found' || e.kind === 'gone')) { dropSeries.push(id); continue; }
        throw e;
      }
    }
    await this.d.store.server(async (tx) => {
      for (const id of dropSeries) await tx.deleteSeries(owner, cal.googleId, id);
      await tx.deleteEvents(owner, cal.googleId, dropInstances);
      await tx.upsertEvents(owner, upserts);
      for (const [id, rows] of series) await tx.replaceSeries(owner, cal.googleId, id, rows);
    });
    return true;
  }

  /** Re-reads one series' instances in the window into the mirror (after a write). */
  async refreshSeries(owner: string, calendarId: string, masterId: string, tz: string | null): Promise<EventRow[]> {
    const win = this.window();
    let rows: EventRow[] = [];
    try {
      const inst = await this.d.api(owner).listInstances(calendarId, masterId, win.start, win.end);
      rows = inst.map((g) => eventRowFromGoogle(owner, calendarId, g, tz)).filter((r): r is EventRow => r !== null);
    } catch (e) {
      if (!(e instanceof GoogleError && (e.kind === 'not_found' || e.kind === 'gone'))) throw e;
    }
    await this.d.store.server((tx) => tx.replaceSeries(owner, calendarId, masterId, rows));
    return rows;
  }
}
