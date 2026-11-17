import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { buildEvent, draftFromOccurrence, draftFromRange, repeatKeyOf } from '../../src/cal/editing';
import type { CalEvent } from '../../src/cal/model';
import { expandEvent } from '../../src/cal/recurrence';
import { openIdbStorage, openMemoryStorage } from '../../src/cal/storage';

const Z = 'America/Toronto';
const ctx = { base: null, occ: null, newId: () => 'new1', source: 'local' as const };
const t = (d: string, h: string) => Date.parse(`${d}T${h}:00Z`);

describe('editor drafts', () => {
  it('builds a timed event in the display zone', () => {
    const d = draftFromRange(t('2026-11-17', '15:00'), t('2026-11-17', '16:00'), false, Z, 'local:work');
    expect(d.startTime).toBe('10:00');
    const r = buildEvent({ ...d, title: 'Focus' }, Z, ctx);
    expect(r.ok && r.event).toMatchObject({ id: 'new1', title: 'Focus', start: '2026-11-17T15:00:00.000Z', end: '2026-11-17T16:00:00.000Z', allDay: false });
  });
  it('rejects an end before the start', () => {
    const d = draftFromRange(t('2026-11-17', '15:00'), t('2026-11-17', '16:00'), false, Z, 'local:work');
    expect(buildEvent({ ...d, endTime: '09:00' }, Z, ctx).ok).toBe(false);
  });
  it('stores all-day end as exclusive', () => {
    const d = { ...draftFromRange(t('2026-11-17', '05:00'), t('2026-11-18', '05:00'), true, Z, 'local:work'), endDate: '2026-11-19' };
    const r = buildEvent(d, Z, ctx);
    expect(r.ok && r.event).toMatchObject({ allDay: true, start: '2026-11-17', end: '2026-11-20' });
  });
  it('shifts a whole local series when one occurrence is edited', () => {
    const base: CalEvent = { id: 's', calendarId: 'local:work', source: 'local', title: 'Sync', allDay: false, start: '2026-11-02T15:00:00.000Z', end: '2026-11-02T16:00:00.000Z', tz: Z, recurrence: { freq: 'WEEKLY', interval: 1, byDay: [1] } };
    const occ = expandEvent(base, t('2026-11-16', '00:00'), t('2026-11-17', '00:00'), Z)[0]!;
    const d = { ...draftFromOccurrence(occ, Z), startTime: '11:00', endTime: '12:00' };
    const r = buildEvent(d, Z, { ...ctx, base, occ });
    expect(r.ok && r.event.start).toBe('2026-11-02T16:00:00.000Z');
  });
  it('maps rules to the repeat menu', () => {
    expect(repeatKeyOf(undefined)).toBe('none');
    expect(repeatKeyOf({ freq: 'WEEKLY', interval: 1, byDay: [1, 2, 3, 4, 5] })).toBe('weekdays');
    expect(repeatKeyOf({ freq: 'DAILY', interval: 3 })).toBe('custom');
  });
});

describe('local storage', () => {
  it('persists events across reopen (IndexedDB)', async () => {
    const a = await openIdbStorage('t-persist');
    const ev: CalEvent = { id: 'e', calendarId: 'local:personal', source: 'local', title: 'Kept', allDay: false, start: '2026-11-17T15:00:00.000Z', end: '2026-11-17T16:00:00.000Z', tz: Z };
    await a.save('events', [ev]);
    const b = await openIdbStorage('t-persist');
    expect((await b.load()).events).toEqual([ev]);
    expect((await b.load()).calendars.length).toBeGreaterThan(0);
  });
  it('memory storage round trips', async () => {
    const m = openMemoryStorage();
    await m.save('jelly', [{ id: 'j', title: 'x', date: '2026-11-17', targetMin: 30, minMin: 15, maxMin: 60, done: false }]);
    expect((await m.load()).jelly).toHaveLength(1);
  });
});
