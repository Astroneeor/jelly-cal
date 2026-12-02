import { beforeEach, describe, expect, it } from 'vitest';
import { calendarApiId } from '../src/google/mapping';
import { eventsResource, windowFor } from '../src/sync/calendar';
import { harness, NOW, timed, USER_A, USER_B, type Harness } from './support';

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
let h: Harness;
const rows = async (cal = 'primary@x') => (await h.store.server((tx) => tx.calendars(USER_A))).length >= 0
  ? (h.mem ? [...h.mem.s.events.values()].filter((e) => e.ownerId === USER_A && e.calendarId === cal) : [])
  : [];
const ids = async (cal = 'primary@x') => (await rows(cal)).map((r) => r.googleId).sort();

beforeEach(async () => {
  h = harness();
  h.google.addCalendar({ id: 'primary@x', primary: true, summary: 'Me', timeZone: 'UTC' });
  h.google.addCalendar({ id: 'work@x', selected: true, summary: 'Work' });
  h.google.addCalendar({ id: 'holidays#x', hidden: true, accessRole: 'reader', summary: 'Holidays' });
  h.google.addCalendar({ id: 'shared@x', selected: false, accessRole: 'reader', summary: 'Shared' });
  h.google.put('primary@x', { id: 'a', ...timed(iso(NOW + 2 * 3600_000), iso(NOW + 3 * 3600_000), { summary: 'Dentist' }) });
  h.google.put('primary@x', { id: 'b', summary: 'Trip', start: { date: '2026-12-10' }, end: { date: '2026-12-12' } });
  h.google.put('primary@x', { id: 'old', ...timed(iso(NOW - 90 * DAY), iso(NOW - 90 * DAY + 3600_000)) });
  h.google.put('primary@x', { id: 'far', ...timed(iso(NOW + 401 * DAY + 3600_000), iso(NOW + 401 * DAY + 7200_000)) });
  h.google.put('primary@x', { id: 'standup', recurrence: ['RRULE:FREQ=DAILY;COUNT=5'], ...timed(iso(NOW + 9 * 3600_000), iso(NOW + 9.25 * 3600_000), { summary: 'Standup' }) });
  await h.connect(USER_A);
});

describe('calendar list', () => {
  it('mirrors every calendar incl. hidden ones, preselecting primary and those shown in Google', async () => {
    await h.calendars.syncCalendarList(USER_A);
    expect(h.google.calls.some((c) => c.includes('/users/me/calendarList') && c.includes('showHidden=true'))).toBe(true);
    const cals = await h.store.server((tx) => tx.calendars(USER_A));
    const by = Object.fromEntries(cals.map((c) => [c.googleId, c]));
    expect(Object.keys(by).sort()).toEqual(['holidays#x', 'primary@x', 'shared@x', 'work@x']);
    expect(by['primary@x']!.selected).toBe(true);
    expect(by['work@x']!.selected).toBe(true);
    expect(by['holidays#x']!.selected).toBe(false);
    expect(by['holidays#x']!.hiddenInGoogle).toBe(true);
    expect(by['shared@x']!.selected).toBe(false);
  });

  it('keeps the user selection on later syncs, removes vanished calendars (and their events), publishes changes', async () => {
    await h.calendars.syncCalendarList(USER_A);
    await h.store.user({ userId: USER_A, claims: {} }, (tx) => tx.updateCalendar('shared@x', { selected: true }));
    await h.calendars.syncCalendar(USER_A, 'primary@x');
    h.google.cals.delete('primary@x');
    h.google.cals.get('work@x')!.entry.summary = 'Work (renamed)';
    h.published.clear();
    const r = await h.calendars.syncCalendarList(USER_A);
    expect(r.removed).toEqual(['primary@x']);
    const cals = await h.store.server((tx) => tx.calendars(USER_A));
    expect(cals.find((c) => c.googleId === 'shared@x')!.selected).toBe(true);
    expect(await ids()).toEqual([]);
    expect(await h.store.server((tx) => tx.syncState(USER_A, eventsResource('primary@x')))).toBeNull();
    const msgs = h.published.get(USER_A) ?? [];
    expect(msgs).toContainEqual({ type: 'events-changed', calendarId: calendarApiId('primary@x') });
    expect(msgs).toContainEqual({ type: 'events-changed', calendarId: calendarApiId('work@x') });
  });
});

