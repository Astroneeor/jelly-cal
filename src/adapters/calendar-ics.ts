/**
 * ICS (RFC 5545 subset) import and export. Pure: no clock, no network. Unsupported constructs are
 * reported as issues, never guessed (F-19).
 */
import type { Anchor, Horizon, InstantISO, ScheduleDoc } from '../domain/types';
import { addDays, instantToMinute, isValidZone, minuteToInstant, wallToInstant } from '../time/zone';
import type { CalendarPort, IcsImport, IcsIssue } from './ports';

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_EVENTS = 200;
const MAX_TITLE = 120;
/** Issues listed one by one; the rest are summed up in a final issue so a hostile file cannot flood the report. */
export const MAX_ISSUES = 100;

export interface Prop {
  readonly name: string;
  readonly params: ReadonlyMap<string, string>;
  readonly value: string;
}

export function unfold(source: string): string[] {
  const out: string[] = [];
  for (const raw of source.replace(/^﻿/, '').split(/\r\n|\n|\r/)) {
    if ((raw.startsWith(' ') || raw.startsWith('\t')) && out.length > 0) out[out.length - 1] += raw.slice(1);
    else out.push(raw);
  }
  return out;
}

/** Splits on a separator outside double quotes. `once` stops after the first split. */
function splitOutsideQuotes(s: string, sep: string, once: boolean): string[] {
  const parts: string[] = [];
  let quoted = false;
  let cur = '';
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charAt(i);
    if (c === '"') quoted = !quoted;
    if (c === sep && !quoted && !(once && parts.length > 0)) {
      parts.push(cur);
      cur = '';
    } else cur += c;
  }
  parts.push(cur);
  return parts;
}

export function parseProp(line: string): Prop | null {
  const [head, value] = splitOutsideQuotes(line, ':', true);
  if (head === undefined || value === undefined || head === '') return null;
  const [name, ...rawParams] = splitOutsideQuotes(head, ';', false);
  const params = new Map<string, string>();
  for (const p of rawParams) {
    const eq = p.indexOf('=');
    if (eq > 0) params.set(p.slice(0, eq).toUpperCase(), p.slice(eq + 1).replace(/^"(.*)"$/, '$1'));
  }
  return { name: (name ?? '').toUpperCase(), params, value };
}

export function unescapeText(s: string): string {
  return s.replace(/\\([nN,;\\])/g, (_m, c: string) => (c === 'n' || c === 'N' ? '\n' : c));
}

export function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

interface RawEvent {
  uid: string | null;
  summary: string | null;
  props: Map<string, Prop>;
  recurrence: boolean;
}

/** Wall clock of a zoned DTSTART, kept so a nominal DURATION (days, weeks) can be added in that zone. */
interface Wall { readonly date: string; readonly hhmm: string; readonly secs: number; readonly tzid: string }

type Dt =
  | { kind: 'ok'; epochMs: number; wall: Wall | null }
  | { kind: 'issue'; reason: IcsIssue['reason']; why: string };

function parseDateTime(p: Prop): Dt {
  if (p.params.get('VALUE')?.toUpperCase() === 'DATE' || /^\d{8}$/.test(p.value)) {
    return { kind: 'issue', reason: 'all-day', why: 'is an all-day event, which is not imported' };
  }
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/i.exec(p.value);
  if (!m) return { kind: 'issue', reason: 'malformed', why: `has an unreadable ${p.name} value` };
  const [y, mo, d, h, mi, s] = [m[1], m[2], m[3], m[4], m[5], m[6]].map(Number) as [number, number, number, number, number, number];
  const probe = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  if (y < 1000 || h > 23 || mi > 59 || s > 60 || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d) {
    return { kind: 'issue', reason: 'malformed', why: `has an impossible ${p.name} date or time` };
  }
  const secs = Math.min(s, 59) * 1000;
  if (m[7] !== '') return { kind: 'ok', epochMs: probe.getTime() - (s - Math.min(s, 59)) * 1000, wall: null };
  const tzid = p.params.get('TZID');
  if (tzid === undefined) return { kind: 'issue', reason: 'floating-time', why: 'has a floating time (no zone), which is not guessed' };
  if (!isValidZone(tzid)) return { kind: 'issue', reason: 'unknown-tzid', why: `uses the time zone "${tzid}", which is not an IANA name` };
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  const hhmm = `${m[4]}:${m[5]}`;
  const r = wallToInstant(date, hhmm, tzid);
  return { kind: 'ok', epochMs: r.epochMs + secs, wall: { date, hhmm, secs, tzid } };
}

/**
 * RFC 5545 3.3.6: weeks and days are NOMINAL (calendar days in the start's zone, so P1D across a DST
 * change ends at the same wall time), hours, minutes and seconds are EXACT.
 */
interface Duration { readonly sign: 1 | -1; readonly days: number; readonly exactMs: number }
function parseDuration(v: string): Duration | null {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(v.trim());
  if (!m || v.trim().length <= 1 || /T$/i.test(v.trim())) return null;
  const n = (i: number): number => Number(m[i] ?? 0);
  const days = n(2) * 7 + n(3);
  if (days > 3660) return null; // ten years: nothing a day planner can show, and keeps the date arithmetic finite
  return { sign: m[1] === '-' ? -1 : 1, days, exactMs: (n(4) * 3600 + n(5) * 60 + n(6)) * 1000 };
}

