import { describe, expect, it } from 'vitest';
import { EXPORT_FORMAT, exportDoc, importDoc, validateDoc } from '../../src/adapters/json-io';
import type { ScheduleDoc } from '../../src/domain/types';

function doc(): ScheduleDoc {
  return {
    schemaVersion: 1,
    id: 'day-2026-11-12',
    revision: 3,
    horizon: { date: '2026-11-12', zone: 'America/Toronto', startInstant: '2026-11-12T12:00:00Z', endInstant: '2026-11-13T04:00:00Z', lengthMin: 960 },
    mode: 'proportional',
    breakFloorMin: 5,
    anchors: [
      { id: 'a-lecture', title: 'Lecture', startMin: 120, endMin: 210, source: 'ics' },
      { id: 'a-lunch', title: 'Lunch', startMin: 330, endMin: 375, source: 'template' },
    ],
    tasks: [
      { id: 't-pset', title: 'Problem set', targetMin: 150, minMin: 90, maxMin: 210, priority: 1, weight: 2, splittable: true, minChunkMin: 30, placement: { kind: 'auto' } },
      { id: 't-essay', title: 'Essay', targetMin: 120, minMin: 60, maxMin: 180, priority: 2, weight: 0, splittable: false, after: ['t-pset'], placement: { kind: 'gaps', gapIds: ['gap:a-lunch:end'] } },
    ],
    allocations: [
      { id: 'al-1', taskId: 't-pset', startMin: 15, endMin: 60, state: 'completed' },
      { id: 'al-2', taskId: 't-essay', startMin: 400, endMin: 460, state: 'planned' },
    ],
  };
}
const asValue = (d: ScheduleDoc): Record<string, unknown> => JSON.parse(JSON.stringify(d)) as Record<string, unknown>;
function problemsOf(v: unknown): readonly string[] {
  const r = validateDoc(v);
  if (r.ok || r.error.kind !== 'invalid') throw new Error('expected invalid, got ' + JSON.stringify(r));
  return r.error.problems;
}

describe('export / import', () => {
  it('round-trips a realistic doc deep-equal', () => {
    const r = importDoc(exportDoc(doc()));
    expect(r).toEqual({ ok: true, value: doc() });
  });
  it('is byte-identical for the same doc, has the envelope and no timestamps', () => {
    const a = exportDoc(doc());
    expect(exportDoc(doc())).toBe(a);
    const parsed = JSON.parse(a) as { format: string; schemaVersion: number };
    expect(parsed.format).toBe(EXPORT_FORMAT);
    expect(parsed.schemaVersion).toBe(1);
    expect(a).not.toMatch(/exportedAt|timestamp/i);
  });
  it('key order does not depend on the input object key order', () => {
    const d = doc();
    const shuffled: ScheduleDoc = { ...d, anchors: d.anchors.map((x) => ({ source: x.source, endMin: x.endMin, startMin: x.startMin, title: x.title, id: x.id })) };
    expect(exportDoc(shuffled)).toBe(exportDoc(d));
  });
  it('returns a new object, never the caller input', () => {
    const v = asValue(doc());
    const r = validateDoc(v);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value).not.toBe(v);
      expect(r.value.anchors).not.toBe(v['anchors']);
    }
  });
});

