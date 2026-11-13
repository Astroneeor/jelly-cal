import { durationText } from '../domain/solve';
import type { Gap, Horizon, Minutes, SolveInput } from '../domain/types';
import { clockLabel } from '../time/zone';

export const duration = durationText;
export const signedDuration = (min: Minutes): string => `${min < 0 ? '−' : '+'}${durationText(min)}`;
export const range = (h: Pick<Horizon, 'startInstant' | 'zone'>, s: Minutes, e: Minutes): string => `${clockLabel(h, s)}–${clockLabel(h, e)}`;

/** A gap is always shown by its neighbours, never by its id (ADR-0003). */
export function gapLabel(gap: Gap, input: Pick<SolveInput, 'anchors'>): string {
  const title = (id: string | null, edge: string) => (id ? (input.anchors.find((a) => a.id === id)?.title ?? id) : edge);
  return `${title(gap.afterAnchorId, 'Start of day')} → ${title(gap.beforeAnchorId, 'end of day')}`;
}

export function dayTitle(date: string, zone: string): { weekday: string; long: string } {
  const noon = new Date(`${date}T12:00:00Z`);
  const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...o }).format(noon);
  return { weekday: f({ weekday: 'long' }), long: `${f({ weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })} · ${zone.replace(/_/g, ' ')}` };
}