function addDuration(start: Extract<Dt, { kind: 'ok' }>, d: Duration): number {
  let base = start.epochMs + d.sign * d.days * 86_400_000; // UTC start: a calendar day is 24 h
  if (start.wall !== null && d.days > 0) {
    const w = start.wall;
    base = wallToInstant(addDays(w.date, d.sign * d.days), w.hhmm, w.tzid).epochMs + w.secs * 1000;
  }
  return base + d.sign * d.exactMs;
}

function tidy(summary: string | null): string {
  const t = (summary ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE).trim();
  return t === '' ? 'Untitled event' : t;
}

function importIcs(source: string, day: Omit<Horizon, 'nowMin'>): IcsImport {
  const anchors: Anchor[] = [];
  const issues: IcsIssue[] = [];
  let unlisted = 0;
  const skipped = { outsideDay: 0, ownBlocks: 0 };
  const push = (i: IcsIssue): void => {
    if (issues.length < MAX_ISSUES) issues.push(i);
    else unlisted += 1;
  };
  const bad = (uid: string | null, detail: string): void => push({ uid, reason: 'malformed', detail });
  const done = (): IcsImport => ({
    anchors: sortAnchors(anchors),
    issues: unlisted === 0 ? issues : [...issues, { uid: null, reason: 'malformed', detail: `And ${unlisted} more events with problems, not listed one by one.` }],
    skipped,
  });

  if (source.length > MAX_BYTES / 4 && new TextEncoder().encode(source).length > MAX_BYTES) {
    bad(null, 'The file is larger than 2 MB, so nothing was imported.');
    return done();
  }
  const lines = unfold(source);
  if (!lines.some((l) => l.trim().toUpperCase() === 'BEGIN:VCALENDAR')) {
    bad(null, 'This is not a calendar file (no BEGIN:VCALENDAR).');
    return done();
  }

  const events: { ev: RawEvent; terminated: boolean }[] = [];
  let cur: RawEvent | null = null;
  let depth = 0;
  for (const line of lines) {
    const up = line.trim().toUpperCase();
    if (cur === null) {
      if (up === 'BEGIN:VEVENT') cur = { uid: null, summary: null, props: new Map(), recurrence: false };
      continue;
    }
    if (up === 'BEGIN:VEVENT' || up === 'END:VCALENDAR') {
      events.push({ ev: cur, terminated: false });
      cur = up === 'BEGIN:VEVENT' ? { uid: null, summary: null, props: new Map(), recurrence: false } : null;
      depth = 0;
      continue;
    }
    if (up.startsWith('BEGIN:')) { depth += 1; continue; }
    if (up.startsWith('END:')) {
      if (depth > 0) depth -= 1;
      else if (up === 'END:VEVENT') { events.push({ ev: cur, terminated: true }); cur = null; }
      continue;
    }
    if (depth > 0) continue;
    const p = parseProp(line);
    if (!p) continue;
    if (p.name === 'RRULE' || p.name === 'RDATE' || p.name === 'RECURRENCE-ID') cur.recurrence = true;
    if (p.name === 'UID' && cur.uid === null) cur.uid = unescapeText(p.value).trim();
    if (p.name === 'SUMMARY' && cur.summary === null) cur.summary = unescapeText(p.value);
    if (!cur.props.has(p.name)) cur.props.set(p.name, p);
  }
  if (cur !== null) events.push({ ev: cur, terminated: false });

  const seenUids = new Set<string>();
  const usedIds = new Set<string>();
  let capReported = false;
  for (const { ev, terminated } of events) {
    const uid = ev.uid === '' ? null : ev.uid;
    const label = ev.summary !== null && tidy(ev.summary) !== 'Untitled event' ? `"${tidy(ev.summary)}"` : 'An event';
    const issue = (reason: IcsIssue['reason'], why: string): void => {
      push({ uid, reason, detail: `${label} ${why}.` });
    };

    if (ev.props.get('X-JELLY-KIND')?.value.trim().toLowerCase() === 'block') { skipped.ownBlocks += 1; continue; }
    // Neither is a fixed point: a cancelled event does not happen, a transparent one is free time
    // (RFC 5545 3.8.2.7, 3.8.1.11). ports.ts has no skip counter for them, so they are reported as issues.
    if (ev.props.get('STATUS')?.value.trim().toUpperCase() === 'CANCELLED') { issue('malformed', 'is cancelled, so it is not a fixed point'); continue; }
    if (ev.props.get('TRANSP')?.value.trim().toUpperCase() === 'TRANSPARENT') { issue('malformed', 'is marked as free time (transparent), so it is not a fixed point'); continue; }
    if (ev.recurrence) { issue('recurrence', 'repeats, and recurring events are not imported'); continue; }
    if (uid !== null) {
      if (seenUids.has(uid)) { issue('malformed', 'has a duplicate UID, so only the first copy was kept'); continue; }
      seenUids.add(uid);
    }
    if (!terminated) { issue('malformed', 'is missing END:VEVENT'); continue; }
    const dtstart = ev.props.get('DTSTART');
    if (!dtstart) { issue('malformed', 'has no DTSTART'); continue; }
    const s = parseDateTime(dtstart);
    if (s.kind === 'issue') { issue(s.reason, s.why); continue; }

    let endMs: number;
    const dtend = ev.props.get('DTEND');
    const dur = ev.props.get('DURATION');
    if (dtend) {
      const e = parseDateTime(dtend);
      if (e.kind === 'issue') { issue(e.reason, e.why); continue; }
      endMs = e.epochMs;
    } else if (dur) {
      const dms = parseDuration(dur.value);
      if (dms === null) { issue('malformed', 'has an unreadable DURATION'); continue; }
      endMs = addDuration(s, dms);
    } else { issue('malformed', 'has neither DTEND nor DURATION'); continue; }
    if (endMs <= s.epochMs) { issue('malformed', 'ends at or before it starts'); continue; }

    const startMin = Math.round(instantToMinute(day, s.epochMs));
    const endMin = Math.round(instantToMinute(day, endMs));
    if (endMin <= 0 || startMin >= day.lengthMin) { skipped.outsideDay += 1; continue; }
    const cs = Math.max(0, startMin);
    const ce = Math.min(day.lengthMin, endMin);
    if (ce <= cs) { issue('malformed', 'is shorter than one minute'); continue; }
    if (anchors.length >= MAX_EVENTS) {
      if (!capReported) {
        bad(null, `Only the first ${MAX_EVENTS} events were imported; the rest were ignored.`);
        capReported = true;
      }
      continue;
    }
    // Deterministic ids. A UID names the event (duplicates were dropped above); without one, the
    // content does. Identical UID-less copies, or a hash collision, get an ordinal so ids stay unique.
    const stem = `ics-${fnv1a(uid !== null ? `${uid}\n${dtstart.value}` : `\n${dtstart.value}\n${dtend?.value ?? ''}\n${dur?.value ?? ''}\n${ev.summary ?? ''}`)}`;
    let id = stem;
    for (let n = 2; usedIds.has(id); n += 1) id = `${stem}-${n}`;
    usedIds.add(id);
    anchors.push({
      id,
      title: tidy(ev.summary),
      startMin: cs,
      endMin: ce,
      source: 'ics',
    });
  }
  return done();
}

