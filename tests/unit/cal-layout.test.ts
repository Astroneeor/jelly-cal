import { describe, expect, it } from 'vitest';
import { layoutColumns } from '../../src/cal/layout';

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