describe('failure kinds', () => {
  it('not-json and truncated json', () => {
    expect(importDoc('{nope')).toMatchObject({ ok: false, error: { kind: 'not-json' } });
    const text = exportDoc(doc());
    expect(importDoc(text.slice(0, text.length / 2))).toMatchObject({ ok: false, error: { kind: 'not-json' } });
    expect(importDoc('')).toMatchObject({ ok: false, error: { kind: 'not-json' } });
  });
  it('too-large above 2 MB', () => {
    const r = importDoc(' '.repeat(2 * 1024 * 1024 + 1));
    expect(r).toMatchObject({ ok: false, error: { kind: 'too-large' } });
    if (!r.ok && r.error.kind === 'too-large') expect(r.error.bytes).toBe(2 * 1024 * 1024 + 1);
  });
  it('not-a-schedule for wrong envelope and for non-object values', () => {
    expect(importDoc(JSON.stringify({ format: 'other', doc: {} }))).toMatchObject({ ok: false, error: { kind: 'not-a-schedule' } });
    for (const v of [null, [], [1], 7, 'text', true]) {
      expect(importDoc(JSON.stringify(v))).toMatchObject({ ok: false, error: { kind: 'not-a-schedule' } });
      expect(validateDoc(v)).toMatchObject({ ok: false, error: { kind: 'not-a-schedule' } });
    }
    expect(validateDoc(undefined)).toMatchObject({ ok: false, error: { kind: 'not-a-schedule' } });
    const noVersion = asValue(doc());
    delete noVersion['schemaVersion'];
    expect(validateDoc(noVersion)).toMatchObject({ ok: false, error: { kind: 'not-a-schedule' } });
    expect(validateDoc({ ...asValue(doc()), schemaVersion: '1' })).toMatchObject({ ok: false, error: { kind: 'not-a-schedule' } });
  });
  it('newer-schema is refused, in the envelope and in the doc', () => {
    const env = JSON.parse(exportDoc(doc())) as Record<string, unknown>;
    expect(importDoc(JSON.stringify({ ...env, schemaVersion: 2 }))).toEqual({ ok: false, error: { kind: 'newer-schema', found: 2 } });
    expect(validateDoc({ ...asValue(doc()), schemaVersion: 5 })).toEqual({ ok: false, error: { kind: 'newer-schema', found: 5 } });
  });
  it('lists every problem in a file with three different problems', () => {
    const v = asValue(doc());
    v['mode'] = 'chaos';
    v['breakFloorMin'] = 500;
    (v['anchors'] as Record<string, unknown>[])[0]!['endMin'] = 100;
    const p = problemsOf(v);
    expect(p).toHaveLength(3);
    expect(p.join('\n')).toMatch(/mode/);
    expect(p.join('\n')).toMatch(/breakFloorMin/);
    expect(p.join('\n')).toMatch(/anchors\[0\]/);
  });
  it('caps problems at 20', () => {
    const v = asValue(doc());
    v['anchors'] = Array.from({ length: 100 }, () => ({}));
    expect(problemsOf(v).length).toBeLessThanOrEqual(20);
  });
});

