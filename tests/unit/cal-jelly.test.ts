import { describe, expect, it } from 'vitest';
import { normalizeJelly, parseJellyInput, solveJellyDay } from '../../src/cal/jelly';
import type { JellyTask } from '../../src/cal/model';
import { wallToInstant } from '../../src/time/zone';

const Z = 'America/Toronto';
const D = '2026-11-20';
const at = (hhmm: string) => wallToInstant(D, hhmm, Z).epochMs;
const task = (id: string, durationMin: number, extra: Partial<JellyTask> = {}): JellyTask => ({ id, title: id, date: D, durationMin, done: false, ...extra });
const base = { date: D, zone: Z, workStart: '09:00', workEnd: '17:00', nowMs: at('00:00') - 86_400_000 };
const ev = (a: string, b: string) => ({ startMs: at(a), endMs: at(b) });
const span = (r: ReturnType<typeof solveJellyDay>, id: string) => { const b = r.blocks.find((x) => x.taskId === id); return b ? [b.startMs, b.endMs] : null; };
const hm = (ms: number) => new Intl.DateTimeFormat('en-GB', { timeZone: Z, hour: '2-digit', minute: '2-digit', hour12: false }).format(ms);

describe('jelly placement: fixed duration, first fit', () => {
  it('keeps the duration exactly and takes the first gap that fits', () => {
    const r = solveJellyDay({ ...base, busy: [ev('09:00', '10:00'), ev('10:30', '13:00')], tasks: [task('a', 45)] });
    // 10:00-10:30 is too short (30m), so it lands after 13:00
    expect(span(r, 'a')).toEqual([at('13:00'), at('13:45')]);
    const r2 = solveJellyDay({ ...base, busy: [ev('09:00', '10:00'), ev('11:00', '13:00')], tasks: [task('a', 45)] });
    expect(span(r2, 'a')).toEqual([at('10:00'), at('10:45')]);
  });
  it('places several blocks by order without overlap, later ones may use an earlier small gap', () => {
    const r = solveJellyDay({ ...base, busy: [ev('09:30', '10:00'), ev('11:00', '17:00')], tasks: [task('long', 90), task('short', 30)] });
    // 'long' does not fit 09:00-09:30 or 10:00-11:00 (60m)... so unplaced; 'short' takes 09:00
    expect(span(r, 'short')).toEqual([at('09:00'), at('09:30')]);
    expect(r.unplaced.map((u) => u.taskId)).toEqual(['long']);
  });
  it('never overlaps events or other blocks', () => {
    const busy = [ev('09:20', '09:50'), ev('11:10', '12:00'), ev('14:00', '15:10')];
    const r = solveJellyDay({ ...base, busy, tasks: [task('a', 45), task('b', 25), task('c', 60), task('d', 15)] });
    const all = [...busy.map((b) => [b.startMs, b.endMs]), ...r.blocks.map((b) => [b.startMs, b.endMs])].sort((x, y) => x![0]! - y![0]!);
    for (let i = 1; i < all.length; i++) expect(all[i]![0]).toBeGreaterThanOrEqual(all[i - 1]![1]!);
    for (const [id, d] of [['a', 45], ['b', 25], ['c', 60], ['d', 15]] as const) { const sp = span(r, id); if (sp) expect(sp[1]! - sp[0]!).toBe(d * 60_000); }
  });
  it('merges overlapping events and ignores other days and done tasks', () => {
    const r = solveJellyDay({ ...base, busy: [ev('09:00', '11:00'), ev('10:00', '12:00')], tasks: [task('a', 60), task('b', 60, { done: true }), task('c', 60, { date: '2026-11-21' })] });
    expect(r.blocks.map((b) => b.taskId)).toEqual(['a']);
    expect(r.blocks[0]!.startMs).toBe(at('12:00'));
  });
  it('does not auto-place before the current time on today', () => {
    const r = solveJellyDay({ ...base, nowMs: at('13:07'), busy: [], tasks: [task('a', 60)] });
    expect(r.blocks[0]!.startMs).toBe(at('13:07'));
  });
});

describe('jelly windows', () => {
  it('defaults to work hours, anytime uses the whole day, custom uses its own range', () => {
    const busy = [ev('09:00', '17:00')];
    expect(solveJellyDay({ ...base, busy, tasks: [task('a', 60)] }).unplaced).toHaveLength(1);
    const any = solveJellyDay({ ...base, busy, tasks: [task('a', 60, { window: { kind: 'anytime' } })] });
    expect(span(any, 'a')).toEqual([at('00:00'), at('01:00')]);
    const late = solveJellyDay({ ...base, busy: [], tasks: [task('a', 60, { window: { kind: 'custom', from: '18:00', to: '23:00' } })] });
    expect(span(late, 'a')).toEqual([at('18:00'), at('19:00')]);
  });
  it('reports a reason and does not roll to the next day or split', () => {
    const r = solveJellyDay({ ...base, busy: [ev('09:00', '11:00'), ev('11:30', '13:00'), ev('13:30', '17:00')], tasks: [task('a', 60)] });
    expect(r.blocks).toHaveLength(0);
    expect(r.unplaced).toEqual([{ taskId: 'a', reason: 'No single gap is long enough' }]);
    const full = solveJellyDay({ ...base, busy: [ev('09:00', '17:00')], tasks: [task('a', 60)] });
    expect(full.unplaced[0]!.reason).toBe('No free time in its window');
    const empty = solveJellyDay({ ...base, busy: [], tasks: [task('a', 60, { window: { kind: 'custom', from: '18:00', to: '17:00' } })] });
    expect(empty.unplaced[0]!.reason).toBe('Its time window is empty');
  });
});

