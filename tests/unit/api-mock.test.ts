import { describe, expect, it } from 'vitest';
import { mockScenarioFromLocation } from '../../src/api/index';
import { MockApi, parseScenarios, type MockScenario } from '../../src/api/mock';
import { ApiError, type StreamMessage } from '../../src/api/types';

const ZONE = 'America/Toronto';
const NOW = Date.parse('2026-12-01T15:00:00Z'); // Tuesday 10:00 in Toronto
const FROM = '2026-11-30T05:00:00.000Z'; // Monday 00:00
const TO = '2026-12-07T05:00:00.000Z';
const make = (scenario: MockScenario[] = []) => new MockApi({ zone: ZONE, now: () => NOW, scenario });

async function err(p: Promise<unknown>): Promise<ApiError> {
  try { await p; } catch (e) { expect(e).toBeInstanceOf(ApiError); return e as ApiError; }
  throw new Error('expected a rejection');
}

describe('MockApi demo data', () => {
  it('has several calendars, read-only and hidden ones included', async () => {
    const cals = await make().listCalendars();
    expect(cals.length).toBeGreaterThanOrEqual(6);
    expect(cals.filter((c) => c.primary)).toHaveLength(1);
    expect(cals.some((c) => c.readOnly)).toBe(true);
    expect(cals.some((c) => c.hiddenInGoogle && c.selected)).toBe(true);
    expect(cals.some((c) => c.hiddenInGoogle && !c.selected)).toBe(true);
  });

  it('fills this week with recurring instances, one overlap and all-day events', async () => {
    const evs = await make().listEvents(FROM, TO);
    expect(evs.length).toBeGreaterThan(20);
    const standups = evs.filter((e) => e.title === 'Stand-up');
    expect(standups).toHaveLength(5);
    expect(new Set(standups.map((e) => e.recurringEventId))).toEqual(new Set(['standup']));
    expect(standups[0]!.id).toBe('ge_standup_20261130');
    expect(evs.some((e) => e.allDay && e.title === "Mum's birthday")).toBe(true);
    const dr = evs.find((e) => e.title === 'Design review')!;
    const pr = evs.find((e) => e.title === '1:1 with Priya')!;
    expect(Date.parse(pr.start)).toBeLessThan(Date.parse(dr.end));
    expect(evs.every((e) => typeof e.etag === 'string' && e.source === 'google')).toBe(true);
    expect(evs.some((e) => e.location)).toBe(true);
  });

  it('hides unselected calendars until picked', async () => {
    const m = make();
    expect((await m.listEvents(FROM, TO)).some((e) => e.calendarId === 'gc_gym')).toBe(false);
    await m.patchCalendar('gc_gym', { selected: true });
    expect((await m.listEvents(FROM, TO)).some((e) => e.calendarId === 'gc_gym')).toBe(true);
  });

  it('serves tasks of selected lists only, dated and undated', async () => {
    const m = make();
    const t = await m.getTasks();
    expect(t.lists).toHaveLength(3);
    expect(t.tasks.some((x) => x.listId === 'list-studio')).toBe(false);
    expect(t.tasks.some((x) => x.due === '2026-12-01')).toBe(true);
    expect(t.tasks.some((x) => !x.due)).toBe(true);
    expect(t.tasks.some((x) => x.completed)).toBe(true);
    await m.patchTaskList('list-studio', { selected: true });
    expect((await m.getTasks()).tasks.some((x) => x.listId === 'list-studio')).toBe(true);
    expect((await m.listJelly()).map((j) => j.title)).toContain('Write report');
  });

  it('empty scenario has calendars but nothing in them', async () => {
    const m = make(['empty']);
    expect(await m.listEvents(FROM, TO)).toEqual([]);
    expect((await m.getTasks()).tasks).toEqual([]);
    expect(await m.listJelly()).toEqual([]);
  });
});