describe('semantic checks', () => {
  const mutate = (f: (v: Record<string, unknown>) => void): readonly string[] => {
    const v = asValue(doc());
    f(v);
    return problemsOf(v);
  };
  const anchors = (v: Record<string, unknown>): Record<string, unknown>[] => v['anchors'] as Record<string, unknown>[];
  const tasks = (v: Record<string, unknown>): Record<string, unknown>[] => v['tasks'] as Record<string, unknown>[];
  const allocs = (v: Record<string, unknown>): Record<string, unknown>[] => v['allocations'] as Record<string, unknown>[];
  const horizon = (v: Record<string, unknown>): Record<string, unknown> => v['horizon'] as Record<string, unknown>;

  it('id and revision', () => {
    expect(mutate((v) => (v['id'] = ''))[0]).toMatch(/id/);
    expect(mutate((v) => (v['id'] = 'x'.repeat(101)))[0]).toMatch(/id/);
    expect(mutate((v) => (v['revision'] = 0))[0]).toMatch(/revision/);
    expect(mutate((v) => (v['revision'] = 1.5))[0]).toMatch(/revision/);
  });
  it('horizon', () => {
    expect(mutate((v) => (horizon(v)['date'] = '2026-13-45'))[0]).toMatch(/date/);
    expect(mutate((v) => (horizon(v)['zone'] = 'Mars/Olympus'))[0]).toMatch(/zone/);
    expect(mutate((v) => (horizon(v)['endInstant'] = '2026-11-12T11:00:00Z'))[0]).toMatch(/endInstant/);
    expect(mutate((v) => (horizon(v)['lengthMin'] = 959))[0]).toMatch(/lengthMin/);
    expect(mutate((v) => (horizon(v)['startInstant'] = 'soon'))[0]).toMatch(/startInstant/);
    expect(
      mutate((v) => {
        horizon(v)['endInstant'] = '2026-11-14T01:00:00Z';
        horizon(v)['lengthMin'] = 2160 + 60;
      }).join(' '),
    ).toMatch(/2160/);
  });
  it('anchors: ranges, duplicates, source, title', () => {
    expect(mutate((v) => (anchors(v)[0]!['startMin'] = -1))[0]).toMatch(/anchors\[0\]/);
    expect(mutate((v) => (anchors(v)[0]!['endMin'] = 961))[0]).toMatch(/anchors\[0\]/);
    expect(mutate((v) => (anchors(v)[1]!['id'] = 'a-lecture'))[0]).toMatch(/duplicated/);
    expect(mutate((v) => (anchors(v)[0]!['source'] = 'google'))[0]).toMatch(/source/);
    expect(mutate((v) => (anchors(v)[0]!['title'] = ''))[0]).toMatch(/title/);
    expect(mutate((v) => (anchors(v)[0]!['title'] = 'x'.repeat(121)))[0]).toMatch(/title/);
    expect(mutate((v) => (anchors(v)[0]!['startMin'] = 1.5))[0]).toMatch(/anchors\[0\]/);
  });
  it('limits on array sizes', () => {
    expect(mutate((v) => (v['anchors'] = Array.from({ length: 201 }, (_, i) => ({ id: `a${i}`, title: 'x', startMin: 0, endMin: 1, source: 'manual' }))))[0]).toMatch(/anchors/);
    expect(mutate((v) => (v['allocations'] = Array.from({ length: 2001 }, (_, i) => ({ id: `l${i}`, taskId: 't-pset', startMin: 0, endMin: 1, state: 'planned' }))))[0]).toMatch(/allocations/);
  });
  it('tasks: bounds, ids, after, placement', () => {
    expect(mutate((v) => (tasks(v)[0]!['minMin'] = 200))[0]).toMatch(/tasks\[0\]/);
    expect(mutate((v) => (tasks(v)[0]!['maxMin'] = 5000))[0]).toMatch(/tasks\[0\]/);
    expect(mutate((v) => (tasks(v)[0]!['priority'] = 10))[0]).toMatch(/priority/);
    expect(mutate((v) => (tasks(v)[0]!['weight'] = 101))[0]).toMatch(/weight/);
    expect(mutate((v) => (tasks(v)[0]!['splittable'] = 'yes'))[0]).toMatch(/splittable/);
    expect(mutate((v) => (tasks(v)[0]!['minChunkMin'] = 91))[0]).toMatch(/minChunkMin/);
    expect(mutate((v) => (tasks(v)[1]!['id'] = 'a-lunch'))[0]).toMatch(/duplicated/);
    expect(mutate((v) => (tasks(v)[1]!['after'] = ['ghost'])).join(' ')).toMatch(/unknown task/);
    expect(mutate((v) => (tasks(v)[0]!['after'] = ['t-pset'])).join(' ')).toMatch(/itself/);
    expect(mutate((v) => (tasks(v)[0]!['after'] = ['t-essay'])).join(' ')).toMatch(/cycle/);
    expect(mutate((v) => (tasks(v)[0]!['placement'] = { kind: 'gaps', gapIds: [1] }))[0]).toMatch(/placement/);
    expect(mutate((v) => (tasks(v)[0]!['placement'] = { kind: 'anywhere' }))[0]).toMatch(/placement/);
  });
  it('allocations: task exists, ranges, state, frozen overlap', () => {
    expect(mutate((v) => (allocs(v)[0]!['taskId'] = 'ghost'))[0]).toMatch(/taskId/);
    expect(mutate((v) => (allocs(v)[0]!['endMin'] = 15))[0]).toMatch(/allocations\[0\]/);
    expect(mutate((v) => (allocs(v)[0]!['state'] = 'done'))[0]).toMatch(/state/);
    expect(mutate((v) => (allocs(v)[1]!['id'] = 'al-1'))[0]).toMatch(/duplicated/);
    const overlap = mutate((v) => {
      allocs(v)[1]!['state'] = 'frozen';
      allocs(v)[1]!['startMin'] = 30;
      allocs(v)[1]!['endMin'] = 90;
    });
    expect(overlap.join(' ')).toMatch(/overlap/);
  });
  it('an invalid task is one problem: its blocks and "after" links are not also reported as dangling', () => {
    const p = mutate((v) => (tasks(v)[0]!['minMin'] = 999));
    expect(p).toHaveLength(1);
    expect(p[0]).toMatch(/tasks\[0\] needs integers/);
    // A genuinely missing task is still caught.
    expect(mutate((v) => (allocs(v)[0]!['taskId'] = 'ghost')).join(' ')).toMatch(/taskId does not match/);
  });
  it('planned allocations may overlap frozen ones', () => {
    const v = asValue(doc());
    allocs(v)[1]!['startMin'] = 30;
    allocs(v)[1]!['endMin'] = 90;
    expect(validateDoc(v).ok).toBe(true);
  });
});

