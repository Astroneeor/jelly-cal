import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { layoutCascade, layoutColumns } from '../../src/cal/layout';

const by = (ps: ReturnType<typeof layoutColumns>) => Object.fromEntries(ps.map((p) => [p.id, p]));

describe('overlap layout', () => {
  it('gives a lone event the full width', () => {
    expect(by(layoutColumns([{ id: 'a', start: 60, end: 120 }]))['a']).toMatchObject({ col: 0, cols: 1, span: 1 });
  });
  it('puts two overlapping events side by side', () => {
    const p = by(layoutColumns([{ id: 'a', start: 60, end: 120 }, { id: 'b', start: 90, end: 150 }]));
    expect(p['a']).toMatchObject({ col: 0, cols: 2 });
    expect(p['b']).toMatchObject({ col: 1, cols: 2 });
  });
  it('reuses a column once an earlier event has ended', () => {
    const p = by(layoutColumns([{ id: 'a', start: 0, end: 60 }, { id: 'b', start: 30, end: 120 }, { id: 'c', start: 60, end: 90 }]));
    expect(p['a']!.col).toBe(0);
    expect(p['b']!.col).toBe(1);
    expect(p['c']!.col).toBe(0);
    expect(p['c']!.cols).toBe(2);
  });
  it('keeps separate clusters independent', () => {
    const p = by(layoutColumns([{ id: 'a', start: 0, end: 30 }, { id: 'b', start: 10, end: 40 }, { id: 'c', start: 300, end: 360 }]));
    expect(p['c']).toMatchObject({ col: 0, cols: 1 });
  });
  it('lets an event widen into free columns to its right', () => {
    const p = by(layoutColumns([{ id: 'long', start: 0, end: 240 }, { id: 'x', start: 0, end: 60 }, { id: 'y', start: 0, end: 60 }]));
    expect(p['long']!.cols).toBe(3);
    // x and y end at 60; nothing else is beside long afterwards, but they overlap it all the way in column terms
    expect(p['x']!.span).toBeGreaterThanOrEqual(1);
  });
  it('treats very short events as at least 20 minutes so they do not hide behind a neighbour', () => {
    const p = by(layoutColumns([{ id: 'a', start: 60, end: 61 }, { id: 'b', start: 70, end: 100 }]));
    expect(p['a']!.cols).toBe(2);
  });
  it('never places two overlapping events in the same column', () => {
    const items = Array.from({ length: 40 }, (_, i) => ({ id: `e${i}`, start: (i * 37) % 300, end: ((i * 37) % 300) + 20 + ((i * 13) % 90) }));
    const ps = layoutColumns(items);
    for (const a of ps) for (const b of ps) {
      if (a.id >= b.id) continue;
      const x = items.find((i) => i.id === a.id)!;
      const y = items.find((i) => i.id === b.id)!;
      const overlap = x.start < Math.max(y.end, y.start + 20) && y.start < Math.max(x.end, x.start + 20);
      if (overlap) expect(a.col).not.toBe(b.col);
    }
  });
});

describe('cascading overlap layout', () => {
  const wide = { colPx: 400 };
  const byC = (ps: ReturnType<typeof layoutCascade>) => Object.fromEntries(ps.map((p) => [p.id, p]));
  it('gives a lone event the full width and no indent', () => {
    expect(byC(layoutCascade([{ id: 'a', start: 60, end: 120 }], wide))['a']).toMatchObject({ col: 0, cols: 1, span: 1, indent: 0 });
  });
  it('puts events starting together side by side', () => {
    const p = byC(layoutCascade([{ id: 'a', start: 840, end: 900 }, { id: 'b', start: 840, end: 870 }], wide));
    expect(p['a']).toMatchObject({ cols: 2, indent: 0 });
    expect(p['b']).toMatchObject({ cols: 2, indent: 0 });
    expect(p['a']!.col).not.toBe(p['b']!.col);
  });
  it('cascades an event that starts well after the one it overlaps', () => {
    const p = byC(layoutCascade([{ id: 'deep', start: 600, end: 720 }, { id: 'call', start: 630, end: 660 }], wide));
    expect(p['deep']).toMatchObject({ col: 0, cols: 1, indent: 0 });
    expect(p['call']).toMatchObject({ col: 0, cols: 1, indent: 1 });
  });
  it('stacks with offsets instead of squeezing when the column is too narrow', () => {
    const items = [{ id: 'a', start: 840, end: 900 }, { id: 'b', start: 840, end: 870 }, { id: 'c', start: 870, end: 930 }];
    const p = byC(layoutCascade(items, { colPx: 110, minPx: 72 }));
    for (const id of ['a', 'b', 'c']) expect(p[id]).toMatchObject({ col: 0, cols: 1, span: 1 });
    expect(new Set(Object.values(p).map((x) => x.indent)).size).toBeGreaterThan(1);
    expect(p['c']!.depth).toBe(Math.max(...Object.values(p).map((x) => x.indent)));
  });
  it('keeps side by side in a wide column with the same events', () => {
    const items = [{ id: 'a', start: 840, end: 900 }, { id: 'b', start: 840, end: 870 }];
    expect(byC(layoutCascade(items, { colPx: 200, minPx: 72 }))['a']!.cols).toBe(2);
    expect(byC(layoutCascade(items, { colPx: 120, minPx: 72 }))['a']!.cols).toBe(1);
  });
  it('a 15-minute check-in right before a meeting does not push it aside when minLen is 15', () => {
    const items = [{ id: 'check', start: 585, end: 600 }, { id: 'deep', start: 600, end: 720 }];
    expect(byC(layoutCascade(items, { colPx: 110, minLen: 15 }))['deep']).toMatchObject({ col: 0, cols: 1, indent: 0 });
    expect(byC(layoutCascade(items, { colPx: 400 }))['deep']!.cols).toBe(2); // default: drawn as 20 minutes, so they touch
  });
  it('never lets two side-by-side events with close starts share a column and indent', () => {
    fc.assert(fc.property(fc.array(fc.tuple(fc.integer({ min: 0, max: 1400 }), fc.integer({ min: 5, max: 180 })), { maxLength: 12 }), (raw) => {
      const items = raw.map(([s, d], i) => ({ id: `e${i}`, start: s, end: Math.min(1440, s + d) }));
      const ps = layoutCascade(items, wide);
      expect(ps).toHaveLength(items.length);
      const eff = new Map(items.map((i) => [i.id, { start: i.start, end: Math.max(i.end, i.start + 20) }]));
      for (const a of ps) for (const b of ps) {
        if (a.id >= b.id) continue;
        const x = eff.get(a.id)!; const y = eff.get(b.id)!;
        if (x.start < y.end && y.start < x.end) expect(a.col === b.col && a.indent === b.indent).toBe(false);
      }
    }));
  });
});
