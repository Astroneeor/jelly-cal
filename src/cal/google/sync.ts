/** Keeps Google calendars and the events of the visible range, and applies edits two-way with optimistic updates. */
import { localDateOf } from '../dates';
import type { CalEvent } from '../model';
import type { Scope } from '../series';
import { gcalCalendarId } from './mapping';
import { shiftMaster, splitRecurrence } from './series';
import { GoogleApiError, type AuthStatus, type GoogleApi, type GoogleAuth, type GoogleCalendarInfo } from './types';

export interface Notice {
  readonly kind: 'error' | 'warn' | 'info';
  readonly text: string;
  readonly action?: 'reconnect' | 'retry';
}

export interface GoogleSnapshot {
  readonly status: AuthStatus;
  readonly calendars: readonly GoogleCalendarInfo[];
  readonly events: readonly CalEvent[];
  readonly loading: boolean;
  readonly notice: Notice | null;
  readonly lastSync: number | null;
  readonly offline: boolean;
}

const PAD_MS = 14 * 86_400_000;
const rawId = (calendarId: string) => calendarId.replace(/^google:/, '');

export class GoogleSync {
  private snap: GoogleSnapshot;
  private subs = new Set<() => void>();
  private range: { startMs: number; endMs: number } | null = null;
  private loaded = new Map<string, { min: number; max: number }>();
  private byCal = new Map<string, CalEvent[]>();
  private hidden = new Set<string>();
  private inflight = 0;
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly auth: GoogleAuth, private readonly api: GoogleApi, private readonly now: () => number = Date.now) {
    this.snap = { status: auth.status(), calendars: [], events: [], loading: false, notice: null, lastSync: null, offline: false };
    auth.subscribe(() => {
      const s = auth.status();
      if (s === 'expired' || s === 'error') this.patch({ status: s, notice: { kind: 'warn', text: 'Google sign-in expired. Reconnect to keep syncing.', action: 'reconnect' } });
      else this.patch({ status: s });
    });
  }

  subscribe = (fn: () => void): (() => void) => { this.subs.add(fn); return () => { this.subs.delete(fn); }; };
  getSnapshot = (): GoogleSnapshot => this.snap;
  private patch(p: Partial<GoogleSnapshot>) { this.snap = { ...this.snap, ...p }; this.subs.forEach((f) => f()); }
  private publishEvents() { this.patch({ events: [...this.byCal.values()].flat() }); }

  private fail(e: unknown, what: string): GoogleApiError {
    const err = e instanceof GoogleApiError ? e : new GoogleApiError('unknown', e instanceof Error ? e.message : 'Unexpected error');
    if (err.kind === 'auth') this.patch({ status: 'expired', notice: { kind: 'error', text: `${what}: ${err.message}`, action: 'reconnect' } });
    else if (err.kind === 'offline') this.patch({ offline: true, notice: { kind: 'warn', text: `${what}: ${err.message} Showing the last synced Google events.`, action: 'retry' } });
    else this.patch({ notice: { kind: 'error', text: `${what}: ${err.message}`, ...(err.kind === 'rate-limit' || err.kind === 'server' ? { action: 'retry' as const } : {}) } });
    return err;
  }

  /** User gesture. */
  async connect(): Promise<void> {
    try {
      await this.auth.signIn();
    } catch (e) {
      if (this.snap.status !== 'signed-out') this.fail(e, 'Google sign-in');
      else this.patch({ notice: { kind: 'warn', text: e instanceof Error ? e.message : 'Google sign-in was cancelled.' } });
      return;
    }
    this.patch({ notice: null });
    await this.refresh(true);
  }

  /** On load after an earlier session: try without UI; fall back to a visible Reconnect state. */
  async restore(): Promise<void> {
    try { await this.auth.silent(); } catch {
      this.patch({ status: 'expired', notice: { kind: 'info', text: 'Reconnect to show your Google calendars.', action: 'reconnect' } });
      return;
    }
    await this.refresh(true);
  }

  async disconnect(): Promise<void> {
    await this.auth.signOut();
    this.byCal.clear();
    this.loaded.clear();
    this.patch({ calendars: [], events: [], notice: null, lastSync: null, offline: false });
  }

  setHidden(ids: readonly string[]) {
    this.hidden = new Set(ids.map(rawId));
    void this.refresh();
  }

  setRange(range: { startMs: number; endMs: number }) {
    this.range = range;
    void this.refresh();
  }

  /** Transient status from the REST layer, e.g. a rate-limit wait. */
  announce(text: string) { this.patch({ notice: { kind: 'warn', text } }); }

  dismissNotice() { this.patch({ notice: null }); }

  /** Loads the calendar list (once) and events for each visible calendar when the range left the loaded window. */
  refresh(force = false): Promise<void> {
    // Serialised: rapid navigation queues refreshes, and each one sees what the previous loaded.
    this.chain = this.chain.then(() => this.doRefresh(force));
    return this.chain;
  }

  private async doRefresh(force: boolean): Promise<void> {
    if (this.snap.status !== 'connected' || !this.range) return;
    const range = this.range;
    this.inflight += 1;
    this.patch({ loading: true });
    try {
      let calendars = this.snap.calendars;
      if (calendars.length === 0 || force) {
        calendars = await this.api.listCalendars();
        this.patch({ calendars });
      }
      const wantMin = range.startMs - PAD_MS;
      const wantMax = range.endMs + PAD_MS;
      const skipped: string[] = [];
      for (const cal of calendars) {
        if (this.hidden.has(cal.id)) continue;
        const have = this.loaded.get(cal.id);
        if (!force && have && have.min <= range.startMs && have.max >= range.endMs) continue;
        try {
          const events = await this.api.listEvents(cal.id, { timeMin: new Date(wantMin).toISOString(), timeMax: new Date(wantMax).toISOString() }, cal.timeZone);
          this.byCal.set(cal.id, events);
          this.loaded.set(cal.id, { min: wantMin, max: wantMax });
        } catch (e) {
          // One calendar that cannot be read (removed, no permission) must not hide all the others.
          if (e instanceof GoogleApiError && (e.kind === 'forbidden' || e.kind === 'not-found' || e.kind === 'unknown')) skipped.push(cal.name);
          else throw e;
        }
      }
      if (skipped.length) this.patch({ notice: { kind: 'warn', text: `Could not load ${skipped.slice(0, 3).join(', ')}${skipped.length > 3 ? ` and ${skipped.length - 3} more` : ''}. The other calendars are shown.` } });
      for (const id of [...this.byCal.keys()]) if (this.hidden.has(id)) { this.byCal.delete(id); this.loaded.delete(id); }
      this.publishEvents();
      this.patch({ lastSync: this.now(), offline: false, notice: this.snap.notice?.action === 'retry' ? null : this.snap.notice });
    } catch (e) {
      this.fail(e, 'Google Calendar');
    } finally {
      this.inflight -= 1;
      if (this.inflight === 0) this.patch({ loading: false });
    }
  }

  private mutateLocal(calId: string, fn: (list: CalEvent[]) => CalEvent[]) {
    this.byCal.set(calId, fn(this.byCal.get(calId) ?? []));
    this.publishEvents();
  }

  async create(ev: CalEvent): Promise<CalEvent> {
    const calId = rawId(ev.calendarId);
    const temp: CalEvent = { ...ev, id: `tmp-${ev.id}`, source: 'google' };
    this.mutateLocal(calId, (l) => [...l, temp]);
    try {
      const made = await this.api.createEvent(calId, ev);
      this.mutateLocal(calId, (l) => l.map((x) => (x.id === temp.id ? made : x)));
      this.patch({ lastSync: this.now(), offline: false });
      return made;
    } catch (e) {
      this.mutateLocal(calId, (l) => l.filter((x) => x.id !== temp.id));
      throw this.fail(e, 'Could not create the event in Google Calendar');
    }
  }

  async update(ev: CalEvent): Promise<CalEvent> {
    const calId = rawId(ev.calendarId);
    const before = (this.byCal.get(calId) ?? []).find((x) => x.id === ev.id);
    if (!ev.googleId) throw new GoogleApiError('unknown', 'Event has no Google id.');
    this.mutateLocal(calId, (l) => l.map((x) => (x.id === ev.id ? ev : x)));
    try {
      const saved = await this.api.updateEvent(calId, ev.googleId, ev);
      this.mutateLocal(calId, (l) => l.map((x) => (x.id === ev.id ? saved : x)));
      this.patch({ lastSync: this.now(), offline: false });
      return saved;
    } catch (e) {
      if (before) this.mutateLocal(calId, (l) => l.map((x) => (x.id === ev.id ? before : x)));
      throw this.fail(e, 'Could not update the event in Google Calendar');
    }
  }

  async remove(ev: CalEvent): Promise<void> {
    const calId = rawId(ev.calendarId);
    if (!ev.googleId) return;
    const before = this.byCal.get(calId) ?? [];
    this.mutateLocal(calId, (l) => l.filter((x) => x.id !== ev.id));
    try {
      await this.api.deleteEvent(calId, ev.googleId);
      this.patch({ lastSync: this.now(), offline: false });
    } catch (e) {
      this.byCal.set(calId, before);
      this.publishEvents();
      throw this.fail(e, 'Could not delete the event in Google Calendar');
    }
  }

  /** Moves an event, or the whole series an instance belongs to, to another Google calendar (events.move). Returns the id the event has afterwards. */
  async move(ev: CalEvent, destCalendarId: string): Promise<CalEvent> {
    const from = rawId(ev.calendarId);
    const to = rawId(destCalendarId);
    if (from === to) return ev;
    const series = !!ev.recurringEventId;
    const gid = ev.recurringEventId ?? ev.googleId;
    if (!gid) throw new GoogleApiError('unknown', 'Event has no Google id.');
    const before = this.byCal.get(from) ?? [];
    if (!series) this.mutateLocal(from, (l) => l.filter((x) => x.id !== ev.id));
    try {
      const made = await this.api.moveEvent(from, gid, to);
      if (series) await this.refresh(true);
      else this.mutateLocal(to, (l) => [...l, made]);
      this.patch({ lastSync: this.now(), offline: false });
      return series ? { ...ev, id: `${gcalCalendarId(to)}/${ev.googleId}`, calendarId: gcalCalendarId(to) } : made;
    } catch (e) {
      this.byCal.set(from, before);
      this.publishEvents();
      throw this.fail(e, 'Could not move the event to the other Google calendar');
    }
  }

  /**
   * Saves a change to an instance of a repeating event. `this`: that occurrence only (Google records an exception).
   * `all`: the series master gets the same change. `following`: the master is ended just before this occurrence and a
   * new series starts here, which is what Google Calendar itself does.
   */
  async updateScoped(edited: CalEvent, original: CalEvent, scope: Scope): Promise<void> {
    if (scope === 'this' || !original.recurringEventId) { await this.update(edited); return; }
    const calId = rawId(original.calendarId);
    const masterId = original.recurringEventId;
    try {
      const master = await this.api.getEvent(calId, masterId);
      const first = original.allDay ? original.start <= master.start : Date.parse(original.start) <= Date.parse(master.start);
      if (scope === 'all' || first) {
        await this.api.updateEvent(calId, masterId, shiftMaster(master, original, edited));
      } else {
        const raw = master.rawRecurrence ?? [];
        const cut = { allDay: original.allDay, date: original.allDay ? original.start : localDateOf(Date.parse(original.start), master.tz), startMs: original.allDay ? 0 : Date.parse(original.start) };
        const split = splitRecurrence(master, raw, cut);
        if (!split) throw new GoogleApiError('unknown', 'This repeating event uses a rule that cannot be split here. Change it in Google Calendar.');
        await this.api.updateEvent(calId, masterId, master, split.head);
        try {
          await this.api.createEvent(calId, { ...edited, id: `new-${edited.id}`, googleId: undefined, recurringEventId: undefined } as unknown as CalEvent, split.tail);
        } catch (e) {
          await this.api.updateEvent(calId, masterId, master, raw).catch(() => undefined); // best effort: put the series back as it was
          throw e;
        }
      }
      await this.refresh(true);
      this.patch({ lastSync: this.now(), offline: false });
    } catch (e) {
      throw this.fail(e, 'Could not update the repeating event in Google Calendar');
    }
  }

  /** Deletes one occurrence, this and the following ones, or the whole series. */
  async removeScoped(ev: CalEvent, scope: Scope): Promise<void> {
    if (scope === 'this' || !ev.recurringEventId) { await this.remove(ev); return; }
    const calId = rawId(ev.calendarId);
    const masterId = ev.recurringEventId;
    try {
      const master = await this.api.getEvent(calId, masterId);
      const first = ev.allDay ? ev.start <= master.start : Date.parse(ev.start) <= Date.parse(master.start);
      if (scope === 'all' || first) await this.api.deleteEvent(calId, masterId);
      else {
        const split = splitRecurrence(master, master.rawRecurrence ?? [], { allDay: ev.allDay, date: ev.allDay ? ev.start : localDateOf(Date.parse(ev.start), master.tz), startMs: ev.allDay ? 0 : Date.parse(ev.start) });
        if (!split) throw new GoogleApiError('unknown', 'This repeating event uses a rule that cannot be split here. Change it in Google Calendar.');
        await this.api.updateEvent(calId, masterId, master, split.head);
      }
      await this.refresh(true);
      this.patch({ lastSync: this.now(), offline: false });
    } catch (e) {
      throw this.fail(e, 'Could not delete from the repeating event in Google Calendar');
    }
  }
}
