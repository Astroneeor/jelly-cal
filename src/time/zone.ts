/**
 * All zone and instant conversion (ADR-0002). Built on Intl.DateTimeFormat only: no date library,
 * never the host zone, never Intl.supportedValuesOf (F-03).
 */
import type { Horizon, IanaZone, InstantISO, Minutes } from '../domain/types';

const MIN_MS = 60_000;
const DAY_MS = 86_400_000;
const MAX_HORIZON_MIN = 36 * 60;

const partsFormatters = new Map<string, Intl.DateTimeFormat>();
const labelFormatters = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(zone: string): Intl.DateTimeFormat {
  let f = partsFormatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    partsFormatters.set(zone, f);
  }
  return f;
}

function labelFormatter(zone: string): Intl.DateTimeFormat {
  let f = labelFormatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    labelFormatters.set(zone, f);
  }
  return f;
}

/** A zone is valid if an Intl.DateTimeFormat can be constructed for it (never list membership). */
export function isValidZone(zone: string): boolean {
  if (typeof zone !== 'string' || zone.length === 0) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

function wallParts(epochMs: number, zone: string): { y: number; mo: number; d: number; h: number; mi: number; s: number } {
  const parts = partsFormatter(zone).formatToParts(new Date(epochMs));
  const get = (t: string): number => Number(parts.find((p) => p.type === t)?.value);
  return { y: get('year'), mo: get('month'), d: get('day'), h: get('hour'), mi: get('minute'), s: get('second') };
}

/** UTC offset of the zone at that instant, in minutes east of UTC. */
export function offsetMinutes(epochMs: number, zone: IanaZone): number {
  const sec = Math.floor(epochMs / 1000) * 1000;
  const p = wallParts(sec, zone);
  const asUtc = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s);
  return Math.round((asUtc - sec) / MIN_MS);
}

const pad = (n: number, w = 2): string => String(n).padStart(w, '0');

/** 'YYYY-MM-DD' of the instant in the zone. */
export function localDateOf(epochMs: number, zone: IanaZone): string {
  const p = wallParts(epochMs, zone);
  return `${pad(p.y, 4)}-${pad(p.mo)}-${pad(p.d)}`;
}

function parseDate(date: string): { y: number; mo: number; d: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1000) return null;
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null;
  return { y, mo, d };
}

function parseHhmm(hhmm: string): { h: number; mi: number } | null {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  return { h, mi };
}

