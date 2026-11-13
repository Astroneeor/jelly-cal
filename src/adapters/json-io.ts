/**
 * Pure JSON export/import and structural validation of a ScheduleDoc (ADR-0005, F-20).
 * No storage, no browser APIs except Intl for zone checking.
 */
import type { Allocation, Anchor, FlexTask, Placement, ScheduleDoc, SolveMode } from '../domain/types';
import type { Result } from './ports';

export const EXPORT_FORMAT = 'jelly-timeline/schedule';
export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;

export type ImportError =
  | { kind: 'not-json'; detail: string }
  | { kind: 'too-large'; bytes: number }
  | { kind: 'not-a-schedule'; detail: string }
  | { kind: 'newer-schema'; found: number }
  | { kind: 'invalid'; problems: readonly string[] };

const MAX_PROBLEMS = 20;
const MODES: readonly SolveMode[] = ['proportional', 'target', 'overflow'];
const SOURCES: readonly Anchor['source'][] = ['manual', 'ics', 'template'];
const STATES: readonly Allocation['state'][] = ['planned', 'frozen', 'completed'];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
/** Own-property read; never walks the prototype chain. */
function get(o: Record<string, unknown>, k: string): unknown {
  return Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined;
}
function isInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v);
}
function isStr(v: unknown, min: number, max: number): v is string {
  return typeof v === 'string' && v.length >= min && v.length <= max;
}
function inRange(v: unknown, lo: number, hi: number): v is number {
  return isInt(v) && v >= lo && v <= hi;
}
function validZone(z: unknown): z is string {
  if (typeof z !== 'string' || z.length === 0 || z.length > 100) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: z });
    return true;
  } catch {
    return false;
  }
}
function validDate(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
/**
 * A UTC instant exactly as types.ts promises: ISO-8601 with a trailing Z. Zone-less strings
 * (parsed in the HOST zone by Date.parse), offsets and RFC 2822 dates are refused, as are
 * impossible calendar fields (Date.parse rolls 30 February into March).
 */
const INSTANT_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?Z$/;
function instant(s: unknown): number | null {
  if (typeof s !== 'string') return null;
  const m = INSTANT_RE.exec(s);
  if (!m) return null;
  const [, y, mo, d, h, mi, se = '00'] = m;
  const t = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(se));
  const back = new Date(t);
  if (back.getUTCFullYear() !== Number(y) || back.getUTCMonth() !== Number(mo) - 1 || back.getUTCDate() !== Number(d)
    || back.getUTCHours() !== Number(h) || back.getUTCMinutes() !== Number(mi) || back.getUTCSeconds() !== Number(se)) return null;
  return Date.parse(s);
}

