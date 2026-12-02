import { describe, expect, it } from 'vitest';
import type { ApiEvent, CalendarDto, TasksDto } from '../../src/api/types';
import { addDays } from '../../src/cal/dates';
import type { Draft } from '../../src/cal/editing';
import type { Occurrence } from '../../src/cal/model';
import {
  bodyFromDraft, datesFor, defaultCalendar, jellyItems, mergeEvents, parseKey, patchForMove, patchFromDraft, rangeOf, relDay, solverTasks, step, titleFor, trayGroups, viewForWidth,
} from '../../src/app/logic';
import { hueOf, jellyHues, HUE_HEX } from '../../src/design/hues';
import { simulate, stepSpring, SPRINGS } from '../../src/design/spring';
import { parseBlocks, safeHref } from '../../src/lib/markdown';

const Z = 'America/Toronto';
const ev = (id: string, start: string, end: string, extra: Partial<ApiEvent> = {}): ApiEvent => ({ id, calendarId: 'c1', source: 'google', title: id, allDay: false, start, end, tz: Z, etag: '"e1"', ...extra });

describe('views', () => {
  it('3-day shows three days and steps by three', () => {
    expect(datesFor('3day', '2026-12-01', 1)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03']);
    expect(step('3day', '2026-12-01', 1)).toBe('2026-12-04');
    expect(step('week', '2026-12-01', -1)).toBe('2026-11-24');
    expect(step('month', '2026-01-31', 1)).toBe('2026-02-28');
    expect(step('agenda', '2026-12-01', 1)).toBe('2026-12-15');
  });
  it('week starts on the chosen day and the range covers whole local days', () => {
    expect(datesFor('week', '2026-12-03', 1)[0]).toBe('2026-11-30');
    expect(datesFor('week', '2026-12-03', 0)[0]).toBe('2026-11-29');
    const r = rangeOf('day', '2026-12-01', 1, Z);
    expect(r.endMs - r.startMs).toBe(86_400_000);
  });
  it('titles read naturally', () => {
    expect(titleFor('week', '2026-12-03', 1).main).toBe('Nov 30 – Dec 6');
    expect(titleFor('3day', '2026-12-01', 1).main).toBe('Dec 1 – 3');
    expect(titleFor('month', '2026-12-03', 1)).toEqual({ main: 'December', sub: '2026' });
    expect(titleFor('day', '2026-12-01', 1)).toEqual({ main: 'December 1', sub: 'Tuesday' });
  });
  it('narrow screens swap week for 3-day', () => {
    expect(viewForWidth('week', 390)).toBe('3day');
    expect(viewForWidth('week', 1200)).toBe('week');
    expect(viewForWidth('month', 390)).toBe('month');
  });
  it('relative day labels', () => {
    expect(relDay('2026-12-01', '2026-12-01')).toBe('Today');
    expect(relDay('2026-12-02', '2026-12-01')).toBe('Tomorrow');
    expect(relDay('2026-11-30', '2026-12-01')).toBe('Yesterday');
    expect(relDay('2026-12-09', '2026-12-01')).toBe('Dec 9');
  });
});

describe('events', () => {
  it('a refetch replaces what it covered and keeps the rest', () => {
    const a = ev('a', '2026-12-01T15:00:00Z', '2026-12-01T16:00:00Z');
    const gone = ev('gone', '2026-12-02T15:00:00Z', '2026-12-02T16:00:00Z');
    const outside = ev('out', '2026-12-20T15:00:00Z', '2026-12-20T16:00:00Z');
    const a2 = { ...a, title: 'a2' };
    const from = Date.parse('2026-12-01T05:00:00Z');
    const to = Date.parse('2026-12-08T05:00:00Z');
    const m = mergeEvents([a, gone, outside], [a2], from, to, Z);
    expect(m.map((e) => e.id).sort()).toEqual(['a', 'out']);
    expect(m.find((e) => e.id === 'a')?.title).toBe('a2');
  });
  it('a drag becomes a start/end patch, and crossing into the all-day row flips allDay', () => {
    const e = ev('a', '2026-12-01T15:00:00Z', '2026-12-01T16:00:00Z');
    const o = { key: 'a', event: e, allDay: false, startMs: Date.parse(e.start), endMs: Date.parse(e.end), startDate: '2026-12-01', endDate: '2026-12-01' } as Occurrence;
    expect(patchForMove(o, { allDay: false, startMs: Date.parse('2026-12-02T15:00:00Z'), endMs: Date.parse('2026-12-02T16:00:00Z') }, Z)).toEqual({ allDay: false, start: '2026-12-02T15:00:00.000Z', end: '2026-12-02T16:00:00.000Z' });
    expect(patchForMove(o, { allDay: true, startDate: '2026-12-03', endDate: '2026-12-04' }, Z)).toEqual({ allDay: true, start: '2026-12-03', end: '2026-12-04', tz: Z });
  });
  const draft = (p: Partial<Draft> = {}): Draft => ({ title: 'Lunch', calendarId: 'c1', allDay: false, startDate: '2026-12-01', startTime: '12:30', endDate: '2026-12-01', endTime: '13:30', location: '', description: '', repeat: 'none', ...p });
  it('drafts become create bodies in the display zone', () => {
    const r = bodyFromDraft(draft(), Z);
    expect(r).toEqual({ ok: true, body: { calendarId: 'c1', title: 'Lunch', allDay: false, start: '2026-12-01T17:30:00.000Z', end: '2026-12-01T18:30:00.000Z', tz: Z } });
    const ad = bodyFromDraft(draft({ allDay: true, endDate: '2026-12-02' }), Z);
    expect(ad.ok && ad.body.end).toBe('2026-12-03');
    expect(bodyFromDraft(draft({ endTime: '12:00' }), Z).ok).toBe(false);
    expect(bodyFromDraft(draft({ title: '  ' }), Z).ok && (bodyFromDraft(draft({ title: '  ' }), Z) as { body: { title: string } }).body.title).toBe('(No title)');
  });
  it('edit patches only carry what changed', () => {
    const base = ev('a', '2026-12-01T17:30:00Z', '2026-12-01T18:30:00Z', { title: 'Lunch' });
    expect(patchFromDraft(base, draft(), Z)).toEqual({ ok: true, patch: {} });
    expect(patchFromDraft(base, draft({ title: 'Brunch' }), Z)).toEqual({ ok: true, patch: { title: 'Brunch' } });
    const moved = patchFromDraft(base, draft({ startTime: '13:00', endTime: '14:00' }), Z);
    expect(moved.ok && moved.patch).toEqual({ start: '2026-12-01T18:00:00.000Z', end: '2026-12-01T19:00:00.000Z' });
  });
  it('picks a writable default calendar', () => {
    const c = (id: string, p: Partial<CalendarDto> = {}): CalendarDto => ({ id, name: id, color: '#039be5', readOnly: false, primary: false, hiddenInGoogle: false, selected: true, sync: 'idle', ...p });
    const cals = [c('ro', { readOnly: true }), c('p', { primary: true }), c('w')];
    expect(defaultCalendar(cals, 'w')).toBe('w');
    expect(defaultCalendar(cals, 'ro')).toBe('p');
    expect(defaultCalendar(cals, null)).toBe('p');
    expect(defaultCalendar([c('ro', { readOnly: true })], null)).toBe(null);
  });
});

describe('jelly items', () => {
  const tasks: TasksDto = {
    lists: [{ id: 'L1', title: 'My Tasks', selected: true }, { id: 'L2', title: 'Off', selected: false }],
    tasks: [
      { id: 't1', listId: 'L1', title: 'Due today', due: '2026-12-01', completed: false, jelly: { durationMin: 30, done: false } },
      { id: 't2', listId: 'L1', title: 'Moved', due: '2026-12-01', completed: false, jelly: { durationMin: 45, date: '2026-12-03', pinMin: 600, done: false } },
      { id: 't3', listId: 'L1', title: 'Undated', completed: false, jelly: { durationMin: 20, done: false } },
      { id: 't4', listId: 'L2', title: 'Hidden list', completed: false, jelly: { durationMin: 20, done: false } },
      { id: 't5', listId: 'L1', title: 'Completed', completed: true, jelly: { durationMin: 20, done: false } },
    ],
  };
  const own = [{ id: 'o1', title: 'Write report', date: '2026-12-01', durationMin: 90, done: false }];
  it('merges Google Tasks and own jelly, honouring list selection and date overrides', () => {
    const items = jellyItems(tasks, own);
    expect(items.map((i) => i.key)).toEqual(['own:o1', 'task:t1', 'task:t2', 'task:t3', 'task:t5']);
    expect(items.find((i) => i.id === 't2')).toMatchObject({ date: '2026-12-03', pinMin: 600 });
    expect(items.find((i) => i.id === 't5')?.done).toBe(true);
    expect(parseKey('task:abc:1')).toEqual({ kind: 'task', id: 'abc:1' });
    expect(parseKey('nope')).toBeNull();
  });
  it('the solver gets open dated items only, keyed uniquely', () => {
    const st = solverTasks(jellyItems(tasks, own));
    expect(st.map((t) => t.id)).toEqual(['own:o1', 'task:t1', 'task:t2']);
  });
  it('tray groups: focused day, waiting per list, coming up', () => {
    const g = trayGroups(jellyItems(tasks, own), tasks, '2026-12-01');
    expect(g.day.map((i) => i.id)).toEqual(['o1', 't1']);
    expect(g.waiting).toEqual([{ listId: 'L1', title: 'My Tasks', items: [expect.objectContaining({ id: 't3' })] }]);
    expect(g.later.map((i) => i.id)).toEqual(['t2']);
    expect(trayGroups(jellyItems(tasks, own), tasks, addDays('2026-12-01', 5)).overdue.map((i) => i.id)).toEqual(['o1', 't1', 't2']);
  });
});

describe('design helpers', () => {
  it('maps Google colours to pastel hues and keeps our own exactly', () => {
    expect(hueOf('#33b679')).toBe('mint');
    expect(hueOf('#039be5')).toBe('sky');
    expect(hueOf('#e67c73')).toBe('peach');
    expect(hueOf('#8e24aa')).toBe('lav');
    expect(hueOf('#f6bf26')).toBe('butter');
    expect(hueOf('#e91e63')).toBe('pink');
    for (const [h, hex] of Object.entries(HUE_HEX)) expect(hueOf(hex)).toBe(h);
    expect(hueOf('#888888', 'x')).toBe(hueOf('#999999', 'x'));
  });
  it('jelly hues are stable per id', () => {
    expect(jellyHues('own:1')).toEqual(jellyHues('own:1'));
  });
  it('the spring settles at the target, overshoots when wobbly, and the step is physical', () => {
    const w = simulate(0, 1, SPRINGS.wobbly);
    expect(w.values[w.values.length - 1]).toBe(1);
    expect(Math.max(...w.values)).toBeGreaterThan(1.05);
    expect(w.duration).toBeGreaterThan(200);
    expect(w.duration).toBeLessThanOrEqual(2000);
    const g = simulate(0, 1, SPRINGS.gentle);
    expect(Math.max(...g.values)).toBeLessThan(Math.max(...w.values));
    const s = stepSpring({ x: 0, v: 0 }, 1, { stiffness: 100, damping: 0 }, 0.01);
    expect(s.v).toBeCloseTo(1, 5);
  });
  it('markdown: blocks and safe links', () => {
    const b = parseBlocks('# Title\n\nPara one\ncontinues.\n\n- a\n- b\n\n1. x\n\n---\n> quote');
    expect(b.map((x) => x.t)).toEqual(['h', 'p', 'ul', 'ol', 'hr', 'quote']);
    expect(b[1]).toEqual({ t: 'p', text: 'Para one continues.' });
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref('//evil.example')).toBeNull();
    expect(safeHref('/privacy')).toBe('/privacy');
    expect(safeHref('https://developers.google.com/x')).toBe('https://developers.google.com/x');
    expect(safeHref('mailto:a@b.c')).toBe('mailto:a@b.c');
  });
});