function sortAnchors(a: Anchor[]): Anchor[] {
  return [...a].sort((x, y) => x.startMin - y.startMin || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
}

// ---------------------------------------------------------------- export

export const escapeText = (s: string): string =>
  s.replace(/\r\n|\r|\n/g, '\n').replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\n/g, '\\n');

/** Folds at 75 octets (UTF-8), never splitting a code point. */
export function fold(line: string): string {
  const enc = new TextEncoder();
  const out: string[] = [];
  let cur = '';
  let bytes = 0;
  let limit = 75;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (bytes + n > limit) {
      out.push(cur);
      cur = ' ';
      bytes = 1;
      limit = 75;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join('\r\n');
}

const basic = (i: InstantISO): string => i.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

function exportIcs(doc: ScheduleDoc): string {
  const h = doc.horizon;
  const stamp = basic(h.startInstant);
  const lines: string[] = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Jelly Timeline//EN', 'CALSCALE:GREGORIAN'];
  const event = (id: string, title: string, startMin: number, endMin: number, kind: 'anchor' | 'block'): void => {
    lines.push(
      'BEGIN:VEVENT',
      `UID:${escapeText(id)}@jelly-timeline.local`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${basic(minuteToInstant(h, startMin))}`,
      `DTEND:${basic(minuteToInstant(h, endMin))}`,
      `SUMMARY:${escapeText(title)}`,
      `X-JELLY-KIND:${kind}`,
      'END:VEVENT',
    );
  };
  for (const a of doc.anchors) event(a.id, a.title, a.startMin, a.endMin, 'anchor');

  const titles = new Map(doc.tasks.map((t) => [t.id, t.title]));
  const byTask = new Map<string, typeof doc.allocations[number][]>();
  for (const al of doc.allocations) byTask.set(al.taskId, [...(byTask.get(al.taskId) ?? []), al]);
  for (const al of doc.allocations) {
    const group = [...(byTask.get(al.taskId) ?? [])].sort((x, y) => x.startMin - y.startMin || (x.id < y.id ? -1 : 1));
    const base = titles.get(al.taskId) ?? al.taskId;
    const title = group.length > 1 ? `${base} (part ${group.findIndex((g) => g.id === al.id) + 1} of ${group.length})` : base;
    event(al.id, title, al.startMin, al.endMin, 'block');
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

export const icsCalendar: CalendarPort = {
  id: 'ics',
  enabled: true,
  importAnchors: (source, day) => Promise.resolve(importIcs(source, day)),
  exportDay: (doc) => Promise.resolve(exportIcs(doc)),
};
