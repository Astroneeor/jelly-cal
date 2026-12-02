/**
 * Prefs: one JSON document per user. Known keys are validated; unknown keys are kept (bounded) so the web app can
 * add a setting without a server release. GET always returns every known key, defaults filled in.
 */
import { z } from 'zod';

const isZone = (tz: string) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } };
const zone = z.string().max(64).refine(isZone, 'unknown time zone');
const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const DEFAULT_PREFS = {
  view: 'week',
  theme: 'system',
  weekStart: 1,
  hour12: false,
  zone: 'UTC',
  sidebar: true,
  jelly: true,
  workStart: '09:00',
  workEnd: '17:00',
  hiddenCalendars: [] as string[],
  defaultCalendarId: '',
  extraZones: [] as string[],
  calendarColors: {} as Record<string, string>,
};
export type Prefs = typeof DEFAULT_PREFS & Record<string, unknown>;

const known = {
  view: z.string().regex(/^[a-z0-9-]{1,20}$/),
  theme: z.enum(['light', 'dark', 'system']),
  weekStart: z.union([z.literal(0), z.literal(1)]),
  hour12: z.boolean(),
  zone,
  sidebar: z.boolean(),
  jelly: z.boolean(),
  workStart: HHMM,
  workEnd: HHMM,
  hiddenCalendars: z.array(z.string().max(2000)).max(500),
  defaultCalendarId: z.string().max(2000),
  extraZones: z.array(zone).max(6),
  calendarColors: z.record(z.string().max(2000), z.string().regex(/^#[0-9a-fA-F]{6}$/)),
};

export const prefsPatchSchema = z
  .looseObject(Object.fromEntries(Object.entries(known).map(([k, v]) => [k, v.optional()])) as { [K in keyof typeof known]: z.ZodOptional<(typeof known)[K]> })
  .refine((o) => Object.keys(o).length <= 64, 'too many keys')
  .refine((o) => JSON.stringify(o).length <= 16_384, 'prefs too large');

/** Stored document (possibly old or partial) → full Prefs. Invalid stored values fall back to defaults. */
export function normalizePrefs(stored: Record<string, unknown> | null): Prefs {
  const out: Record<string, unknown> = { ...DEFAULT_PREFS };
  for (const [k, v] of Object.entries(stored ?? {})) {
    if (v === undefined) continue;
    const schema = (known as Record<string, z.ZodType>)[k];
    if (!schema) { out[k] = v; continue; }
    const r = schema.safeParse(v);
    if (r.success) out[k] = r.data;
  }
  return out as Prefs;
}
