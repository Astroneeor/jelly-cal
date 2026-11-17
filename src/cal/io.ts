/**
 * Import and export of local calendar data: ICS (RFC 5545 subset, with recurrence, EXDATE and exceptions) and a JSON
 * backup. Pure: no clock, no DOM. The line-level ICS helpers are shared with the original one-day planner's adapter.
 */
import { escapeText, fnv1a, fold, parseProp, unescapeText, unfold, type Prop } from '../adapters/calendar-ics';
import { addDays, diffDays, localDateOf, minToHhmm, wallMinutes } from './dates';
import { isValidZone, wallToInstant } from '../time/zone';
import type { CalEvent, CalendarInfo, JellyTask, Prefs, RecurrenceRule } from './model';
import { formatRRule, parseRRule } from './recurrence';

export const MAX_IMPORT_BYTES = 4 * 1024 * 1024;
const MAX_EVENTS = 5000;
const MAX_ISSUES = 50;
export const BACKUP_FORMAT = 'jelly-calendar/backup';

export interface ImportResult {
  readonly events: readonly CalEvent[];
  /** Human-readable notes: what was skipped or approximated, never silently. */
  readonly issues: readonly string[];
}

// ---------------------------------------------------------------- ICS export

const stampUtc = (ms: number): string => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
const dateBasic = (d: string): string => d.replace(/-/g, '');
const wallBasic = (ms: number, zone: string): string => `${dateBasic(localDateOf(ms, zone))}T${minToHhmm(wallMinutes(ms, zone)).replace(':', '')}00`;
const uidOf = (e: CalEvent): string => `${e.recurringEventId && e.originalDate ? e.recurringEventId : e.id}@jelly-calendar`;

