import { describe, expect, it } from 'vitest';
import { jellyBounds, parseJellyInput, solveJellyDay } from '../../src/cal/jelly';
import type { JellyTask } from '../../src/cal/model';
import { wallToInstant } from '../../src/time/zone';

const Z = 'America/Toronto';
const at = (hhmm: string) => wallToInstant('2026-11-20', hhmm, Z).epochMs;
const task = (id: string, target: number, min = 30, max = 120): JellyTask => ({ id, title: id, date: '2026-11-20', targetMin: target, minMin: min, maxMin: max, done: false });
const base = { date: '2026-11-20', zone: Z, workStart: '09:00', workEnd: '17:00', nowMs: at('00:00') - 86_400_000 };

describe('jelly time', () => {
  it('places a task in the gap between events and stretches it toward its maximum', () => {
    const r = solveJellyDay({ ...base, busy: [{ startMs: at('09:00'), endMs: at('10:00') }, { startMs: at('12:00'), endMs: at('13:00') }], tasks: [task('write', 60, 30, 90)] });
    expect(r.blocks).toHaveLength(1);
    const b = r.blocks[0]!;
    expect(b.endMs - b.startMs).toBeGreaterThanOrEqual(60 * 60_000);
    expect(b.endMs - b.startMs).toBeLessThanOrEqual(90 * 60_000);
    expect(b.startMs).toBeGreaterThanOrEqual(at('10:00'));
    expect(b.endMs).toBeLessThanOrEqual(at('12:00'));
  });
  it('squeezes when a fixed event moves into its space, and reports what no longer fits', () => {
    const wide = solveJellyDay({ ...base, busy: [{ startMs: at('13:00'), endMs: at('14:00') }], tasks: [task('a', 120, 60, 180)] });
    const tight = solveJellyDay({ ...base, busy: [{ startMs: at('09:30'), endMs: at('14:30') }], tasks: [task('a', 120, 60, 180)] });
    const len = (d: typeof wide) => (d.blocks[0] ? (d.blocks[0].endMs - d.blocks[0].startMs) / 60_000 : 0);
    expect(len(wide)).toBeGreaterThanOrEqual(120);
    expect(len(tight)).toBeLessThanOrEqual(len(wide));
    const none = solveJellyDay({ ...base, busy: [{ startMs: at('09:00'), endMs: at('17:00') }], tasks: [task('a', 60)] });
    expect(none.blocks).toHaveLength(0);
    expect(none.unplaced[0]?.taskId).toBe('a');
  });
  it('merges overlapping events and ignores other days and done tasks', () => {
    const r = solveJellyDay({
      ...base,
      busy: [{ startMs: at('09:00'), endMs: at('11:00') }, { startMs: at('10:00'), endMs: at('12:00') }],
      tasks: [task('a', 60), { ...task('b', 60), done: true }, { ...task('c', 60), date: '2026-11-21' }],
    });
    expect(r.blocks.map((b) => b.taskId)).toEqual(['a']);
    expect(r.blocks[0]!.startMs).toBeGreaterThanOrEqual(at('12:00'));
  });
  it('does not place jelly before the current time on today', () => {
    const r = solveJellyDay({ ...base, nowMs: at('13:00'), busy: [], tasks: [task('a', 60)] });
    expect(r.blocks[0]!.startMs).toBeGreaterThanOrEqual(at('13:00'));
  });
  it('parses quick-add text', () => {
    expect(parseJellyInput('Write report 90m')).toEqual({ title: 'Write report', targetMin: 90 });
    expect(parseJellyInput('Read 1h30')).toEqual({ title: 'Read', targetMin: 90 });
    expect(parseJellyInput('Gym 2h')).toEqual({ title: 'Gym', targetMin: 120 });
    expect(parseJellyInput('Plan the week')).toEqual({ title: 'Plan the week', targetMin: 60 });
    expect(parseJellyInput('  ')).toBeNull();
  });
  it('derives sane bounds', () => {
    const b = jellyBounds(60);
    expect(b.minMin).toBeLessThanOrEqual(60);
    expect(b.maxMin).toBeGreaterThanOrEqual(60);
  });
});