/** Pure calendar arithmetic on 'YYYY-MM-DD'. Throws RangeError on a malformed date (programmer error). */
export function addDays(date: string, days: number): string {
  const p = parseDate(date);
  if (!p) throw new RangeError(`bad date: ${date}`);
  const t = new Date(Date.UTC(p.y, p.mo - 1, p.d + days));
  return `${pad(t.getUTCFullYear(), 4)}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

export type WallAdjust = 'none' | 'gap' | 'fold';

/**
 * Wall time -> instant. DST gap: moved forward by the gap size, adjusted:'gap'. DST fold: the EARLIER
 * instant, adjusted:'fold'. Throws RangeError on malformed strings; callers validate user input first.
 */
export function wallToInstant(date: string, hhmm: string, zone: IanaZone): { epochMs: number; adjusted: WallAdjust } {
  const d = parseDate(date);
  const t = parseHhmm(hhmm);
  if (!d || !t) throw new RangeError(`bad wall time: ${date} ${hhmm}`);
  const guess = Date.UTC(d.y, d.mo - 1, d.d, t.h, t.mi);
  const before = offsetMinutes(guess - DAY_MS, zone);
  const after = offsetMinutes(guess + DAY_MS, zone);
  const valid: number[] = [];
  for (const o of new Set([before, after])) {
    const candidate = guess - o * MIN_MS;
    if (offsetMinutes(candidate, zone) === o) valid.push(candidate);
  }
  if (valid.length === 0) return { epochMs: guess - before * MIN_MS, adjusted: 'gap' };
  return { epochMs: Math.min(...valid), adjusted: valid.length > 1 ? 'fold' : 'none' };
}

export type HorizonError =
  | { kind: 'bad-zone' }
  | { kind: 'bad-date' }
  | { kind: 'bad-time' }
  | { kind: 'too-long'; lengthMin: number };

const iso = (epochMs: number): InstantISO => new Date(epochMs).toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * Day window from two local wall times. An end at or before the start means the next calendar day
 * (overnight). Whole day = '00:00','00:00'. Maximum 36 h. Filed under the start date.
 */
export function buildHorizon(spec: {
  date: string; zone: IanaZone; startWall: string; endWall: string;
}): { ok: true; value: Omit<Horizon, 'nowMin'> } | { ok: false; error: HorizonError } {
  if (!isValidZone(spec.zone)) return { ok: false, error: { kind: 'bad-zone' } };
  if (!parseDate(spec.date)) return { ok: false, error: { kind: 'bad-date' } };
  if (!parseHhmm(spec.startWall) || !parseHhmm(spec.endWall)) return { ok: false, error: { kind: 'bad-time' } };
  const start = wallToInstant(spec.date, spec.startWall, spec.zone).epochMs;
  const endDate = spec.endWall <= spec.startWall ? addDays(spec.date, 1) : spec.date;
  const end = wallToInstant(endDate, spec.endWall, spec.zone).epochMs;
  const lengthMin = Math.round((end - start) / MIN_MS);
  if (lengthMin <= 0) return { ok: false, error: { kind: 'bad-time' } };
  if (lengthMin > MAX_HORIZON_MIN) return { ok: false, error: { kind: 'too-long', lengthMin } };
  return {
    ok: true,
    value: { date: spec.date, zone: spec.zone, startInstant: iso(start), endInstant: iso(end), lengthMin },
  };
}

/** null before the horizon starts; clamped to lengthMin once ended; otherwise floor of elapsed minutes. */
export function nowMinFor(h: Pick<Horizon, 'startInstant' | 'lengthMin'>, epochMs: number): Minutes | null {
  const elapsed = (epochMs - Date.parse(h.startInstant)) / MIN_MS;
  if (elapsed < 0) return null;
  if (elapsed >= h.lengthMin) return h.lengthMin;
  return Math.floor(elapsed);
}

export function minuteToInstant(h: Pick<Horizon, 'startInstant'>, min: Minutes): InstantISO {
  return iso(Date.parse(h.startInstant) + min * MIN_MS);
}

/** Horizon offset of an instant; may be fractional, negative or past the end. Caller clips. */
export function instantToMinute(h: Pick<Horizon, 'startInstant'>, instant: InstantISO | number): number {
  const ms = typeof instant === 'number' ? instant : Date.parse(instant);
  return (ms - Date.parse(h.startInstant)) / MIN_MS;
}

/** 'HH:MM' (h23) label of a horizon offset, from instant + zone. */
export function clockLabel(h: Pick<Horizon, 'startInstant' | 'zone'>, min: Minutes): string {
  const parts = labelFormatter(h.zone).formatToParts(new Date(Date.parse(h.startInstant) + min * MIN_MS));
  const get = (t: string): string => parts.find((p) => p.type === t)?.value ?? '00';
  return `${get('hour')}:${get('minute')}`;
}

/** e.g. 'UTC−05:00' at that horizon minute (U+2212 minus). */
export function offsetLabel(h: Pick<Horizon, 'startInstant' | 'zone'>, min: Minutes): string {
  const o = offsetMinutes(Date.parse(h.startInstant) + min * MIN_MS, h.zone);
  const a = Math.abs(o);
  return `UTC${o < 0 ? '−' : '+'}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

/**
 * A typed wall time -> horizon minute. Searches the horizon's calendar days in order and returns the first
 * instant inside [start, end] (end inclusive). null if that wall time does not occur inside the horizon.
 */
export function wallToMinute(h: Omit<Horizon, 'nowMin'>, hhmm: string): { min: Minutes; adjusted: WallAdjust } | null {
  if (!parseHhmm(hhmm) || !isValidZone(h.zone) || !parseDate(h.date)) return null;
  const start = Date.parse(h.startInstant);
  const end = Date.parse(h.endInstant);
  const lastDate = localDateOf(end, h.zone);
  let date = localDateOf(start, h.zone);
  for (let i = 0; i < 4; i += 1) {
    const r = wallToInstant(date, hhmm, h.zone);
    if (r.epochMs >= start && r.epochMs <= end) return { min: Math.round((r.epochMs - start) / MIN_MS), adjusted: r.adjusted };
    if (date >= lastDate) break;
    date = addDays(date, 1);
  }
  return null;
}