describe('MockApi writes', () => {
  it('creates, patches with etags and rejects stale etags with the current copy', async () => {
    const m = make();
    const ev = await m.createEvent({ calendarId: 'gc_personal', title: 'Tea', allDay: false, start: '2026-12-02T20:00:00.000Z', end: '2026-12-02T21:00:00.000Z', tz: ZONE });
    const moved = await m.patchEvent(ev.id, { patch: { start: '2026-12-02T21:00:00.000Z', end: '2026-12-02T22:00:00.000Z' }, etag: ev.etag });
    expect(moved.etag).not.toBe(ev.etag);
    const e = await err(m.patchEvent(ev.id, { patch: { title: 'x' }, etag: ev.etag }));
    expect(e.code).toBe('conflict');
    expect((e.current as { etag: string }).etag).toBe(moved.etag);
    expect((await err(m.deleteEvent(ev.id, { etag: ev.etag }))).code).toBe('conflict');
    await m.deleteEvent(ev.id, { etag: moved.etag });
    expect((await err(m.patchEvent(ev.id, { patch: {}, etag: moved.etag }))).code).toBe('not_found');
  });

  it('conflict scenario fails the next patch once, with the moved server copy', async () => {
    const m = make(['conflict']);
    const ev = (await m.listEvents(FROM, TO)).find((x) => x.id === 'ge_dentist')!;
    const e = await err(m.patchEvent(ev.id, { patch: { title: 'Dentist!' }, etag: ev.etag }));
    const cur = e.current as typeof ev;
    expect(e.status).toBe(412);
    expect(cur.title).toBe('Dentist (moved in Google)');
    expect(Date.parse(cur.start) - Date.parse(ev.start)).toBe(1_800_000);
    const ok = await m.patchEvent(ev.id, { patch: { title: 'Dentist!' }, etag: cur.etag });
    expect(ok.title).toBe('Dentist!');
  });

  it('applies recurring scopes to this, following and all instances', async () => {
    const m = make();
    const swims = async () => (await m.listEvents('2026-11-01T00:00:00Z', '2027-02-01T00:00:00Z')).filter((e) => e.title.startsWith('Morning swim') || e.title === 'Laps');
    const all0 = await swims();
    const wed = all0.find((e) => e.id === 'ge_swim_20261202')!;
    await m.patchEvent(wed.id, { patch: { title: 'Laps' }, etag: wed.etag, scope: 'this' });
    let all = await swims();
    expect(all.filter((e) => e.title === 'Laps').map((e) => e.id)).toEqual(['ge_swim_20261202']);

    // following: move an hour later from Friday on, earlier ones untouched
    const fri = all.find((e) => e.id === 'ge_swim_20261204')!;
    const hour = 3_600_000;
    await m.patchEvent(fri.id, { patch: { start: new Date(Date.parse(fri.start) + hour).toISOString(), end: new Date(Date.parse(fri.end) + hour).toISOString() }, etag: fri.etag, scope: 'following' });
    all = await swims();
    const byId = new Map(all.map((e) => [e.id, e]));
    const orig = new Map(all0.map((e) => [e.id, e]));
    expect(Date.parse(byId.get('ge_swim_20261130')!.start)).toBe(Date.parse(orig.get('ge_swim_20261130')!.start));
    expect(Date.parse(byId.get('ge_swim_20261207')!.start) - Date.parse(orig.get('ge_swim_20261207')!.start)).toBe(hour);
    expect(byId.get('ge_swim_20261207')!.recurringEventId).not.toBe('swim');
    expect(byId.get('ge_swim_20261130')!.recurringEventId).toBe('swim');

    // all: rename the original series
    const mon = byId.get('ge_swim_20261130')!;
    await m.patchEvent(mon.id, { patch: { title: 'Morning swim 🏊' }, etag: mon.etag, scope: 'all' });
    all = await swims();
    expect(all.filter((e) => e.recurringEventId === 'swim').every((e) => e.title === 'Morning swim 🏊')).toBe(true);
  });

  it('keeps wall time across DST when shifting a series', async () => {
    const m = make();
    const evs = await m.listEvents('2026-10-20T00:00:00Z', '2026-11-10T00:00:00Z');
    const first = evs.filter((e) => e.recurringEventId === 'swim')[0]!;
    await m.patchEvent(first.id, { patch: { start: new Date(Date.parse(first.start) + 1_800_000).toISOString(), end: first.end }, etag: first.etag, scope: 'all' });
    const after = (await m.listEvents('2026-10-20T00:00:00Z', '2026-11-10T00:00:00Z')).filter((e) => e.recurringEventId === 'swim');
    const local = (iso: string) => new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
    expect(new Set(after.map((e) => local(e.start)))).toEqual(new Set(['07:30']));
  });

  it('deletes by scope', async () => {
    const m = make();
    const range = ['2026-11-01T00:00:00Z', '2027-02-01T00:00:00Z'] as const;
    const ups = (await m.listEvents(...range)).filter((e) => e.recurringEventId === 'deepwork');
    const third = ups[3]!;
    await expect(m.deleteEvent(third.id, { scope: 'this' } as never)).rejects.toMatchObject({ code: 'invalid', status: 400 });
    await m.deleteEvent(third.id, { scope: 'this', etag: third.etag });
    expect((await m.listEvents(...range)).filter((e) => e.recurringEventId === 'deepwork')).toHaveLength(ups.length - 1);
    const fifth = ups[5]!;
    await m.deleteEvent(fifth.id, { scope: 'following', etag: fifth.etag });
    expect((await m.listEvents(...range)).filter((e) => e.recurringEventId === 'deepwork')).toHaveLength(4);
    await m.deleteEvent(ups[0]!.id, { scope: 'all', etag: ups[0]!.etag });
    expect((await m.listEvents(...range)).filter((e) => e.recurringEventId === 'deepwork')).toHaveLength(0);
  });

  it('refuses writes to read-only calendars', async () => {
    const m = make();
    const bday = (await m.listEvents(FROM, TO)).find((e) => e.calendarId === 'gc_birthdays')!;
    expect((await err(m.patchEvent(bday.id, { patch: { title: 'x' }, etag: bday.etag }))).code).toBe('forbidden');
    expect((await err(m.createEvent({ calendarId: 'gc_holidays', title: 'x', allDay: true, start: '2026-12-02', end: '2026-12-03', tz: ZONE }))).code).toBe('forbidden');
  });

  it('commits jelly into a real event and marks it done', async () => {
    const m = make();
    const ev = await m.commitJelly('task', 'task-roadmap', { calendarId: 'gc_work', start: '2026-12-01T19:00:00.000Z', end: '2026-12-01T21:00:00.000Z' });
    expect(ev.title).toBe('Draft Q1 roadmap');
    expect((await m.listEvents(FROM, TO)).some((e) => e.id === ev.id)).toBe(true);
    expect((await m.getTasks()).tasks.find((t) => t.id === 'task-roadmap')!.jelly.done).toBe(true);
    await m.commitJelly('own', 'jelly-report', { calendarId: 'gc_personal', start: '2026-12-01T16:00:00.000Z', end: '2026-12-01T17:30:00.000Z' });
    expect((await m.listJelly()).find((j) => j.id === 'jelly-report')!.done).toBe(true);
  });

  it('updates task jelly and own jelly, null clears', async () => {
    const m = make();
    let t = await m.putTaskJelly('task-plants', { date: '2026-12-03', pinMin: 600, durationMin: 20 });
    expect(t.jelly).toMatchObject({ date: '2026-12-03', pinMin: 600, durationMin: 20 });
    t = await m.putTaskJelly('task-plants', { pinMin: null, window: null });
    expect(t.jelly.pinMin).toBeUndefined();
    expect(t.jelly.window).toBeUndefined();
    const j = await m.createJelly({ title: 'Stretch', date: '2026-12-01', durationMin: 15 });
    expect((await m.patchJelly(j.id, { pinMin: 900 })).pinMin).toBe(900);
    await m.deleteJelly(j.id);
    expect((await m.listJelly()).some((x) => x.id === j.id)).toBe(false);
  });
});