export function validateDoc(value: unknown): Result<ScheduleDoc, ImportError> {
  if (!isRecord(value)) return { ok: false, error: { kind: 'not-a-schedule', detail: 'Expected a schedule object.' } };
  const sv = get(value, 'schemaVersion');
  if (typeof sv === 'number' && Number.isInteger(sv) && sv > 1) return { ok: false, error: { kind: 'newer-schema', found: sv } };
  if (sv !== 1) return { ok: false, error: { kind: 'not-a-schedule', detail: 'Missing or unsupported schemaVersion.' } };

  const problems: string[] = [];
  const bad = (m: string): void => {
    if (problems.length < MAX_PROBLEMS) problems.push(m);
  };

  const id = get(value, 'id');
  if (!isStr(id, 1, 100)) bad('id must be a non-empty string of at most 100 characters.');
  const revision = get(value, 'revision');
  if (!isInt(revision) || revision < 1 || revision > Number.MAX_SAFE_INTEGER) bad('revision must be a whole number from 1 to 9007199254740991.');

  // horizon
  let date = '';
  let zone = '';
  let startInstant = '';
  let endInstant = '';
  let lengthMin = 0;
  let horizonOk = false;
  const h = get(value, 'horizon');
  if (!isRecord(h)) bad('horizon must be an object.');
  else {
    const hd = get(h, 'date');
    const hz = get(h, 'zone');
    const hs = get(h, 'startInstant');
    const he = get(h, 'endInstant');
    const hl = get(h, 'lengthMin');
    let ok = true;
    if (!validDate(hd)) (bad('horizon.date must be YYYY-MM-DD.'), (ok = false));
    else date = hd;
    if (!validZone(hz)) (bad('horizon.zone is not a known time zone.'), (ok = false));
    else zone = hz;
    const s = instant(hs);
    const e = instant(he);
    if (s === null) (bad('horizon.startInstant is not a valid instant.'), (ok = false));
    if (e === null) (bad('horizon.endInstant is not a valid instant.'), (ok = false));
    if (s !== null && e !== null) {
      if (e <= s) (bad('horizon.endInstant must be after startInstant.'), (ok = false));
      else if (!isInt(hl) || hl !== (e - s) / 60000) (bad('horizon.lengthMin must equal the minutes between the instants.'), (ok = false));
      else if (hl > 2160) (bad('horizon.lengthMin must be at most 2160.'), (ok = false));
      else {
        startInstant = hs as string;
        endInstant = he as string;
        lengthMin = hl;
      }
    }
    horizonOk = ok && lengthMin > 0;
  }
  const L = horizonOk ? lengthMin : 0;

  const mode = get(value, 'mode');
  if (typeof mode !== 'string' || !(MODES as readonly string[]).includes(mode)) bad('mode must be proportional, target or overflow.');
  const bf = get(value, 'breakFloorMin');
  if (!inRange(bf, 0, 120)) bad('breakFloorMin must be an integer from 0 to 120.');

  // anchors
  const anchors: Anchor[] = [];
  const anchorIds = new Set<string>();
  const ra = get(value, 'anchors');
  if (!Array.isArray(ra)) bad('anchors must be an array.');
  else {
    if (ra.length > 200) bad('Too many anchors (limit 200).');
    else
      ra.forEach((a: unknown, i) => {
        const p = `anchors[${i}]`;
        if (!isRecord(a)) return bad(`${p} must be an object.`);
        const aid = get(a, 'id');
        const title = get(a, 'title');
        const s = get(a, 'startMin');
        const e = get(a, 'endMin');
        const src = get(a, 'source');
        let ok = true;
        if (!isStr(aid, 1, 100)) (bad(`${p}.id must be a non-empty string.`), (ok = false));
        else if (anchorIds.has(aid)) (bad(`${p}.id "${aid.slice(0, 40)}" is duplicated.`), (ok = false));
        if (!isStr(title, 1, 120)) (bad(`${p}.title must be 1 to 120 characters.`), (ok = false));
        if (!isInt(s) || !isInt(e) || s < 0 || s >= e || (horizonOk && e > L)) (bad(`${p} needs integer minutes with 0 <= startMin < endMin <= lengthMin.`), (ok = false));
        if (typeof src !== 'string' || !(SOURCES as readonly string[]).includes(src)) (bad(`${p}.source is not recognised.`), (ok = false));
        if (ok) {
          anchorIds.add(aid as string);
          anchors.push({ id: aid as string, title: title as string, startMin: s as number, endMin: e as number, source: src as Anchor['source'] });
        }
      });
  }

  // tasks
  const tasks: FlexTask[] = [];
  const taskIds = new Set<string>();
  // Every id a task declares, even a task rejected for another reason: references to it are not a
  // second, misleading problem ("does not match a task") when the task is right there but invalid.
  const declaredTaskIds = new Set<string>();
  const afterMap = new Map<string, string[]>();
  const rt = get(value, 'tasks');
  if (!Array.isArray(rt)) bad('tasks must be an array.');
  else {
    if (rt.length > 500) bad('Too many tasks (limit 500).');
    else {
      const pending: { p: string; afterRaw: unknown; taskIndex: number }[] = [];
      rt.forEach((t: unknown, i) => {
        const p = `tasks[${i}]`;
        if (!isRecord(t)) return bad(`${p} must be an object.`);
        const tid = get(t, 'id');
        const title = get(t, 'title');
        const target = get(t, 'targetMin');
        const min = get(t, 'minMin');
        const max = get(t, 'maxMin');
        const prio = get(t, 'priority');
        const weight = get(t, 'weight');
        const split = get(t, 'splittable');
        const chunk = get(t, 'minChunkMin');
        const after = get(t, 'after');
        const pl = get(t, 'placement');
        let ok = true;
        if (!isStr(tid, 1, 100)) (bad(`${p}.id must be a non-empty string.`), (ok = false));
        else if (taskIds.has(tid) || anchorIds.has(tid)) (bad(`${p}.id "${tid.slice(0, 40)}" is duplicated.`), (ok = false));
        if (isStr(tid, 1, 100)) declaredTaskIds.add(tid);
        if (!isStr(title, 1, 120)) (bad(`${p}.title must be 1 to 120 characters.`), (ok = false));
        if (!isInt(min) || !isInt(target) || !isInt(max) || min < 1 || min > target || target > max || (horizonOk && max > L))
          (bad(`${p} needs integers with 1 <= minMin <= targetMin <= maxMin <= lengthMin.`), (ok = false));
        if (!inRange(prio, 1, 9)) (bad(`${p}.priority must be an integer from 1 to 9.`), (ok = false));
        if (!inRange(weight, 0, 100)) (bad(`${p}.weight must be an integer from 0 to 100.`), (ok = false));
        if (typeof split !== 'boolean') (bad(`${p}.splittable must be true or false.`), (ok = false));
        if (chunk !== undefined && !(isInt(chunk) && chunk >= 1 && (!isInt(min) || chunk <= min))) (bad(`${p}.minChunkMin must be an integer from 1 to minMin.`), (ok = false));
        let placement: Placement | null = null;
        if (isRecord(pl) && get(pl, 'kind') === 'auto') placement = { kind: 'auto' };
        else if (isRecord(pl) && get(pl, 'kind') === 'gaps') {
          const g = get(pl, 'gapIds');
          if (Array.isArray(g) && g.length <= 500 && g.every((x) => isStr(x, 1, 200))) placement = { kind: 'gaps', gapIds: [...(g as string[])] };
        }
        if (placement === null) (bad(`${p}.placement must be auto or gaps with a list of gap ids.`), (ok = false));
        if (after !== undefined && !(Array.isArray(after) && after.length <= 500 && after.every((x) => typeof x === 'string'))) (bad(`${p}.after must be a list of task ids.`), (ok = false));
        if (!ok) return;
        const task: {
          id: string; title: string; targetMin: number; minMin: number; maxMin: number; priority: number; weight: number;
          splittable: boolean; minChunkMin?: number; after?: readonly string[]; placement: Placement;
        } = {
          id: tid as string, title: title as string, targetMin: target as number, minMin: min as number, maxMin: max as number,
          priority: prio as number, weight: weight as number, splittable: split as boolean, placement: placement as Placement,
        };
        if (chunk !== undefined) task.minChunkMin = chunk as number;
        if (after !== undefined) {
          task.after = [...(after as string[])];
          pending.push({ p, afterRaw: after, taskIndex: tasks.length });
        }
        taskIds.add(tid as string);
        tasks.push(task);
      });
      // after references: exist, not self, no cycle
      for (const { p, taskIndex } of pending) {
        const t = tasks[taskIndex];
        if (!t || !t.after) continue;
        for (const ref of t.after) {
          if (ref === t.id) bad(`${p}.after cannot name the task itself.`);
          else if (!declaredTaskIds.has(ref)) bad(`${p}.after names unknown task "${ref.slice(0, 40)}".`);
        }
        afterMap.set(t.id, [...t.after]);
      }
      const state = new Map<string, 1 | 2>();
      let cyclic = false;
      const visit = (n: string): void => {
        if (cyclic) return;
        const s = state.get(n);
        if (s === 2) return;
        if (s === 1) {
          cyclic = true;
          return;
        }
        state.set(n, 1);
        for (const m of afterMap.get(n) ?? []) if (taskIds.has(m)) visit(m);
        state.set(n, 2);
      };
      for (const n of afterMap.keys()) visit(n);
      if (cyclic) bad('Task "after" links form a cycle.');
    }
  }

  // allocations
  const allocations: Allocation[] = [];
  const allocIds = new Set<string>();
  const rl = get(value, 'allocations');
  if (!Array.isArray(rl)) bad('allocations must be an array.');
  else {
    if (rl.length > 2000) bad('Too many allocations (limit 2000).');
    else {
      rl.forEach((a: unknown, i) => {
        const p = `allocations[${i}]`;
        if (!isRecord(a)) return bad(`${p} must be an object.`);
        const aid = get(a, 'id');
        const tid = get(a, 'taskId');
        const s = get(a, 'startMin');
        const e = get(a, 'endMin');
        const st = get(a, 'state');
        let ok = true;
        if (!isStr(aid, 1, 100)) (bad(`${p}.id must be a non-empty string.`), (ok = false));
        else if (allocIds.has(aid)) (bad(`${p}.id "${aid.slice(0, 40)}" is duplicated.`), (ok = false));
        if (typeof tid !== 'string' || !declaredTaskIds.has(tid)) (bad(`${p}.taskId does not match a task.`), (ok = false));
        if (!isInt(s) || !isInt(e) || s < 0 || s >= e || (horizonOk && e > L)) (bad(`${p} needs integer minutes with 0 <= startMin < endMin <= lengthMin.`), (ok = false));
        if (typeof st !== 'string' || !(STATES as readonly string[]).includes(st)) (bad(`${p}.state is not recognised.`), (ok = false));
        if (!ok) return;
        allocIds.add(aid as string);
        allocations.push({ id: aid as string, taskId: tid as string, startMin: s as number, endMin: e as number, state: st as Allocation['state'] });
      });
      const fixed = allocations.filter((a) => a.state !== 'planned').sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);
      for (let i = 1; i < fixed.length; i++) {
        const prev = fixed[i - 1];
        const cur = fixed[i];
        if (prev && cur && cur.startMin < prev.endMin) bad(`Frozen or completed allocations "${prev.id.slice(0, 40)}" and "${cur.id.slice(0, 40)}" overlap.`);
      }
    }
  }

  if (problems.length > 0) return { ok: false, error: { kind: 'invalid', problems } };

  const doc: ScheduleDoc = {
    schemaVersion: 1,
    id: id as string,
    revision: revision as number,
    horizon: { date, zone, startInstant, endInstant, lengthMin },
    mode: mode as SolveMode,
    breakFloorMin: bf as number,
    anchors,
    tasks,
    allocations,
  };
  return { ok: true, value: doc };
}

