/**
 * Day / 3-day / week grid. Events are jelly cubes laid out side by side when they overlap; jelly blocks settle into
 * the gaps (and re-settle live while you drag an event over them, rippling into their new places).
 * Gestures: drag on empty space creates, drag an event moves it (also across days and into the all-day row),
 * drag its bottom edge resizes. Touch starts a drag after a long press, so normal swipes still scroll.
 */
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { addDays, dayNum, dayStartMs, durationLabel, instantAt, localDateOf, minLabel, timeLabel, wallMinutes, weekdayShort } from '../../cal/dates';
import { draftFromOccurrence, draftFromRange, snap, type MoveTarget } from '../../cal/editing';
import { solveJellyDay, type JellyDay } from '../../cal/jelly';
import { clip, layoutCascade, layoutMonthWeek } from '../../cal/layout';
import type { Occurrence } from '../../cal/model';
import { gutterLabel, zoneShort } from '../../cal/zones';
import { ILock, IPin } from '../../design/icons';
import { rippleIn } from '../../design/spring';
import { solverTasks, type JellyItem } from '../logic';
import type { Store } from '../store';
import { anatomy } from './anatomy';
import { jellyStyle, useJellyDrag } from './jellyDrag';

const STEP = 15;
/** Narrowest an event may get when overlaps split a column; below it they cascade instead. */
const MIN_EV_PX = 54;
/** From this column width on, overlapping events always share the width instead of cascading. */
const WIDE_COL_PX = 400;
/** Events are drawn at least this long (a 15-minute event keeps its true height). */
const MIN_DRAW_MIN = 15;
const hourH = (): number => {
  const v = getComputedStyle(document.documentElement).getPropertyValue('--hour-h');
  return parseFloat(v) || 56;
};

interface Seg { occ: Occurrence; startMin: number; endMin: number; first: boolean; last: boolean }
type Drag =
  | { kind: 'create'; date: string; a: number; b: number }
  | { kind: 'move'; key: string; to: MoveTarget }
  | { kind: 'resize'; key: string; startMs: number; endMs: number };
type Spec = { kind: 'create' } | { kind: 'move' | 'resize'; occ: Occurrence; idx: number; el: HTMLElement };

const sameTarget = (o: Occurrence, t: MoveTarget): boolean => (t.allDay ? o.allDay && t.startDate === o.startDate && t.endDate === o.endDate : !o.allDay && t.startMs === o.startMs && t.endMs === o.endMs);
const HOURS = Array.from({ length: 24 }, (_, i) => i);

