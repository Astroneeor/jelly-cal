import type { Horizon, Minutes } from '../domain/types';

const formatters = new Map<string, Intl.DateTimeFormat>();

/** Wall-clock label for a horizon offset, derived from the instant and the zone (DST-safe). */
export function clockLabel(h: Pick<Horizon, 'startInstant' | 'zone'>, min: Minutes): string {
  let f = formatters.get(h.zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', { timeZone: h.zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    formatters.set(h.zone, f);
  }
  return f.format(new Date(Date.parse(h.startInstant) + min * 60_000));
}

export function duration(min: Minutes): string {
  const m = Math.abs(min);
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h === 0) return `${r} min`;
  return r === 0 ? `${h} h` : `${h} h ${r}`;
}

export function signedDuration(min: Minutes): string {
  return `${min < 0 ? '−' : '+'}${duration(min)}`;
}