describe('MockApi scenarios and hooks', () => {
  it('notconnected: Google calls fail, own jelly and prefs work', async () => {
    const m = make(['notconnected']);
    expect((await m.me()).google).toEqual({ connected: false, scopes: [], status: 'none' });
    expect((await err(m.listCalendars())).code).toBe('google_not_connected');
    expect((await err(m.listEvents(FROM, TO))).status).toBe(409);
    expect((await err(m.getTasks())).code).toBe('google_not_connected');
    expect(await m.listJelly()).not.toHaveLength(0);
    expect((await m.getPrefs()).zone).toBe(ZONE);
    const { url } = await m.googleConnect('/app');
    expect(url).toContain('mock-google=ok');
    expect((await m.me()).google.status).toBe('ok');
    expect((await m.listCalendars()).length).toBeGreaterThan(0);
  });

  it('reconnect: reads from the mirror, writes need reconnecting', async () => {
    const m = make(['reconnect']);
    expect((await m.me()).google.status).toBe('needs_reconnect');
    const evs = await m.listEvents(FROM, TO);
    expect(evs.length).toBeGreaterThan(0);
    const e = await err(m.patchEvent(evs[0]!.id, { patch: { title: 'x' }, etag: evs[0]!.etag }));
    expect(e.code).toBe('google_reconnect_required');
    expect(await m.putPrefs({ hour12: true })).toMatchObject({ hour12: true });
  });

  it('offline: everything fails with offline', async () => {
    const m = make(['offline']);
    expect((await err(m.me())).code).toBe('offline');
    expect((await err(m.getPrefs())).status).toBe(0);
  });

  it('ratelimit: writes fail with retryAfter, reads work', async () => {
    const m = make(['ratelimit']);
    expect((await m.listCalendars()).length).toBeGreaterThan(0);
    const e = await err(m.createJelly({ title: 'x', date: '2026-12-01', durationMin: 10 }));
    expect(e.code).toBe('rate_limited');
    expect(e.retryAfter).toBe(20);
  });

  it('failNext fails exactly one call', async () => {
    const m = make();
    m.failNext('upstream');
    expect((await err(m.listCalendars())).code).toBe('upstream');
    expect((await m.listCalendars()).length).toBeGreaterThan(0);
    m.failNext('offline');
    expect((await err(m.me())).code).toBe('offline');
  });

  it('remoteChange moves an upcoming event and tells the stream', async () => {
    const m = make();
    const msgs: StreamMessage[] = [];
    const live: boolean[] = [];
    const h = m.stream((x) => msgs.push(x), (l) => live.push(l));
    await Promise.resolve();
    const before = await m.listEvents(FROM, TO);
    const changed = m.remoteChange()!;
    const was = before.find((e) => e.id === changed.id)!;
    expect(Date.parse(changed.start) - Date.parse(was.start)).toBe(3_600_000);
    expect(changed.etag).not.toBe(was.etag);
    expect(msgs).toEqual([{ type: 'events-changed', calendarId: changed.calendarId }]);
    expect(live).toEqual([true]);
    h.close();
    m.remoteChange();
    expect(msgs).toHaveLength(1);
  });

  it('setScenario switches modes at runtime', async () => {
    const m = make();
    m.setScenario(['offline']);
    expect((await err(m.me())).code).toBe('offline');
    m.setScenario([]);
    expect((await m.me()).google.status).toBe('ok');
  });

  it('parses scenarios from the URL and keeps them for the session', () => {
    const store = new Map<string, string>();
    const s = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
    expect([...parseScenarios('conflict, slow,bogus')]).toEqual(['conflict', 'slow']);
    expect([...mockScenarioFromLocation('?mock=notconnected,slow', s)]).toEqual(['notconnected', 'slow']);
    expect([...mockScenarioFromLocation('', s)]).toEqual(['notconnected', 'slow']);
    expect([...mockScenarioFromLocation('?mock-google=ok', s)]).toEqual(['slow']);
    expect([...mockScenarioFromLocation('?mock=', s)]).toEqual([]);
    expect(store.size).toBe(0);
  });
});