describe('hostile input', () => {
  it('drops unknown keys at every level', () => {
    const v = asValue(doc());
    v['extra'] = 1;
    (v['horizon'] as Record<string, unknown>)['tz2'] = 'x';
    (v['anchors'] as Record<string, unknown>[])[0]!['note'] = 'x';
    (v['tasks'] as Record<string, unknown>[])[0]!['color'] = 'red';
    ((v['tasks'] as Record<string, unknown>[])[0]!['placement'] as Record<string, unknown>)['x'] = 1;
    (v['allocations'] as Record<string, unknown>[])[0]!['x'] = 1;
    const r = validateDoc(v);
    expect(r).toEqual({ ok: true, value: doc() });
  });
  it('does not pollute prototypes through __proto__ payloads', () => {
    const text = exportDoc(doc()).replace('"mode": "proportional"', '"mode": "proportional", "__proto__": {"polluted": true}, "constructor": {"prototype": {"polluted2": true}}');
    const r = importDoc(text);
    expect(r.ok).toBe(true);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    expect(({} as Record<string, unknown>)['polluted2']).toBeUndefined();
    if (r.ok) {
      expect(Object.getPrototypeOf(r.value)).toBe(Object.prototype);
      expect(Object.prototype.hasOwnProperty.call(r.value, '__proto__')).toBe(false);
      expect(r.value).toEqual(doc());
    }
  });
  it('a __proto__ own key cannot stand in for a required field', () => {
    const v = JSON.parse('{"__proto__": {"schemaVersion": 1}}') as unknown;
    expect(validateDoc(v)).toMatchObject({ ok: false, error: { kind: 'not-a-schedule' } });
  });
  it('accepts a UTF-8 BOM', () => {
    expect(importDoc('﻿' + exportDoc(doc())).ok).toBe(true);
  });
});

describe('strict instants and revision bounds', () => {
  const withHorizon = (startInstant: string, endInstant = '2026-11-13T04:00:00Z') => ({ ...doc(), horizon: { ...doc().horizon, startInstant, endInstant } });
  it('accepts Z instants with optional seconds and milliseconds', () => {
    expect(validateDoc(withHorizon('2026-11-12T12:00Z')).ok).toBe(true);
    expect(validateDoc(withHorizon('2026-11-12T12:00:00.000Z')).ok).toBe(true);
  });
  it('rejects lower-case z, impossible calendar fields and offsets', () => {
    for (const s of ['2026-11-12T12:00:00z', '2026-11-12T12:00:00-05:00', '2026-11-12 12:00:00Z', '2026-11-12T24:00:00Z', '+002026-11-12T12:00:00Z']) {
      expect(validateDoc(withHorizon(s)).ok, s).toBe(false);
    }
    expect(validateDoc(withHorizon('2026-02-28T12:00:00Z', '2026-02-30T12:00:00Z')).ok).toBe(false); // Date.parse rolls this into March
  });
  it('revision must be a safe whole number of at least 1', () => {
    for (const revision of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 2, Infinity, '2']) expect(validateDoc({ ...doc(), revision }).ok, String(revision)).toBe(false);
    expect(validateDoc({ ...doc(), revision: Number.MAX_SAFE_INTEGER }).ok).toBe(true);
  });
});