describe('pinned blocks', () => {
  it('stays exactly where it was dropped, even outside the window', () => {
    const r = solveJellyDay({ ...base, busy: [], tasks: [task('a', 45, { pinMin: 19 * 60 + 15 })] });
    expect(span(r, 'a')).toEqual([at('19:15'), at('20:00')]);
    expect(r.blocks[0]).toMatchObject({ pinned: true, bumped: false });
  });
  it('is reserved before auto blocks, which flow around it', () => {
    const r = solveJellyDay({ ...base, busy: [], tasks: [task('auto', 60), task('pin', 60, { pinMin: 9 * 60 })] });
    expect(span(r, 'pin')).toEqual([at('09:00'), at('10:00')]);
    expect(span(r, 'auto')).toEqual([at('10:00'), at('11:00')]);
  });
  it('slides to the nearest free gap when an event lands on it (later gap closer)', () => {
    const r = solveJellyDay({ ...base, busy: [ev('09:30', '10:30'), ev('12:00', '13:00')], tasks: [task('p', 60, { pinMin: 10 * 60 })] });
    // pinned 10:00-11:00 overlaps 09:30-10:30; gaps: 10:30-12:00 (nearest start 10:30)
    expect(span(r, 'p')).toEqual([at('10:30'), at('11:30')]);
    expect(r.blocks[0]).toMatchObject({ pinned: true, bumped: true });
  });
  it('slides earlier when that is nearer', () => {
    const r = solveJellyDay({ ...base, busy: [ev('09:00', '09:30'), ev('13:00', '14:00'), ev('14:00', '17:00')], tasks: [task('p', 60, { pinMin: 12 * 60 + 30 })] });
    // pin 12:30-13:30 overlaps 13:00; gap 09:30-13:00 -> latest start 12:00
    expect(span(r, 'p')).toEqual([at('12:00'), at('13:00')]);
  });
  it('slides within its own window and stays on the same day', () => {
    const r = solveJellyDay({ ...base, busy: [ev('18:00', '19:00')], tasks: [task('p', 60, { pinMin: 18 * 60 + 30, window: { kind: 'custom', from: '17:00', to: '22:00' } })] });
    expect(hm(r.blocks[0]!.startMs)).toBe('19:00');
    const none = solveJellyDay({ ...base, busy: [ev('09:00', '17:00')], tasks: [task('p', 60, { pinMin: 10 * 60 })] });
    expect(none.blocks).toHaveLength(0);
    expect(none.unplaced).toHaveLength(1);
  });
  it('a second pin that collides with the first slides, the first keeps its spot', () => {
    const r = solveJellyDay({ ...base, busy: [], tasks: [task('a', 60, { pinMin: 600 }), task('b', 60, { pinMin: 630 })] });
    expect(span(r, 'a')).toEqual([at('10:00'), at('11:00')]);
    expect(span(r, 'b')).toEqual([at('11:00'), at('12:00')]);
    expect(r.blocks.find((b) => b.taskId === 'b')!.bumped).toBe(true);
  });
});

describe('quick add and migration', () => {
  it('parses quick-add text', () => {
    expect(parseJellyInput('Write report 90m')).toEqual({ title: 'Write report', durationMin: 90 });
    expect(parseJellyInput('Read 1h30')).toEqual({ title: 'Read', durationMin: 90 });
    expect(parseJellyInput('Gym 2h')).toEqual({ title: 'Gym', durationMin: 120 });
    expect(parseJellyInput('Plan the week')).toEqual({ title: 'Plan the week', durationMin: 60 });
    expect(parseJellyInput('  ')).toBeNull();
  });
  it('migrates the old target/min/max model to one duration', () => {
    const old = [{ id: 'j', title: 'Read', date: D, targetMin: 45, minMin: 30, maxMin: 90, done: true }];
    expect(normalizeJelly(old)).toEqual([{ id: 'j', title: 'Read', date: D, durationMin: 45, done: true }]);
  });
  it('keeps new fields and drops junk', () => {
    const n = normalizeJelly([{ id: 'a', title: 'x', date: D, durationMin: 30, done: false, pinMin: 600, window: { kind: 'custom', from: '18:00', to: '21:00' } }, { id: 'b' }, null, { id: 'c', title: 'y', date: D, durationMin: -5, done: false }]);
    expect(n).toEqual([{ id: 'a', title: 'x', date: D, durationMin: 30, done: false, window: { kind: 'custom', from: '18:00', to: '21:00' }, pinMin: 600 }]);
    expect(normalizeJelly('nope')).toEqual([]);
  });
});