/** Deterministic: key order is fixed by construction, no timestamps. */
export function exportDoc(doc: ScheduleDoc): string {
  const h = doc.horizon;
  const out = {
    format: EXPORT_FORMAT,
    schemaVersion: 1,
    doc: {
      schemaVersion: 1,
      id: doc.id,
      revision: doc.revision,
      horizon: { date: h.date, zone: h.zone, startInstant: h.startInstant, endInstant: h.endInstant, lengthMin: h.lengthMin },
      mode: doc.mode,
      breakFloorMin: doc.breakFloorMin,
      anchors: doc.anchors.map((a) => ({ id: a.id, title: a.title, startMin: a.startMin, endMin: a.endMin, source: a.source })),
      tasks: doc.tasks.map((t) => ({
        id: t.id, title: t.title, targetMin: t.targetMin, minMin: t.minMin, maxMin: t.maxMin, priority: t.priority, weight: t.weight,
        splittable: t.splittable,
        ...(t.minChunkMin !== undefined ? { minChunkMin: t.minChunkMin } : {}),
        ...(t.after !== undefined ? { after: [...t.after] } : {}),
        placement: t.placement.kind === 'auto' ? { kind: 'auto' } : { kind: 'gaps', gapIds: [...t.placement.gapIds] },
      })),
      allocations: doc.allocations.map((a) => ({ id: a.id, taskId: a.taskId, startMin: a.startMin, endMin: a.endMin, state: a.state })),
    },
  };
  return JSON.stringify(out, null, 2) + '\n';
}

export function importDoc(text: string): Result<ScheduleDoc, ImportError> {
  if (typeof text !== 'string') return { ok: false, error: { kind: 'not-json', detail: 'Input is not text.' } };
  // UTF-8 size; length is a cheap lower bound before encoding.
  const bytes = text.length > MAX_IMPORT_BYTES ? text.length : new TextEncoder().encode(text).length;
  if (bytes > MAX_IMPORT_BYTES) return { ok: false, error: { kind: 'too-large', bytes } };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (e) {
    return { ok: false, error: { kind: 'not-json', detail: e instanceof Error ? e.message.slice(0, 200) : 'Could not parse JSON.' } };
  }
  if (!isRecord(parsed)) return { ok: false, error: { kind: 'not-a-schedule', detail: 'Expected a schedule object.' } };
  if (get(parsed, 'format') !== EXPORT_FORMAT) return { ok: false, error: { kind: 'not-a-schedule', detail: 'This file is not a Jelly Timeline schedule export.' } };
  const env = get(parsed, 'schemaVersion');
  if (typeof env === 'number' && Number.isInteger(env) && env > 1) return { ok: false, error: { kind: 'newer-schema', found: env } };
  return validateDoc(get(parsed, 'doc'));
}
