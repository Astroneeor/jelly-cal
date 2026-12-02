import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { memoryCache, openCache, type CacheSnapshot } from '../../src/api/cache';

const snap = (title: string): CacheSnapshot => ({
  savedAt: 1, from: '2026-11-30T05:00:00.000Z', to: '2026-12-07T05:00:00.000Z',
  calendars: [{ id: 'c', name: 'Personal', color: '#33b679', readOnly: false, primary: true, hiddenInGoogle: false, selected: true, sync: 'idle' }],
  events: [{ id: 'e', calendarId: 'c', source: 'google', title, allDay: false, start: '2026-12-01T15:00:00.000Z', end: '2026-12-01T16:00:00.000Z', tz: 'UTC', etag: '"e1"' }],
  tasks: { lists: [], tasks: [] }, jelly: [], prefs: null, me: null,
});

describe('offline cache', () => {
  it('round trips a snapshot in IndexedDB, one per user, and clears', async () => {
    const c = await openCache('jt-test-1');
    expect(c.kind).toBe('idb');
    expect(await c.load('u1')).toBeNull();
    await c.save('u1', snap('A'));
    await c.save('u2', snap('B'));
    expect((await c.load('u1'))!.events[0]!.title).toBe('A');
    expect((await c.load('u2'))!.events[0]!.title).toBe('B');
    await c.save('u1', snap('C'));
    expect((await c.load('u1'))!.events[0]!.title).toBe('C');
    await c.clear('u1');
    expect(await c.load('u1')).toBeNull();
    expect(await c.load('u2')).not.toBeNull();
    // survives reopening
    const again = await openCache('jt-test-1');
    expect((await again.load('u2'))!.events[0]!.title).toBe('B');
  });

  it('memory fallback behaves the same and copies values', async () => {
    const c = memoryCache();
    const s = snap('A');
    await c.save('u', s);
    const got = (await c.load('u'))!;
    expect(got).toEqual(s);
    expect(got).not.toBe(s);
    await c.clear('u');
    expect(await c.load('u')).toBeNull();
  });
});