export function TimeGrid({ store, onJellyOpen }: { store: Store; onJellyOpen: (item: JellyItem, rect: DOMRect) => void }) {
  const { dates, zone, prefs, nowMs, today, occurrences, calById, readOnly } = store;
  const n = dates.length;
  const scrollRef = useRef<HTMLDivElement>(null);
  const colsRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const ppm = useRef(60 / 60);
  const [metrics, setMetrics] = useState({ colPx: 120, ppm: 1 });
  const [tip, setTip] = useState<Tip | null>(null);
  const jd = useJellyDrag();
  const latest = useRef({ store, dates, drag });
  latest.current = { store, dates, drag };

  useLayoutEffect(() => { ppm.current = hourH() / 60; });

  // Column width and hour height decide how much text each event can show and when overlaps cascade.
  useLayoutEffect(() => {
    const el = colsRef.current;
    if (!el) return;
    const measure = () => {
      const next = { colPx: Math.round(el.getBoundingClientRect().width / Math.max(1, latest.current.dates.length)), ppm: hourH() / 60 };
      setMetrics((m) => (m.colPx === next.colPx && m.ppm === next.ppm ? m : next));
    };
    measure();
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    window.addEventListener('resize', measure);
    return () => { ro?.disconnect(); window.removeEventListener('resize', measure); };
  }, [n]);
  useEffect(() => { if (drag) setTip(null); }, [drag]);

  // Initial scroll: an hour or two before now, or the start of the working day.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const p = hourH() / 60;
    const nowMin = wallMinutes(Date.now(), zone);
    const startMin = Number(prefs.workStart.slice(0, 2)) * 60;
    el.scrollTop = Math.max(0, (dates.includes(today) ? Math.min(nowMin - 90, startMin - 30) : startMin - 30) * p);
  }, [dates[0], n]); // eslint-disable-line react-hooks/exhaustive-deps

  // The jelly drag layer asks us how a y coordinate maps to minutes.
  useEffect(() => {
    jd.setColMetrics((col, y) => Math.max(0, Math.min(1440 - STEP, snap((y - col.getBoundingClientRect().top) / ppm.current - 15, STEP))));
    return () => jd.setColMetrics(null);
  }, [jd]);

  // ---------------------------------------------------------------- what is drawn while dragging
  const dragged = drag && drag.kind !== 'create' ? drag : null;
  const previewOf = (o: Occurrence): Occurrence => {
    if (!dragged || dragged.key !== o.key) return o;
    if (dragged.kind === 'resize') return { ...o, startMs: dragged.startMs, endMs: dragged.endMs };
    const t = dragged.to;
    if (t.allDay) return { ...o, allDay: true, startDate: t.startDate, endDate: t.endDate };
    return { ...o, allDay: false, startMs: t.startMs, endMs: t.endMs, startDate: localDateOf(t.startMs, zone), endDate: localDateOf(t.endMs, zone) };
  };
  const shown = useMemo(() => occurrences.map(previewOf), [occurrences, drag]); // eslint-disable-line react-hooks/exhaustive-deps
  const timed = useMemo(() => shown.filter((o) => !o.allDay), [shown]);
  const allDay = useMemo(() => shown.filter((o) => o.allDay), [shown]);

  // Live squish: while an event is dragged, jelly re-solves around where it would land.
  const jelly = useMemo<Map<string, JellyDay>>(() => {
    if (!dragged || !prefs.jelly) return store.jellyByDate;
    const st = solverTasks(store.items);
    const m = new Map<string, JellyDay>();
    for (const d of dates) {
      const lo = dayStartMs(d, zone);
      const hi = dayStartMs(addDays(d, 1), zone);
      const busy = timed.filter((o) => o.startMs < hi && o.endMs > lo).map((o) => ({ startMs: o.startMs, endMs: o.endMs }));
      m.set(d, solveJellyDay({ date: d, zone, workStart: prefs.workStart, workEnd: prefs.workEnd, busy, tasks: st, nowMs }));
    }
    return m;
  }, [dragged, store.jellyByDate, store.items, dates, timed, zone, prefs.workStart, prefs.workEnd, prefs.jelly, nowMs]);

  // ---------------------------------------------------------------- pointer gestures
  const pending = useRef<{ id: number; x: number; y: number; started: boolean; touch: boolean; timer: number | null; spec: Spec; lx: number; ly: number; lt: number } | null>(null);
  const gridPos = (cx: number, cy: number) => {
    const r = colsRef.current!.getBoundingClientRect();
    const ds = latest.current.dates;
    return { idx: Math.min(ds.length - 1, Math.max(0, Math.floor(((cx - r.left) / r.width) * ds.length))), min: (cy - r.top) / ppm.current };
  };

  const h = useState(() => {
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('touchmove', touch);
      const p = pending.current;
      if (p?.timer) window.clearTimeout(p.timer);
      pending.current = null;
      document.body.classList.remove('is-dragging');
      setDrag(null);
    };
    const begin = () => {
      const p = pending.current;
      if (!p) return;
      p.started = true;
      document.body.classList.add('is-dragging');
      const g = gridPos(p.x, p.y);
      if (p.spec.kind === 'create') {
        const a = Math.floor(g.min / STEP) * STEP;
        setDrag({ kind: 'create', date: latest.current.dates[g.idx]!, a, b: a + STEP });
      } else if (p.spec.kind === 'move') {
        const o = p.spec.occ;
        setDrag({ kind: 'move', key: o.key, to: o.allDay ? { allDay: true, startDate: o.startDate, endDate: o.endDate } : { allDay: false, startMs: o.startMs, endMs: o.endMs } });
      } else {
        setDrag({ kind: 'resize', key: p.spec.occ.key, startMs: p.spec.occ.startMs, endMs: p.spec.occ.endMs });
      }
      navigator.vibrate?.(8);
    };
    function touch(e: Event) { if (pending.current?.started && e.cancelable) e.preventDefault(); }
    function key(e: KeyboardEvent) { if (e.key === 'Escape' && pending.current) { e.stopPropagation(); end(); } }
    function move(e: PointerEvent) {
      const p = pending.current;
      if (!p || e.pointerId !== p.id) return;
      if (!p.started) {
        const d = Math.hypot(e.clientX - p.x, e.clientY - p.y);
        if (p.touch) { if (d > 10) end(); return; }
        if (d < 4) return;
        begin();
      }
      const { dates: ds, store: s } = latest.current;
      const z = s.zone;
      const g = gridPos(e.clientX, e.clientY);
      const spec = p.spec;
      // events stay crisp while dragged (only jelly blocks squash)
      p.lx = e.clientX; p.ly = e.clientY; p.lt = performance.now();

      if (spec.kind === 'create') {
        const b = Math.min(1440, Math.max(0, Math.round(g.min / STEP) * STEP));
        setDrag((d) => (d && d.kind === 'create' && d.b !== b ? { ...d, b } : d));
        return;
      }
      const o = spec.occ;
      let next: Drag;
      if (spec.kind === 'move') {
        const headBottom = headRef.current?.getBoundingClientRect().bottom ?? 0;
        let to: MoveTarget;
        if (e.clientY < headBottom) {
          to = o.allDay
            ? { allDay: true, startDate: addDays(o.startDate, g.idx - spec.idx), endDate: addDays(o.endDate, g.idx - spec.idx) }
            : { allDay: true, startDate: ds[g.idx]!, endDate: addDays(ds[g.idx]!, 1) };
        } else if (o.allDay) {
          const startMs = instantAt(ds[g.idx]!, Math.min(1440 - STEP, Math.max(0, snap(g.min - 15, STEP))), z);
          to = { allDay: false, startMs, endMs: startMs + 60 * 60_000 };
        } else {
          const sd = localDateOf(o.startMs, z);
          const min = snap(wallMinutes(o.startMs, z) + (e.clientY - p.y) / ppm.current, STEP);
          const startMs = instantAt(addDays(sd, g.idx - spec.idx), min, z);
          to = { allDay: false, startMs, endMs: startMs + (o.endMs - o.startMs) };
        }
        next = { kind: 'move', key: o.key, to };
      } else {
        const day = ds.find((d) => clip(o.startMs, o.endMs, d, z)?.last) ?? ds[g.idx]!;
        const startMin = clip(o.startMs, o.endMs, day, z)?.first ? wallMinutes(o.startMs, z) : 0;
        const endMs = instantAt(day, Math.min(1440, Math.max(startMin + STEP, snap(g.min, STEP))), z);
        next = { kind: 'resize', key: o.key, startMs: o.startMs, endMs };
      }
      setDrag((d) => (JSON.stringify(d) === JSON.stringify(next) ? d : next));
    }
    function up(e: PointerEvent) {
      const p = pending.current;
      if (!p || e.pointerId !== p.id) return;
      if (e.type === 'pointercancel') { end(); return; }
      const { store: s, dates: ds, drag: d } = latest.current;
      const z = s.zone;
      const spec = p.spec;
      if (spec.kind === 'create') {
        const g = gridPos(e.clientX, e.clientY);
        let date: string; let a: number; let b: number;
        if (p.started && d?.kind === 'create') { date = d.date; a = Math.min(d.a, d.b); b = Math.max(d.a, d.b); if (b - a < STEP * 2) b = a + 60; } else { date = ds[g.idx]!; a = Math.floor(g.min / 30) * 30; b = a + 60; }
        b = Math.min(b, 1440);
        end();
        if (s.readOnly) { s.toast('Offline: creating events is paused.', 'error'); return; }
        s.openNew(draftFromRange(instantAt(date, a, z), instantAt(date, b, z), false, z, s.defaultCal ?? ''), { left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY });
        return;
      }
      if (!p.started) {
        const r = spec.el.getBoundingClientRect();
        end();
        s.openEdit(spec.occ, draftFromOccurrence(spec.occ, z), { left: r.left, right: r.right, top: r.top, bottom: r.bottom });
        return;
      }
      const final = d && d.kind !== 'create' ? d : null;
      end();
      if (!final) return;
      const target: MoveTarget = final.kind === 'move' ? final.to : { allDay: false, startMs: final.startMs, endMs: final.endMs };
      if (!sameTarget(spec.occ, target)) void s.moveEvent(spec.occ, target);
    }
    const press = (e: React.PointerEvent, spec: Spec) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.stopPropagation();
      if (pending.current) end();
      const isTouch = e.pointerType === 'touch';
      const p = { id: e.pointerId, x: e.clientX, y: e.clientY, started: false, touch: isTouch, timer: null as number | null, spec, lx: e.clientX, ly: e.clientY, lt: performance.now() };
      pending.current = p;
      const locked = latest.current.store.readOnly || (spec.kind !== 'create' && (!!spec.occ.event.readOnly || !!latest.current.store.calById.get(spec.occ.event.calendarId)?.readOnly));
      if (locked && spec.kind !== 'create') p.touch = true; // a locked event can be tapped, not dragged
      else if (isTouch) p.timer = window.setTimeout(() => { if (pending.current === p) begin(); }, 380);
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
      window.addEventListener('keydown', key, true);
      window.addEventListener('touchmove', touch, { passive: false });
    };
    return { press, end };
  })[0];
  useEffect(() => h.end, [h]);

  // ---------------------------------------------------------------- render helpers
  const segsFor = (d: string): Seg[] => {
    const out: Seg[] = [];
    for (const o of timed) {
      const c = clip(o.startMs, o.endMs, d, zone);
      if (c) out.push({ occ: o, ...c });
    }
    return out;
  };
  const allDayRows = useMemo(() => layoutMonthWeek(allDay, dates), [allDay, dates]);
  const allDayLanes = Math.max(0, ...allDayRows.map((r) => r.lanes.length));
  const workA = Number(prefs.workStart.slice(0, 2)) * 60 + Number(prefs.workStart.slice(3, 5));
  const workB = Number(prefs.workEnd.slice(0, 2)) * 60 + Number(prefs.workEnd.slice(3, 5));
  const nowMin = wallMinutes(nowMs, zone);
  const zones = prefs.extraZones;
  const jdrop = jd.drag?.target && jd.drag.target.kind === 'col' ? jd.drag.target : null;

  return (
    <div className={`tgrid n${n}`} style={{ ['--n' as string]: n, ['--zones' as string]: zones.length }}>
      <div className="tg-head" ref={headRef}>
        <div className="tg-corner">
          {zones.map((z) => <span key={z} className="tz mono" title={z}>{zoneShort(z, nowMs)}</span>)}
          <span className="tz mono" title={zone}>{zoneShort(zone, nowMs)}</span>
        </div>
        <div className="tg-days">
          {dates.map((d) => {
            const isToday = d === today;
            const wd = new Date(`${d}T12:00:00Z`).getUTCDay();
            return (
              <button type="button" key={d} className={`tg-day ${isToday ? 'today' : ''} ${d < today ? 'past' : ''} ${wd === 0 || wd === 6 ? 'weekend' : ''}`} onClick={() => store.goDate(d, 'day')} aria-label={`${new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })}${isToday ? ', today' : ''}. Open day view`}>
                <span className="wd">{weekdayShort(d)}</span>
                <span className="dn">{dayNum(d)}</span>
              </button>
            );
          })}
        </div>
        <div className="tg-allday" style={{ ['--lanes' as string]: allDayLanes }}>
          <div className="tg-allday-label">{allDayLanes ? 'All-day' : ''}</div>
          <div className="tg-allday-cols">
            {allDayRows.map((row, i) => (
              <div className="tg-allday-cell" key={row.date} data-allday-date={row.date}>
                {row.lanes.map((it, li) => it ? (
                  it.label || i === 0 ? (
                    <AllDayChip key={it.occ.key} it={it} store={store} onPress={(e, el) => h.press(e, { kind: 'move', occ: occurrences.find((o) => o.key === it.occ.key) ?? it.occ, idx: i, el })} span={spanFrom(allDayRows, i, it.occ.key)} dragging={dragged?.key === it.occ.key} />
                  ) : null
                ) : <div key={`e${li}`} className="lane-gap" />)}
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="tg-scroll" ref={scrollRef}>
        <div className="tg-body" style={{ height: `calc(var(--hour-h) * 24)` }}>
          <div className="tg-gutters">
            {[...zones, zone].map((z) => (
              <div className="tg-gutter" key={z} aria-hidden={z !== zone}>
                {z === zone && dates.includes(today) ? <span className="now-label" style={{ top: `calc(var(--hour-h) * ${nowMin / 60})` }} aria-hidden="true">{timeLabel(nowMs, zone, prefs.hour12)}</span> : null}
                {HOURS.slice(1).map((hr) => {
                  if (z === zone && dates.includes(today) && Math.abs(hr * 60 - nowMin) < 14) return null;
                  const lbl = z === zone ? { text: minLabel(hr * 60, prefs.hour12), dayShift: 0 } : gutterLabel(dates[0]!, hr * 60, zone, z, prefs.hour12);
                  return <span key={hr} className="hr mono" style={{ top: `calc(var(--hour-h) * ${hr})` }}>{lbl.text}{lbl.dayShift ? <sup>{lbl.dayShift > 0 ? '+1' : '−1'}</sup> : null}</span>;
                })}
              </div>
            ))}
          </div>
          {dates.includes(today) && n > 1 ? <div className="now-across" style={{ top: `calc(var(--hour-h) * ${nowMin / 60})` }} aria-hidden="true" /> : null}
          <div className="tg-cols" ref={colsRef} onPointerDown={(e) => { if (e.target === e.currentTarget || (e.target as HTMLElement).classList.contains('tg-col')) h.press(e, { kind: 'create' }); }}>
            {dates.map((d, i) => {
              const wd = new Date(`${d}T12:00:00Z`).getUTCDay();
              return (
                <DayColumn
                  key={d} date={d} idx={i} store={store} segs={segsFor(d)} jelly={jelly.get(d)} isToday={d === today} weekend={wd === 0 || wd === 6}
                  workA={workA} workB={workB} nowMin={nowMin} dragKey={dragged?.key ?? null} drag={drag}
                  onPress={(e, spec) => h.press(e, spec)} onJellyOpen={onJellyOpen}
                  jellyDrop={jdrop && jdrop.date === d ? jdrop.min : null} jellyDragKey={jd.drag?.item.key ?? null} jellyDropLen={jd.drag?.item.durationMin ?? 0}
                  calHue={(id) => calById.get(id)?.hue ?? 'lav'} readOnly={readOnly}
                  colPx={metrics.colPx} ppm={metrics.ppm} onTip={setTip}
                />
              );
            })}
          </div>
        </div>
      </div>
      {tip ? <EventTip tip={tip} store={store} /> : null}
    </div>
  );
}

interface Tip { key: string; rect: { left: number; right: number; top: number; bottom: number } }

/** Full title, time, calendar and place of an event, shown on hover (after a short pause) and on keyboard focus. */
function EventTip({ tip, store }: { tip: Tip; store: Store }) {
  const o = store.occurrences.find((x) => x.key === tip.key);
  if (!o || typeof document === 'undefined') return null;
  const cal = store.calById.get(o.event.calendarId);
  const W = 260;
  const vw = window.innerWidth;
  const left = tip.rect.right + 8 + W <= vw - 8 ? tip.rect.right + 8 : Math.max(8, tip.rect.left - 8 - W);
  const top = Math.max(8, Math.min(tip.rect.top, window.innerHeight - 140));
  const time = o.allDay ? 'All day' : `${timeLabel(o.startMs, store.zone, store.prefs.hour12)} – ${timeLabel(o.endMs, store.zone, store.prefs.hour12)} · ${durationLabel(Math.round((o.endMs - o.startMs) / 60_000))}`;
  return createPortal(
    <div className={`ev-tip hue-${cal?.hue ?? 'lav'}`} role="tooltip" style={{ left, top, width: W }} data-testid="event-tip">
      <b className="ev-tip-title">{o.event.title || '(No title)'}</b>
      <span className="ev-tip-time">{time}</span>
      {o.event.location ? <span className="ev-tip-meta">{o.event.location}</span> : null}
      <span className="ev-tip-cal"><i aria-hidden="true" />{cal?.name ?? 'Calendar'}{cal?.readOnly || o.event.readOnly ? ' · read-only' : ''}</span>
    </div>,
    document.body,
  );
}

function spanFrom(rows: ReturnType<typeof layoutMonthWeek>, i: number, key: string): number {
  let s = 1;
  while (i + s < rows.length && rows[i + s]!.lanes.some((l) => l?.occ.key === key)) s++;
  return s;
}

function AllDayChip({ it, store, onPress, span, dragging }: { it: { occ: Occurrence; l: boolean; r: boolean }; store: Store; onPress: (e: React.PointerEvent, el: HTMLElement) => void; span: number; dragging: boolean }) {
  const hue = store.calById.get(it.occ.event.calendarId)?.hue ?? 'lav';
  const ro = !!store.calById.get(it.occ.event.calendarId)?.readOnly;
  return (
    <button
      type="button" className={`chip-ev hue-${hue} ${it.l ? 'l' : ''} ${dragging ? 'is-drag' : ''}`} title={it.occ.event.title} style={{ width: `calc(${span * 100}% + ${(span - 1) * 1}px - 6px)` }}
      onPointerDown={(e) => onPress(e, e.currentTarget)}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); const r = e.currentTarget.getBoundingClientRect(); store.openEdit(it.occ, draftFromOccurrence(it.occ, store.zone), { left: r.left, right: r.right, top: r.top, bottom: r.bottom }); } }}
      aria-label={`${it.occ.event.title}, all day, ${store.calById.get(it.occ.event.calendarId)?.name ?? ''}${ro ? ', read-only' : ''}`}
    >
      {ro ? <ILock className="chip-lock" /> : null}
      <span className="t">{it.occ.event.title}</span>
    </button>
  );
}