describe('event mirror', () => {
  beforeEach(async () => { await h.calendars.syncCalendarList(USER_A); h.google.calls.length = 0; h.published.clear(); });

  it('full sync: syncToken from an unbounded singleEvents=false pass, then expanded instances of the window', async () => {
    const r = await h.calendars.syncCalendar(USER_A, 'primary@x');
    expect(r.mode).toBe('full');
    const evCalls = h.google.calls.filter((c) => c.includes('/events'));
    expect(evCalls[0]).toContain('singleEvents=false');
    expect(evCalls[0]).not.toContain('timeMin');
    expect(evCalls.some((c) => c.includes('pageToken=2'))).toBe(true); // paged through
    const win = windowFor(NOW);
    const windowed = evCalls.find((c) => c.includes('singleEvents=true'))!;
    expect(windowed).toContain(`timeMin=${encodeURIComponent(win.start)}`);
    expect(windowed).toContain(`timeMax=${encodeURIComponent(win.end)}`);
    const got = await ids();
    expect(got).toContain('a');
    expect(got).toContain('b');
    expect(got).not.toContain('old');
    expect(got).not.toContain('far');
    expect(got.filter((i) => i.startsWith('standup_'))).toHaveLength(5);
    const inst = (await rows()).find((x) => x.googleId.startsWith('standup_'))!;
    expect(inst.recurringEventId).toBe('standup');
    const st = await h.store.server((tx) => tx.syncState(USER_A, eventsResource('primary@x')));
    expect(st?.syncToken).toMatch(/^st:/);
    expect(st?.windowStart).toBe(win.start);
    expect(h.published.get(USER_A)).toContainEqual({ type: 'events-changed', calendarId: calendarApiId('primary@x') });
  });

  it('incremental: syncToken + singleEvents=false, no time bounds; upserts, deletions, nothing else re-fetched', async () => {
    await h.calendars.syncCalendar(USER_A, 'primary@x');
    h.google.calls.length = 0;
    h.google.put('primary@x', { id: 'a', summary: 'Dentist (moved)' });
    h.google.put('primary@x', { id: 'c', ...timed(iso(NOW + 5 * DAY), iso(NOW + 5 * DAY + 3600_000), { summary: 'New' }) });
    h.google.remove('primary@x', 'b');
    const r = await h.calendars.syncCalendar(USER_A, 'primary@x');
    expect(r).toEqual({ changed: true, mode: 'incremental' });
    expect(h.google.calls).toHaveLength(1);
    expect(h.google.calls[0]).toContain('syncToken=');
    expect(h.google.calls[0]).toContain('singleEvents=false');
    expect(h.google.calls[0]).not.toContain('timeMin');
    const got = await rows();
    expect(got.find((x) => x.googleId === 'a')!.title).toBe('Dentist (moved)');
    expect(got.some((x) => x.googleId === 'c')).toBe(true);
    expect(got.some((x) => x.googleId === 'b')).toBe(false);
  });

  it('an empty incremental batch changes nothing and publishes nothing', async () => {
    await h.calendars.syncCalendar(USER_A, 'primary@x');
    h.published.clear();
    const r = await h.calendars.syncCalendar(USER_A, 'primary@x');
    expect(r.changed).toBe(false);
    expect(h.published.get(USER_A)).toBeUndefined();
  });

  it('a changed recurring master re-fetches that series in the window (events.instances) and replaces its rows', async () => {
    await h.calendars.syncCalendar(USER_A, 'primary@x');
    h.google.calls.length = 0;
    h.google.put('primary@x', { id: 'standup', ...timed(iso(NOW + 10 * 3600_000), iso(NOW + 10.5 * 3600_000), { summary: 'Standup v2' }), recurrence: ['RRULE:FREQ=DAILY;COUNT=3'] });
    await h.calendars.syncCalendar(USER_A, 'primary@x');
    const inst = h.google.calls.find((c) => c.includes('/events/standup/instances'))!;
    expect(inst).toContain('timeMin=');
    const series = (await rows()).filter((x) => x.recurringEventId === 'standup');
    expect(series).toHaveLength(3);
    expect(series.every((x) => x.title === 'Standup v2')).toBe(true);
    expect(series.every((x) => x.startAt!.endsWith('T10:00:00.000Z'))).toBe(true);
  });

  it('a cancelled instance drops only that row; a modified instance (exception) is upserted', async () => {
    await h.calendars.syncCalendar(USER_A, 'primary@x');
    const all = (await ids()).filter((i) => i.startsWith('standup_'));
    const [first, second] = all;
    h.google.put('primary@x', { id: second!, recurringEventId: 'standup', ...timed(iso(NOW + DAY + 11 * 3600_000), iso(NOW + DAY + 12 * 3600_000), { summary: 'Standup (late)' }) });
    h.google.remove('primary@x', first!);
    await h.calendars.syncCalendar(USER_A, 'primary@x');
    const got = await rows();
    expect(got.some((x) => x.googleId === first)).toBe(false);
    expect(got.find((x) => x.googleId === second)!.title).toBe('Standup (late)');
    expect(got.filter((x) => x.recurringEventId === 'standup')).toHaveLength(4);
  });

  it('a deleted series removes all its instances', async () => {
    await h.calendars.syncCalendar(USER_A, 'primary@x');
    h.google.remove('primary@x', 'standup');
    await h.calendars.syncCalendar(USER_A, 'primary@x');
    expect((await ids()).filter((i) => i.startsWith('standup'))).toEqual([]);
  });

  it('410 Gone on the sync token triggers a full resync of that calendar', async () => {
    await h.calendars.syncCalendar(USER_A, 'primary@x');
    h.google.tokensValidFrom = Number.MAX_SAFE_INTEGER;
    h.google.put('primary@x', { id: 'd', ...timed(iso(NOW + DAY), iso(NOW + DAY + 3600_000)) });
    h.google.tokensValidFrom = h.google.seq + 1;
    const r = await h.calendars.syncCalendar(USER_A, 'primary@x');
    expect(r.mode).toBe('full');
    expect(await ids()).toContain('d');
    const st = await h.store.server((tx) => tx.syncState(USER_A, eventsResource('primary@x')));
    expect(Number(st!.syncToken!.slice(3))).toBeGreaterThanOrEqual(h.google.tokensValidFrom - 1);
  });

  it('the window rolls daily: rows that fell out are dropped, newly covered days fetched', async () => {
    h.google.put('primary@x', { id: 'early', ...timed(iso(NOW - 59.5 * DAY), iso(NOW - 59.5 * DAY + 3600_000)) });
    await h.calendars.syncCalendar(USER_A, 'primary@x');
    expect(await ids()).toContain('early');
    expect(await ids()).not.toContain('far');
    h.clock.now = NOW + 2 * DAY;
    h.google.calls.length = 0;
    await h.calendars.syncCalendar(USER_A, 'primary@x');
    const got = await ids();
    expect(got).toContain('far');
    expect(got).not.toContain('early');
    const old = windowFor(NOW);
    const roll = h.google.calls.find((c) => c.includes('singleEvents=true'))!;
    expect(roll).toContain(`timeMin=${encodeURIComponent(old.end)}`);
    const st = await h.store.server((tx) => tx.syncState(USER_A, eventsResource('primary@x')));
    expect(st!.windowStart).toBe(windowFor(NOW + 2 * DAY).start);
  });

  it('deselected calendars keep no mirrored copies', async () => {
    await h.calendars.syncCalendar(USER_A, 'primary@x');
    await h.store.user({ userId: USER_A, claims: {} }, (tx) => tx.updateCalendar('primary@x', { selected: false }));
    const r = await h.calendars.syncCalendar(USER_A, 'primary@x');
    expect(r.mode).toBe('skipped');
    expect(await ids()).toEqual([]);
  });

  it('an unreadable calendar is marked error without touching the others', async () => {
    h.google.failures.push({ re: /work%40x\/events/, status: 403, reason: 'forbidden', times: 5 });
    await h.worker.run(USER_A, { kind: 'all' });
    const cals = await h.store.server((tx) => tx.calendars(USER_A));
    expect(cals.find((c) => c.googleId === 'work@x')!.syncStatus).toBe('error');
    expect(cals.find((c) => c.googleId === 'primary@x')!.syncStatus).toBe('idle');
    expect(await ids()).toContain('a');
    const st = await h.store.server((tx) => tx.syncState(USER_A, eventsResource('work@x')));
    expect(st?.lastError).toBe('forbidden:403');
  });

  it('another user sees none of it', async () => {
    await h.calendars.syncCalendar(USER_A, 'primary@x');
    const other = await h.store.user({ userId: USER_B, claims: {} }, (tx) => tx.events(iso(NOW - 100 * DAY), iso(NOW + 400 * DAY)));
    expect(other).toEqual([]);
  });
});

