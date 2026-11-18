/** Time zone helpers for the extra hour gutters: the zone list, short names, offsets and the hour labels of one gutter. */
import { instantAt, localDateOf, minLabel, wallMinutes } from './dates';
import { isValidZone } from '../time/zone';

/** Used when the browser cannot list IANA zones itself. */
export const FALLBACK_ZONES: readonly string[] = [
  'UTC', 'America/Anchorage', 'America/Argentina/Buenos_Aires', 'America/Bogota', 'America/Chicago', 'America/Denver', 'America/Halifax', 'America/Los_Angeles',
  'America/Mexico_City', 'America/New_York', 'America/Sao_Paulo', 'America/St_Johns', 'America/Toronto', 'America/Vancouver', 'Africa/Cairo', 'Africa/Johannesburg',
  'Africa/Lagos', 'Africa/Nairobi', 'Asia/Baghdad', 'Asia/Bangkok', 'Asia/Dhaka', 'Asia/Dubai', 'Asia/Hong_Kong', 'Asia/Jakarta', 'Asia/Jerusalem', 'Asia/Karachi',
  'Asia/Kolkata', 'Asia/Manila', 'Asia/Riyadh', 'Asia/Seoul', 'Asia/Shanghai', 'Asia/Singapore', 'Asia/Tehran', 'Asia/Tokyo', 'Atlantic/Reykjavik',
  'Australia/Adelaide', 'Australia/Brisbane', 'Australia/Perth', 'Australia/Sydney', 'Europe/Amsterdam', 'Europe/Athens', 'Europe/Berlin', 'Europe/Dublin',
  'Europe/Istanbul', 'Europe/Lisbon', 'Europe/London', 'Europe/Madrid', 'Europe/Moscow', 'Europe/Paris', 'Europe/Rome', 'Europe/Zurich', 'Pacific/Auckland', 'Pacific/Honolulu',
];

export function listZones(): readonly string[] {
  try {
    const z = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone');
    if (z && z.length) return z.includes('UTC') ? z : ['UTC', ...z];
  } catch { /* fall through */ }
  return FALLBACK_ZONES;
}

/** Case-insensitive match on any part of the name, with "_" and "/" treated as spaces. Best (prefix) matches first. */
export function searchZones(query: string, zones: readonly string[], exclude: readonly string[] = [], limit = 40): string[] {
  const q = query.trim().toLowerCase().replace(/[_/]/g, ' ');
  const out = zones.filter((z) => !exclude.includes(z) && (q === '' || z.toLowerCase().replace(/[_/]/g, ' ').includes(q)));
  if (q) out.sort((a, b) => Number(!zoneCity(a).toLowerCase().startsWith(q)) - Number(!zoneCity(b).toLowerCase().startsWith(q)));
  return out.slice(0, limit);
}

export const zoneCity = (zone: string): string => (zone.split('/').pop() ?? zone).replace(/_/g, ' ');

export function zoneShort(zone: string, ms: number): string {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'short' }).formatToParts(new Date(ms)).find((p) => p.type === 'timeZoneName')?.value ?? zone;
  } catch { return zone; }
}

/** Offset from UTC in minutes at an instant. */
export function offsetMin(zone: string, ms: number): number {
  const d = new Date(ms);
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(d);
  const g = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const asUtc = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second'));
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60_000);
}

/** "UTC+5:30", "UTC-5". */
export function offsetLabel(zone: string, ms: number): string {
  const o = offsetMin(zone, ms);
  const a = Math.abs(o);
  return `UTC${o < 0 ? '-' : '+'}${Math.floor(a / 60)}${a % 60 ? `:${String(a % 60).padStart(2, '0')}` : ''}`;
}

/** What the clock in `zone` shows at the instant when it is `min` minutes after midnight of `date` in `primary`. `dayShift` is -1, 0 or 1. */
export function gutterLabel(date: string, min: number, primary: string, zone: string, hour12: boolean): { text: string; dayShift: number } {
  const ms = instantAt(date, min, primary);
  const d = localDateOf(ms, zone);
  const shift = d === date ? 0 : d > date ? 1 : -1;
  return { text: minLabel(wallMinutes(ms, zone), hour12), dayShift: shift };
}

/** The same instant in each zone, for a hover title: "10:00 – 11:00 EST · 15:00 – 16:00 GMT". */
export function rangeInZones(startMs: number, endMs: number, zones: readonly string[], hour12: boolean): string {
  return zones.filter(isValidZone).map((z) => `${minLabel(wallMinutes(startMs, z), hour12)} – ${minLabel(wallMinutes(endMs, z), hour12)} ${zoneShort(z, startMs)} (${offsetLabel(z, startMs)})`).join('\n');
}