/** Local events as an iCalendar file. Google events are not included: they live in Google. */
export function exportIcs(events: readonly CalEvent[], opts: { nowMs: number; calName?: string }): string {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Jelly Calendar//EN', 'CALSCALE:GREGORIAN', `X-WR-CALNAME:${escapeText(opts.calName ?? 'Jelly Calendar')}`];
  const byId = new Map(events.map((e) => [e.id, e]));
  for (const e of events) {
    if (e.source !== 'local') continue;
    const master = e.originalDate && e.recurringEventId ? byId.get(e.recurringEventId) : undefined;
    lines.push('BEGIN:VEVENT', `UID:${escapeText(uidOf(e))}`, `DTSTAMP:${stampUtc(opts.nowMs)}`);
    const zoned = !!e.recurrence || !!master; // recurring wall-clock time needs its zone; one-off events are exact instants
    if (master && e.originalDate) {
      const tz = master.tz;
      const hhmm = master.allDay ? '' : minToHhmm(wallMinutes(Date.parse(master.start), tz)).replace(':', '');
      lines.push(master.allDay ? `RECURRENCE-ID;VALUE=DATE:${dateBasic(e.originalDate)}` : `RECURRENCE-ID;TZID=${tz}:${dateBasic(e.originalDate)}T${hhmm}00`);
    }
    if (e.allDay) {
      lines.push(`DTSTART;VALUE=DATE:${dateBasic(e.start)}`, `DTEND;VALUE=DATE:${dateBasic(e.end)}`);
    } else if (zoned) {
      lines.push(`DTSTART;TZID=${e.tz}:${wallBasic(Date.parse(e.start), e.tz)}`, `DTEND;TZID=${e.tz}:${wallBasic(Date.parse(e.end), e.tz)}`);
    } else {
      lines.push(`DTSTART:${stampUtc(Date.parse(e.start))}`, `DTEND:${stampUtc(Date.parse(e.end))}`);
    }
    lines.push(`SUMMARY:${escapeText(e.title)}`);
    if (e.description) lines.push(`DESCRIPTION:${escapeText(e.description)}`);
    if (e.location) lines.push(`LOCATION:${escapeText(e.location)}`);
    if (e.recurrence) lines.push(formatRRule(e.recurrence));
    if (e.recurrence && e.exdates?.length) {
      const hhmm = e.allDay ? '' : minToHhmm(wallMinutes(Date.parse(e.start), e.tz)).replace(':', '');
      for (const d of e.exdates) lines.push(e.allDay ? `EXDATE;VALUE=DATE:${dateBasic(d)}` : `EXDATE;TZID=${e.tz}:${dateBasic(d)}T${hhmm}00`);
    }
    lines.push(`X-JELLY-CALENDAR:${escapeText(e.calendarId)}`, 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

// ---------------------------------------------------------------- ICS import

interface Raw { props: Map<string, Prop[]>; terminated: boolean }

interface Moment { allDay: boolean; /** all-day: the date; timed: instant */ date: string; ms: number; tz: string | null }

function readMoment(p: Prop, zone: string): Moment | string {
  const v = p.value.trim();
  if (p.params.get('VALUE')?.toUpperCase() === 'DATE' || /^\d{8}$/.test(v)) {
    const m = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
    if (!m) return `has an unreadable ${p.name}`;
    const date = `${m[1]}-${m[2]}-${m[3]}`;
    if (new Date(`${date}T00:00:00Z`).getUTCDate() !== Number(m[3])) return `has an impossible ${p.name} date`;
    return { allDay: true, date, ms: 0, tz: null };
  }
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z?)$/i.exec(v);
  if (!m) return `has an unreadable ${p.name}`;
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  const h = Number(m[4]);
  const mi = Number(m[5]);
  if (h > 23 || mi > 59 || new Date(`${date}T00:00:00Z`).getUTCDate() !== Number(m[3])) return `has an impossible ${p.name} time`;
  if (m[7]) return { allDay: false, date, ms: Date.parse(`${date}T${m[4]}:${m[5]}:${m[6] ?? '00'}Z`), tz: null };
  const tzid = p.params.get('TZID');
  const tz = tzid === undefined ? zone : tzid;
  if (!isValidZone(tz)) return `uses the time zone "${tz}", which is not an IANA name`;
  return { allDay: false, date, ms: wallToInstant(date, `${m[4]}:${m[5]}`, tz).epochMs + Number(m[6] ?? 0) * 1000, tz };
}

function readDuration(v: string): { days: number; ms: number } | null {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(v.trim());
  if (!m || v.trim().length <= 1 || /T$/i.test(v.trim())) return null;
  const n = (i: number) => Number(m[i] ?? 0);
  const sign = m[1] === '-' ? -1 : 1;
  return { days: sign * (n(2) * 7 + n(3)), ms: sign * (n(4) * 3600 + n(5) * 60 + n(6)) * 1000 };
}

const first = (r: Raw, name: string): Prop | undefined => r.props.get(name)?.[0];
const tidy = (s: string | undefined): string => ((s ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) || '(No title)');

/** Events from an iCalendar file. `zone` is used for floating times; `calendarId` for events that do not name a known calendar. */
export function importIcs(source: string, ctx: { zone: string; calendarId: string; calendarIds: readonly string[] }): ImportResult {
  const issues: string[] = [];
  let unlisted = 0;
  const note = (s: string) => { if (issues.length < MAX_ISSUES) issues.push(s); else unlisted += 1; };
  const done = (events: CalEvent[]): ImportResult => ({ events, issues: unlisted ? [...issues, `And ${unlisted} more notes, not listed one by one.`] : issues });

  if (source.length > MAX_IMPORT_BYTES / 4 && new TextEncoder().encode(source).length > MAX_IMPORT_BYTES) { note('The file is larger than 4 MB, so nothing was imported.'); return done([]); }
  const lines = unfold(source);
  if (!lines.some((l) => l.trim().toUpperCase() === 'BEGIN:VCALENDAR')) { note('This is not a calendar file (no BEGIN:VCALENDAR).'); return done([]); }

  const raws: Raw[] = [];
  let cur: Raw | null = null;
  let depth = 0;
  for (const line of lines) {
    const up = line.trim().toUpperCase();
    if (cur === null) { if (up === 'BEGIN:VEVENT') cur = { props: new Map(), terminated: false }; continue; }
    if (up === 'BEGIN:VEVENT' || up === 'END:VCALENDAR') { raws.push(cur); cur = up === 'BEGIN:VEVENT' ? { props: new Map(), terminated: false } : null; depth = 0; continue; }
    if (up.startsWith('BEGIN:')) { depth += 1; continue; } // VALARM and friends
    if (up.startsWith('END:')) {
      if (depth > 0) depth -= 1;
      else if (up === 'END:VEVENT') { cur.terminated = true; raws.push(cur); cur = null; }
      continue;
    }
    if (depth > 0) continue;
    const p = parseProp(line);
    if (p) cur.props.set(p.name, [...(cur.props.get(p.name) ?? []), p]);
  }
  if (cur) raws.push(cur);

  const out: CalEvent[] = [];
  const idByUid = new Map<string, string>();
  const masters = new Map<string, CalEvent>();
  const exceptions: { raw: Raw; uid: string }[] = [];
  const used = new Set<string>();
  let capped = false;

  const build = (raw: Raw, uid: string, id: string, label: string): CalEvent | null => {
    const ds = first(raw, 'DTSTART');
    if (!ds) { note(`${label} has no DTSTART, so it was skipped.`); return null; }
    const s = readMoment(ds, ctx.zone);
    if (typeof s === 'string') { note(`${label} ${s}, so it was skipped.`); return null; }
    let endMs: number;
    let endDate = s.date;
    const de = first(raw, 'DTEND');
    const du = first(raw, 'DURATION');
    if (de) {
      const e = readMoment(de, ctx.zone);
      if (typeof e === 'string') { note(`${label} ${e}, so it was skipped.`); return null; }
      if (e.allDay !== s.allDay) { note(`${label} mixes a date and a time in DTSTART and DTEND, so it was skipped.`); return null; }
      endMs = e.ms; endDate = e.date;
    } else if (du) {
      const d = readDuration(du.value);
      if (!d) { note(`${label} has an unreadable DURATION, so it was skipped.`); return null; }
      if (s.allDay) { endDate = addDays(s.date, Math.max(1, d.days)); endMs = 0; }
      else { const tz = s.tz; endMs = (tz && d.days ? wallToInstant(addDays(localDateOf(s.ms, tz), d.days), minToHhmm(wallMinutes(s.ms, tz)), tz).epochMs : s.ms + d.days * 86_400_000) + d.ms; }
    } else if (s.allDay) { endDate = addDays(s.date, 1); endMs = 0; }
    else { endMs = s.ms + 3_600_000; note(`${label} has no end, so it was given one hour.`); }
    const tz = s.tz ?? ctx.zone;
    if (!s.allDay && endMs <= s.ms) { note(`${label} ends at or before it starts, so it was skipped.`); return null; }
    if (s.allDay && diffDays(s.date, endDate) < 1) endDate = addDays(s.date, 1);
    const cal = unescapeText(first(raw, 'X-JELLY-CALENDAR')?.value ?? '').trim();
    const desc = first(raw, 'DESCRIPTION') ? unescapeText(first(raw, 'DESCRIPTION')!.value).trim() : '';
    const loc = first(raw, 'LOCATION') ? unescapeText(first(raw, 'LOCATION')!.value).trim() : '';
    return {
      id, calendarId: ctx.calendarIds.includes(cal) ? cal : ctx.calendarId, source: 'local', title: tidy(first(raw, 'SUMMARY') ? unescapeText(first(raw, 'SUMMARY')!.value) : undefined),
      allDay: s.allDay, start: s.allDay ? s.date : new Date(s.ms).toISOString(), end: s.allDay ? endDate : new Date(endMs).toISOString(), tz,
      ...(desc ? { description: desc.slice(0, 5000) } : {}), ...(loc ? { location: loc.slice(0, 500) } : {}),
    };
  };

  for (const raw of raws) {
    const uid = unescapeText(first(raw, 'UID')?.value ?? '').trim();
    const summary = first(raw, 'SUMMARY') ? tidy(unescapeText(first(raw, 'SUMMARY')!.value)) : '';
    const label = summary ? `"${summary}"` : 'An event';
    if (!raw.terminated) { note(`${label} is missing END:VEVENT, so it was skipped.`); continue; }
    if (first(raw, 'STATUS')?.value.trim().toUpperCase() === 'CANCELLED') { note(`${label} is cancelled, so it was skipped.`); continue; }
    if (first(raw, 'RECURRENCE-ID')) { exceptions.push({ raw, uid }); continue; }
    if (out.length >= MAX_EVENTS) { if (!capped) { note(`Only the first ${MAX_EVENTS} events were imported.`); capped = true; } continue; }
    if (uid && idByUid.has(uid)) { note(`${label} has a duplicate UID, so only the first copy was kept.`); continue; }
    // Our own export names the event by its id, so importing a file again replaces events instead of copying them.
    const own = uid.endsWith('@jelly-calendar') ? uid.slice(0, -'@jelly-calendar'.length) : '';
    const stem = own || `ics-${fnv1a(uid || `${first(raw, 'DTSTART')?.value}|${summary}`)}`;
    let id = stem;
    for (let n = 2; used.has(id); n += 1) id = `${stem}-${n}`;
    const ev = build(raw, uid, id, label);
    if (!ev) continue;
    used.add(id);
    if (uid) idByUid.set(uid, id);

    let event: CalEvent = ev;
    const rr = first(raw, 'RRULE');
    if (rr) {
      const rule: RecurrenceRule | null = parseRRule(rr.value);
      if (!rule) note(`${label} repeats with a rule this app cannot represent, so only its first occurrence was imported.`);
      else {
        const ex: string[] = [];
        for (const p of raw.props.get('EXDATE') ?? []) {
          for (const v of p.value.split(',')) {
            const m = readMoment({ ...p, value: v }, ctx.zone);
            if (typeof m === 'string') continue;
            ex.push(m.allDay ? m.date : localDateOf(m.ms, ev.tz));
          }
        }
        if (raw.props.has('RDATE')) note(`${label} has extra dates (RDATE), which are not imported.`);
        event = { ...ev, recurrence: rule, ...(ex.length ? { exdates: [...new Set(ex)].sort() } : {}) };
        masters.set(uid || id, event);
      }
    }
    out.push(event);
  }

  for (const { raw, uid } of exceptions) {
    const summary = first(raw, 'SUMMARY') ? tidy(unescapeText(first(raw, 'SUMMARY')!.value)) : '';
    const label = summary ? `"${summary}"` : 'A changed occurrence';
    const master = masters.get(uid);
    const rid = readMoment(first(raw, 'RECURRENCE-ID')!, ctx.zone);
    if (!master || typeof rid === 'string') { note(`${label} changes one occurrence of a repeating event that is not in the file, so it was imported as a single event.`); }
    const id = `${master ? master.id : `ics-${fnv1a(uid)}`}~${typeof rid === 'string' ? fnv1a(String(first(raw, 'DTSTART')?.value)) : rid.allDay ? rid.date : rid.ms}`;
    if (used.has(id)) continue;
    const ev = build(raw, uid, id, label);
    if (!ev) continue;
    used.add(id);
    if (master && typeof rid !== 'string') {
      const original = rid.allDay ? rid.date : localDateOf(rid.ms, master.tz);
      out.push({ ...ev, recurringEventId: master.id, originalDate: original });
      const m = out.findIndex((x) => x.id === master.id);
      out[m] = { ...master, exdates: [...new Set([...(master.exdates ?? []), original])].sort() };
      masters.set(uid, out[m]!);
    } else out.push(ev);
  }
  return done(out);
}

// ---------------------------------------------------------------- JSON backup

export interface Backup {
  readonly events: readonly CalEvent[];
  readonly calendars: readonly CalendarInfo[];
  readonly jelly: readonly JellyTask[];
  readonly prefs: Prefs | null;
}

export function exportBackup(data: Backup, nowMs: number): string {
  return `${JSON.stringify({ format: BACKUP_FORMAT, version: 1, exportedAt: new Date(nowMs).toISOString(), events: data.events.filter((e) => e.source === 'local'), calendars: data.calendars.filter((c) => c.source === 'local'), jelly: data.jelly, prefs: data.prefs }, null, 2)}\n`;
}

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

function validEvent(e: unknown): e is CalEvent {
  if (typeof e !== 'object' || e === null) return false;
  const o = e as Record<string, unknown>;
  if (!str(o.id, 200) || !str(o.calendarId, 200) || !str(o.title, 500) || typeof o.allDay !== 'boolean' || !str(o.tz, 100) || !isValidZone(o.tz as string)) return false;
  if (o.source !== 'local') return false;
  if (o.allDay ? !isDate(o.start) || !isDate(o.end) : Number.isNaN(Date.parse(o.start as string)) || Number.isNaN(Date.parse(o.end as string))) return false;
  if (o.description !== undefined && !str(o.description, 20_000)) return false;
  if (o.location !== undefined && !str(o.location, 1000)) return false;
  if (o.exdates !== undefined && !(Array.isArray(o.exdates) && o.exdates.every(isDate))) return false;
  if (o.originalDate !== undefined && !isDate(o.originalDate)) return false;
  if (o.recurringEventId !== undefined && !str(o.recurringEventId, 200)) return false;
  if (o.recurrence !== undefined) {
    const r = o.recurrence as Record<string, unknown> | null;
    if (!r || typeof r !== 'object' || !['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(r.freq as string) || typeof r.interval !== 'number' || r.interval < 1) return false;
    if (r.until !== undefined && !isDate(r.until)) return false;
    if (r.count !== undefined && (typeof r.count !== 'number' || r.count < 1)) return false;
    if (r.byDay !== undefined && !(Array.isArray(r.byDay) && r.byDay.every((d) => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6))) return false;
  }
  return true;
}

export function importBackup(text: string): { ok: true; data: Omit<Backup, 'prefs'>; issues: string[] } | { ok: false; error: string } {
  if (text.length > MAX_IMPORT_BYTES) return { ok: false, error: 'The file is larger than 4 MB.' };
  let doc: unknown;
  try { doc = JSON.parse(text); } catch { return { ok: false, error: 'This is not valid JSON.' }; }
  const d = doc as { format?: unknown; version?: unknown; events?: unknown; calendars?: unknown; jelly?: unknown };
  if (!d || typeof d !== 'object' || d.format !== BACKUP_FORMAT) return { ok: false, error: 'This is not a Jelly Calendar backup.' };
  if (d.version !== 1) return { ok: false, error: `Backup version ${String(d.version)} is not supported by this build.` };
  if (!Array.isArray(d.events)) return { ok: false, error: 'The backup has no event list.' };
  const issues: string[] = [];
  const events = (d.events as unknown[]).filter(validEvent);
  if (events.length !== d.events.length) issues.push(`${d.events.length - events.length} events were not valid and were skipped.`);
  const calendars = (Array.isArray(d.calendars) ? d.calendars : []).filter((c): c is CalendarInfo => !!c && typeof c === 'object' && str((c as CalendarInfo).id, 200) && str((c as CalendarInfo).name, 100) && /^#[0-9a-fA-F]{6}$/.test((c as CalendarInfo).color) && (c as CalendarInfo).source === 'local');
  const jelly = (Array.isArray(d.jelly) ? d.jelly : []).filter((t): t is JellyTask => !!t && typeof t === 'object' && str((t as JellyTask).id, 200) && str((t as JellyTask).title, 200) && isDate((t as JellyTask).date) && [(t as JellyTask).targetMin, (t as JellyTask).minMin, (t as JellyTask).maxMin].every((n) => typeof n === 'number' && n > 0 && n <= 1440) && typeof (t as JellyTask).done === 'boolean');
  return { ok: true, data: { events, calendars, jelly }, issues };
}