describe('worker', () => {
  it('pollAll syncs every connected user: calendar list, selected calendars, channels, tasks', async () => {
    h.google.taskLists.set('L1', { list: { id: 'L1', title: 'My Tasks' }, tasks: [{ id: 't1', title: 'Write report' }] });
    await h.worker.pollAll();
    expect(await ids()).toContain('a');
    expect(await ids('work@x')).toEqual([]);
    expect(h.google.channels.map((c) => c.kind).sort()).toEqual(['calendarList', 'events', 'events']);
    const tasks = await h.store.server((tx) => tx.task(USER_A, 't1'));
    expect(tasks?.title).toBe('Write report');
  });

  it('stops for a user whose grant was revoked and marks needs_reconnect', async () => {
    for (const r of h.google.refreshTokens.values()) r.valid = false;
    await h.worker.pollAll();
    expect((await h.conns.status(USER_A)).status).toBe('needs_reconnect');
    expect(h.published.get(USER_A)).toContainEqual({ type: 'google-status' });
    h.google.calls.length = 0;
    await h.worker.pollAll();
    expect(h.google.calls).toEqual([]); // no longer polled
  });

  it('skips calendar sync when the calendar scopes were not granted', async () => {
    await h.connect(USER_A, ['openid', 'https://www.googleapis.com/auth/tasks.readonly']);
    await h.worker.run(USER_A, { kind: 'all' });
    expect(h.google.calls.some((c) => c.includes('calendar/v3'))).toBe(false);
  });
});