interface ColProps {
  date: string; idx: number; store: Store; segs: Seg[]; jelly: JellyDay | undefined; isToday: boolean; weekend: boolean; workA: number; workB: number; nowMin: number;
  dragKey: string | null; drag: Drag | null; onPress: (e: React.PointerEvent, spec: Spec) => void; onJellyOpen: (item: JellyItem, rect: DOMRect) => void;
  jellyDrop: number | null; jellyDragKey: string | null; jellyDropLen: number; calHue: (id: string) => string; readOnly: boolean;
  colPx: number; ppm: number; onTip: (t: Tip | null) => void;
}

const DayColumn = memo(function DayColumn(p: ColProps) {
  const { date, store, segs, jelly, isToday, workA, workB, nowMin, dragKey, drag, idx } = p;
  const zone = store.zone;
  const placed = useMemo(() => {
    // A wide column (day view) has room to put every overlap side by side; narrower ones cascade later starts.
    const cascadeMin = p.colPx >= WIDE_COL_PX ? Infinity : 30;
    const lay = layoutCascade(segs.map((s) => ({ id: s.occ.key, start: s.startMin, end: Math.max(s.endMin, s.startMin + MIN_DRAW_MIN) })), { colPx: p.colPx, minPx: MIN_EV_PX, minLen: MIN_DRAW_MIN, cascadeMin });
    const byId = new Map(lay.map((l) => [l.id, l]));
    const rows = segs.map((s) => ({ s, l: byId.get(s.occ.key)! }));
    // How much of each event stays uncovered by events cascading over it: its text is fitted to that, not its full length.
    return rows.map((r) => {
      const end = Math.max(r.s.endMin, r.s.startMin + MIN_DRAW_MIN);
      let visible = end - r.s.startMin;
      for (const o of rows) {
        if (o === r || o.l.indent <= r.l.indent || o.s.startMin <= r.s.startMin || o.s.startMin >= end) continue;
        if (o.l.col >= r.l.col + r.l.span || o.l.col + o.l.span <= r.l.col) continue;
        visible = Math.min(visible, o.s.startMin - r.s.startMin);
      }
      return { ...r, visible };
    });
  }, [segs, p.colPx]);
  const tipTimer = useRef<number | null>(null);
  const tipOff = () => { if (tipTimer.current) window.clearTimeout(tipTimer.current); tipTimer.current = null; p.onTip(null); };
  const tipOn = (key: string, el: HTMLElement, delay: number) => {
    if (tipTimer.current) window.clearTimeout(tipTimer.current);
    tipTimer.current = window.setTimeout(() => { const r = el.getBoundingClientRect(); p.onTip({ key, rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom } }); }, delay);
  };
  useEffect(() => () => { if (tipTimer.current) window.clearTimeout(tipTimer.current); }, []);

  // FLIP ripple for jelly blocks whose place changed
  const prev = useRef(new Map<string, number>());
  const blockRefs = useRef(new Map<string, HTMLElement>());
  useLayoutEffect(() => {
    const blocks = jelly?.blocks ?? [];
    const next = new Map<string, number>();
    let order = 0;
    for (const b of blocks) {
      const top = wallMinutes(b.startMs, zone);
      next.set(b.taskId, top);
      const was = prev.current.get(b.taskId);
      const el = blockRefs.current.get(b.taskId);
      if (was !== undefined && was !== top && el && b.taskId !== p.jellyDragKey) {
        rippleIn(el, 0, (was - top) * (parseFloat(getComputedStyle(el).getPropertyValue('--hour-h')) || 56) / 60, order * 45);
        order++;
      }
    }
    prev.current = next;
  }, [jelly, zone, p.jellyDragKey]);

  const create = drag && drag.kind === 'create' && drag.date === date ? drag : null;
  const itemOf = (key: string) => store.itemByKey.get(key);

  return (
    <div className={`tg-col ${isToday ? 'today' : ''} ${p.weekend ? 'weekend' : ''}`} data-col-date={date} style={{ ['--work-a' as string]: workA, ['--work-b' as string]: workB }}>
      {placed.map(({ s, l, visible }) => {
        const o = s.occ;
        const len = s.endMin - s.startMin;
        const drawn = Math.max(len, MIN_DRAW_MIN);
        const hue = p.calHue(o.event.calendarId);
        const cal = store.calById.get(o.event.calendarId);
        const ro = !!o.event.readOnly || !!cal?.readOnly;
        const isDrag = dragKey === o.key;
        const title = o.event.title || '(No title)';
        const start = timeLabel(o.startMs, zone, store.prefs.hour12);
        const time = `${start}–${timeLabel(o.endMs, zone, store.prefs.hour12)}`;
        const a = anatomy(visible * p.ppm - 1, visible < drawn ? visible : len, !!o.event.location);
        // overlap geometry: share of the column, plus an indent when it cascades over an earlier event
        const colW = (p.colPx * l.span) / l.cols;
        const step = l.depth ? Math.max(8, Math.min(18, (colW - 72) / l.depth)) : 0;
        const inset = l.indent * step;
        const narrow = colW - inset - 3 < 72;
        const lock = ro ? <ILock className="ev-lock" aria-hidden="true" /> : null;
        return (
          <div
            key={o.key} role="button" tabIndex={0}
            className={`ev hue-${hue} m-${a.mode} ${a.xs ? 'xs' : ''} ${narrow ? 'narrow' : ''} ${l.indent ? 'stacked' : ''} ${ro ? 'readonly' : ''} ${isDrag ? 'dragging' : ''} ${store.selected === o.key ? 'selected' : ''} ${o.event.id.startsWith('temp-') ? 'pending' : ''}`}
            style={{
              top: `calc(var(--hour-h) * ${s.startMin / 60})`, height: `calc(var(--hour-h) * ${drawn / 60} - 1px)`,
              left: `calc(${(l.col / l.cols) * 100}% + ${inset + 1}px)`, width: `calc(${(l.span / l.cols) * 100}% - ${inset + (l.col + l.span < l.cols ? 2 : 5)}px)`,
              zIndex: 2 + l.indent, ['--clamp' as string]: a.clamp,
            }}
            data-event-id={o.event.id}
            aria-label={`${title}, ${time}, ${cal?.name ?? 'calendar'}${ro ? ', read-only' : ''}${o.event.recurringEventId ? ', repeats' : ''}`}
            onPointerDown={(e) => { tipOff(); p.onPress(e, { kind: 'move', occ: store.occurrences.find((x) => x.key === o.key) ?? o, idx, el: e.currentTarget }); }}
            onPointerEnter={(e) => { if (e.pointerType === 'mouse' && !drag) tipOn(o.key, e.currentTarget, 450); }}
            onPointerLeave={tipOff}
            onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) tipOn(o.key, e.currentTarget, 0); }}
            onBlur={tipOff}
            onKeyDown={(e) => {
              if (e.key === 'Escape') tipOff();
              if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); tipOff(); const r = e.currentTarget.getBoundingClientRect(); store.openEdit(o, draftFromOccurrence(o, zone), { left: r.left, right: r.right, top: r.top, bottom: r.bottom }); }
              if ((e.key === 'Delete' || e.key === 'Backspace') && !ro) { e.preventDefault(); void store.deleteEvent(o); }
            }}
          >
            {a.mode === 'stack' ? (
              <>
                <span className="ev-title">{lock}{title}</span>
                <span className="ev-time">{time}</span>
                {a.meta ? <span className="ev-meta">{o.event.location}</span> : null}
              </>
            ) : a.mode === 'flow' ? (
              <span className="ev-title">{lock}{title} <span className="ev-tm">{start}</span></span>
            ) : (
              <>
                <span className="ev-title">{lock}{title}</span>
                <span className="ev-tm">{start}</span>
              </>
            )}
            {!ro && s.last && !p.readOnly ? <span className="rz bottom" onPointerDown={(e) => p.onPress(e, { kind: 'resize', occ: store.occurrences.find((x) => x.key === o.key) ?? o, idx, el: e.currentTarget.parentElement! })} /> : null}
          </div>
        );
      })}

      {(jelly?.blocks ?? []).map((b) => {
        const item = itemOf(b.taskId);
        if (!item) return null;
        const top = wallMinutes(b.startMs, zone);
        const len = (b.endMs - b.startMs) / 60_000;
        const dragging = p.jellyDragKey === b.taskId;
        const ja = anatomy(len * p.ppm - 8, len);
        return (
          <div
            key={b.taskId} role="button" tabIndex={0} data-jelly-key={b.taskId}
            ref={(el) => { if (el) blockRefs.current.set(b.taskId, el); else blockRefs.current.delete(b.taskId); }}
            className={`jb in-grid m-${ja.mode} ${ja.mode !== 'row' ? 'tall' : ''} ${ja.xs ? 'xs' : ''} ${b.pinned ? 'pinned' : ''} ${dragging ? 'lifted' : ''}`}
            style={{ ...jellyStyle(b.taskId), top: `calc(var(--hour-h) * ${top / 60} + 2px)`, height: `calc(var(--hour-h) * ${len / 60} - 4px)`, ['--clamp' as string]: Math.min(3, ja.clamp) }}
            aria-label={`Jelly block: ${item.title}, ${durationLabel(item.durationMin)}, around ${timeLabel(b.startMs, zone, store.prefs.hour12)}${b.pinned ? ', held at this time' : ''}. Press Enter to edit.`}
            onPointerDown={(e) => { const el = e.currentTarget; pressJelly(e, item, () => p.onJellyOpen(item, el.getBoundingClientRect())); }}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); p.onJellyOpen(item, e.currentTarget.getBoundingClientRect()); } }}
          >
            <span className="jb-bead" aria-hidden="true" />
            {ja.mode === 'flow' ? (
              <span className="jb-title">{item.title} <span className="jb-dur">{durationLabel(item.durationMin)}</span></span>
            ) : (
              <>
                <span className="jb-title">{item.title}</span>
                <span className="jb-dur">{durationLabel(item.durationMin)}</span>
              </>
            )}
            {b.pinned ? <IPin className="jb-icon jb-pin" /> : null}
          </div>
        );
      })}

      {create ? (
        <div className="create-ghost" style={{ top: `calc(var(--hour-h) * ${Math.min(create.a, create.b) / 60})`, height: `calc(var(--hour-h) * ${Math.max(STEP, Math.abs(create.b - create.a)) / 60})` }}>
          <span className="mono">{minLabel(Math.min(create.a, create.b), store.prefs.hour12)} – {minLabel(Math.max(create.a, create.b), store.prefs.hour12)}</span>
        </div>
      ) : null}
      {p.jellyDrop !== null ? (
        <div className="jelly-drop-slot" style={{ top: `calc(var(--hour-h) * ${p.jellyDrop / 60})`, height: `calc(var(--hour-h) * ${p.jellyDropLen / 60})` }}>
          <span className="mono">{minLabel(p.jellyDrop, store.prefs.hour12)}</span>
        </div>
      ) : null}
      {isToday ? <div className="now-line" style={{ top: `calc(var(--hour-h) * ${nowMin / 60})` }} aria-hidden="true" /> : null}
    </div>
  );
});

// The jelly drag provider's press handler, reached through a module-level slot set by TimeGridHost (keeps DayColumn memoised).
let jellyPress: ((e: React.PointerEvent, item: JellyItem, opts?: { onClick?: () => void }) => void) | null = null;
function pressJelly(e: React.PointerEvent, item: JellyItem, onClick: () => void) { jellyPress?.(e, item, { onClick }); }
export function JellyPressBridge() {
  const jd = useJellyDrag();
  jellyPress = jd.press;
  return null;
}
