/** Day and week grid: hairline hours, overlap columns, create/move/resize by pointer, jelly blocks, now line. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { addDays, dayNum, dayStartMs, durationLabel, instantAt, localDateOf, minLabel, timeLabel, wallMinutes, weekdayShort } from '../dates';
import { draftFromOccurrence, draftFromRange, snap, type MoveTarget } from '../editing';
import { clip, layoutColumns } from '../layout';
import type { Occurrence } from '../model';
import type { CalApi } from '../useCalendar';
import { IconPushpin } from './icons';
import type { JellyDnd } from './jellyDrag';
import { gutterLabel, offsetLabel, rangeInZones, zoneCity, zoneShort } from '../zones';

export const HOUR_H = 52;
const PPM = HOUR_H / 60;
const STEP = 15;

interface Seg { occ: Occurrence; startMs: number; endMs: number; startMin: number; endMin: number; first: boolean; last: boolean; dragging: boolean }
type Drag =
  | { kind: 'create'; date: string; a: number; b: number }
  | { kind: 'move'; key: string; to: MoveTarget }
  | { kind: 'start' | 'end'; key: string; startMs: number; endMs: number };
/** `idx` is the day column the gesture started in; `seg` is absent for an all-day chip. */
type PointerSpec = { kind: 'create' } | { kind: 'move' | 'start' | 'end'; occ: Occurrence; seg: Seg | null; el: HTMLElement; idx: number };

const DEFAULT_MIN = 60;
const sameTarget = (o: Occurrence, t: MoveTarget): boolean => (t.allDay ? o.allDay && t.startDate === o.startDate && t.endDate === o.endDate : !o.allDay && t.startMs === o.startMs && t.endMs === o.endMs);

const blockTouch = (e: Event) => { if (e.cancelable) e.preventDefault(); };
const hours = Array.from({ length: 23 }, (_, i) => i + 1);

export function TimeGrid({ api, dnd, onJellyClick }: { api: CalApi; dnd: JellyDnd; onJellyClick: (id: string, rect: DOMRect) => void }) {
  const { dates, zone, prefs, nowMs, today, occurrences, jellyByDate, calById, jelly } = api;
  const n = dates.length;
  const scrollRef = useRef<HTMLDivElement>(null);
  const colsRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const latest = useRef({ api, dates, zone, drag });
  latest.current = { api, dates, zone, drag };
  const pending = useRef<{ id: number; x: number; y: number; started: boolean; touch: boolean; timer: number | null; spec: PointerSpec } | null>(null);

  // While an occurrence is dragged between the all-day row and the grid it is shown on the side it would land on.
  const dragged = drag && drag.kind === 'move' ? drag : null;
  const timed = useMemo(() => {
    const t = occurrences.filter((o) => !o.allDay && !(dragged && dragged.key === o.key && dragged.to.allDay));
    const to = dragged?.to;
    const pulled = dragged && to && !to.allDay ? occurrences.find((o) => o.key === dragged.key && o.allDay) : undefined;
    return pulled && to && !to.allDay ? [...t, { ...pulled, allDay: false, startMs: to.startMs, endMs: to.endMs }] : t;
  }, [occurrences, dragged]);
  const allDay = useMemo(() => {
    const to = dragged?.to;
    const base = occurrences.filter((o) => o.allDay && !(dragged && dragged.key === o.key && to && !to.allDay));
    const pushed = dragged && to && to.allDay ? occurrences.find((o) => o.key === dragged.key && !o.allDay) : undefined;
    const moved = base.map((o) => (dragged && to && to.allDay && o.key === dragged.key ? { ...o, startDate: to.startDate, endDate: to.endDate } : o));
    return pushed && to && to.allDay ? [...moved, { ...pushed, allDay: true, startDate: to.startDate, endDate: to.endDate }] : moved;
  }, [occurrences, dragged]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const nowMin = wallMinutes(Date.now(), zone);
    el.scrollTop = (dates.includes(today) ? Math.max(0, nowMin - 120) : 7 * 60 + 30) * PPM;
  }, [dates[0], n, zone]); // eslint-disable-line react-hooks/exhaustive-deps

  const pointerToGrid = (cx: number, cy: number) => {
    const r = colsRef.current!.getBoundingClientRect();
    const ds = latest.current.dates;
    return { idx: Math.min(ds.length - 1, Math.max(0, Math.floor(((cx - r.left) / r.width) * ds.length))), min: (cy - r.top) / PPM, top: r.top };
  };

  // Listeners are registered once per gesture through stable wrappers that call the latest handlers.
  const handlers = useRef({ move: (_e: PointerEvent) => {}, up: (_e: PointerEvent) => {}, key: (_e: KeyboardEvent) => {} });
  const stable = useRef({
    move: (e: PointerEvent) => handlers.current.move(e),
    up: (e: PointerEvent) => handlers.current.up(e),
    key: (e: KeyboardEvent) => handlers.current.key(e),
    touch: (e: Event) => { if (pending.current?.started) blockTouch(e); },
  });

  const end = () => {
    const s = stable.current;
    window.removeEventListener('pointermove', s.move);
    window.removeEventListener('pointerup', s.up);
    window.removeEventListener('pointercancel', s.up);
    window.removeEventListener('keydown', s.key, true);
    window.removeEventListener('touchmove', s.touch);
    if (pending.current?.timer) window.clearTimeout(pending.current.timer);
    pending.current = null;
    setDrag(null);
    latest.current.api.setPreview(null);
  };
  useEffect(() => end, []); // eslint-disable-line react-hooks/exhaustive-deps

  const begin = (x: number, y: number) => {
    const p = pending.current;
    if (!p) return;
    p.started = true;
    const g = pointerToGrid(x, y);
    if (p.spec.kind === 'create') {
      const a = Math.floor(g.min / STEP) * STEP;
      setDrag({ kind: 'create', date: latest.current.dates[g.idx]!, a, b: a });
    } else if (p.spec.kind === 'move') {
      const o = p.spec.occ;
      setDrag({ kind: 'move', key: o.key, to: o.allDay ? { allDay: true, startDate: o.startDate, endDate: o.endDate } : { allDay: false, startMs: o.startMs, endMs: o.endMs } });
    } else {
      setDrag({ kind: p.spec.kind, key: p.spec.occ.key, startMs: p.spec.occ.startMs, endMs: p.spec.occ.endMs });
    }
  };

  handlers.current.move = (e) => {
    const p = pending.current;
    if (!p || e.pointerId !== p.id) return;
    const dist = Math.hypot(e.clientX - p.x, e.clientY - p.y);
    if (!p.started) {
      if (p.touch) { if (dist > 8) end(); return; }
      if (dist < 4) return;
      begin(p.x, p.y);
    }
    const { dates: ds, zone: z, api: a } = latest.current;
    const g = pointerToGrid(e.clientX, e.clientY);
    const spec = p.spec;
    if (spec.kind === 'create') {
      setDrag((d) => (d && d.kind === 'create' ? { ...d, b: Math.min(1440, Math.max(0, Math.round(g.min / STEP) * STEP)) } : d));
      return;
    }
    const { occ, seg } = spec;
    if (spec.kind === 'move') {
      const headBottom = headRef.current?.getBoundingClientRect().bottom ?? 0;
      const overAd = e.clientY < headBottom;
      let to: MoveTarget;
      if (overAd) {
        to = occ.allDay
          ? { allDay: true, startDate: addDays(occ.startDate, g.idx - spec.idx), endDate: addDays(occ.endDate, g.idx - spec.idx) }
          : { allDay: true, startDate: ds[g.idx]!, endDate: addDays(ds[g.idx]!, 1) };
      } else if (occ.allDay) {
        const startMs = instantAt(ds[g.idx]!, Math.min(1440 - STEP, Math.max(0, snap(g.min - 10, STEP))), z);
        to = { allDay: false, startMs, endMs: startMs + DEFAULT_MIN * 60_000 };
      } else {
        // Relative to where the gesture started, so a continuation segment of a multi-day event keeps its real start day.
        const sd = localDateOf(occ.startMs, z);
        const min = snap(wallMinutes(occ.startMs, z) + (e.clientY - p.y) / PPM, STEP);
        const startMs = instantAt(addDays(sd, g.idx - spec.idx), min, z);
        to = { allDay: false, startMs, endMs: startMs + (occ.endMs - occ.startMs) };
      }
      setDrag({ kind: 'move', key: occ.key, to });
      a.setPreview(to.allDay ? null : { key: occ.key, startMs: to.startMs, endMs: to.endMs });
    } else if (spec.kind === 'end') {
      const day = ds.find((d) => clip(occ.startMs, occ.endMs, d, z)?.last) ?? ds[0]!;
      const endMs = instantAt(day, Math.min(1440, Math.max((seg?.startMin ?? 0) + STEP, snap(g.min, STEP))), z);
      setDrag({ kind: 'end', key: occ.key, startMs: occ.startMs, endMs });
      a.setPreview({ key: occ.key, startMs: occ.startMs, endMs });
    } else {
      const day = ds.find((d) => clip(occ.startMs, occ.endMs, d, z)?.first) ?? ds[0]!;
      const startMs = instantAt(day, Math.max(0, Math.min((seg?.endMin ?? 1440) - STEP, snap(g.min, STEP))), z);
      setDrag({ kind: 'start', key: occ.key, startMs, endMs: occ.endMs });
      a.setPreview({ key: occ.key, startMs, endMs: occ.endMs });
    }
  };

  handlers.current.up = (e) => {
    const p = pending.current;
    if (!p || e.pointerId !== p.id) return;
    if (e.type === 'pointercancel') { end(); return; }
    const { api: a, zone: z, dates: ds, drag: d } = latest.current;
    const spec = p.spec;
    if (spec.kind === 'create') {
      const g = pointerToGrid(e.clientX, e.clientY);
      let date: string; let s: number; let en: number;
      if (p.started && d?.kind === 'create') { date = d.date; s = Math.min(d.a, d.b); en = Math.max(d.a, d.b); if (en - s < STEP) en = s + 60; }
      else { date = ds[g.idx]!; s = Math.floor(g.min / STEP) * STEP; en = s + 60; }
      en = Math.min(en, 1440);
      end();
      a.openNew(draftFromRange(instantAt(date, s, z), instantAt(date, en, z), false, z, a.defaultCalendar), { left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY });
      return;
    }
    if (!p.started) {
      const r = spec.el.getBoundingClientRect();
      end();
      a.openEdit(spec.occ, draftFromOccurrence(spec.occ, z), { left: r.left, right: r.right, top: r.top, bottom: r.bottom });
      return;
    }
    const final = d && d.kind !== 'create' ? d : null;
    end();
    if (!final) return;
    const target: MoveTarget = final.kind === 'move' ? final.to : { allDay: false, startMs: final.startMs, endMs: final.endMs };
    if (!sameTarget(spec.occ, target)) void a.moveOccurrence(spec.occ, target);
  };
  handlers.current.key = (e) => { if (e.key === 'Escape' && pending.current) { e.stopPropagation(); end(); } };

  const press = (e: React.PointerEvent, spec: PointerSpec) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.stopPropagation();
    if (pending.current) end();
    const touch = e.pointerType === 'touch';
    const p = { id: e.pointerId, x: e.clientX, y: e.clientY, started: false, touch, timer: null as number | null, spec };
    pending.current = p;
    const locked = spec.kind !== 'create' && !!spec.occ.event.readOnly;
    if (touch && !locked) p.timer = window.setTimeout(() => { if (pending.current === p) { begin(p.x, p.y); navigator.vibrate?.(8); } }, 380);
    const s = stable.current;
    window.addEventListener('pointermove', s.move);
    window.addEventListener('pointerup', s.up);
    window.addEventListener('pointercancel', s.up);
    window.addEventListener('keydown', s.key, true);
    window.addEventListener('touchmove', s.touch, { passive: false });
  };

  const color = (o: Occurrence) => calById.get(o.event.calendarId)?.color ?? '#7c9cff';

  // segments per day
  const perDay = dates.map((d) => {
    const segs: Seg[] = [];
    for (const occ of timed) {
      const dragging = !!drag && drag.kind !== 'create' && drag.key === occ.key;
      let s = occ.startMs;
      let e = occ.endMs;
      if (dragging && drag.kind === 'move' && !drag.to.allDay) { s = drag.to.startMs; e = drag.to.endMs; }
      else if (dragging && drag.kind !== 'move') { s = drag.startMs; e = drag.endMs; }
      const c = clip(s, e, d, zone);
      if (c) segs.push({ occ, startMs: s, endMs: e, dragging, ...c });
    }
    const placed = new Map(layoutColumns(segs.map((s) => ({ id: s.occ.key, start: s.startMin, end: s.endMin }))).map((p) => [p.id, p]));
    return { date: d, segs, placed };
  });

  const adRows = Math.max(1, ...dates.map((d) => allDay.filter((o) => o.startDate <= d && d < o.endDate).length));
  const nowMin = wallMinutes(nowMs, zone);
  const extras = prefs.extraZones.filter((z) => z !== zone);
  const zoneAnchor = dates.includes(today) ? today : dates[0]!;
  const zoneCols = [...extras, zone];

  return (
    <div ref={scrollRef} className={`tg${extras.length ? ' tg--z' : ''}`} style={{ '--n': n, '--z': zoneCols.length } as CSSProperties} data-testid="timegrid">
      <div className="tg-head" ref={headRef}>
        <div className="tg-corners">
          {zoneCols.map((z) => <div key={z} className="tg-corner" title={`${z} (${offsetLabel(z, nowMs)})`} data-zone={z}><b>{zoneShort(z, nowMs)}</b>{extras.length > 0 && <i>{zoneCity(z)}</i>}</div>)}
        </div>
        {dates.map((d) => (
          <button key={d} className={`tg-dayhead${d === today ? ' is-today' : ''}`} onClick={() => { api.setDate(d); if (n > 1) api.setPrefs({ view: 'day' }); }} aria-label={`Open ${d}`}>
            <span className="tg-dow">{weekdayShort(d)}</span>
            <span className="tg-dnum">{dayNum(d)}</span>
          </button>
        ))}
        <div className="tg-ad-label">all-day</div>
        {dates.map((d, i) => {
          const here = allDay.filter((o) => o.startDate <= d && d < o.endDate);
          return (
            <div
              key={d}
              className="tg-ad-cell"
              style={{ minHeight: adRows * 22 + 6 }}
              onClick={(e) => { if (e.target === e.currentTarget) api.openNew(draftFromRange(dayStartMs(d, zone), dayStartMs(addDays(d, 1), zone), true, zone, api.defaultCalendar), { left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY }); }}
            >
              {here.map((o) => {
                const startsHere = o.startDate === d || d === dates[0];
                return (
                  <button
                    key={o.key}
                    className={`chip${o.startDate < d ? ' chip--l' : ''}${addDays(d, 1) < o.endDate ? ' chip--r' : ''}${api.selected === o.event.id ? ' is-sel' : ''}${dragged?.key === o.key ? ' is-dragging' : ''}${o.event.readOnly ? ' is-ro' : ''}`}
                    style={{ '--ev': color(o) } as CSSProperties}
                    onPointerDown={(e) => press(e, { kind: 'move', occ: o, seg: null, el: e.currentTarget, idx: i })}
                    onKeyDown={(e) => { if (e.key === 'Enter') { const r = e.currentTarget.getBoundingClientRect(); api.openEdit(o, draftFromOccurrence(o, zone), { left: r.left, right: r.right, top: r.top, bottom: r.bottom }); } }}
                  >{startsHere ? o.event.title : ' '}</button>
                );
              })}
            </div>
          );
        })}
      </div>

      <div className="tg-body" style={{ height: 24 * HOUR_H }}>
        <div className="tg-gutters" aria-hidden="true">
          {zoneCols.map((z) => (
            <div key={z} className="tg-gutter" data-zone={z}>
              {hours.map((h) => {
                const l = z === zone ? { text: minLabel(h * 60, prefs.hour12), dayShift: 0 } : gutterLabel(zoneAnchor, h * 60, zone, z, prefs.hour12);
                return <span key={h} className="tg-hour" style={{ top: h * HOUR_H }}>{l.text}{l.dayShift !== 0 && <sup>{l.dayShift > 0 ? '+1' : '-1'}</sup>}</span>;
              })}
            </div>
          ))}
        </div>
        <div className="tg-cols" ref={colsRef}>
          {perDay.map(({ date, segs, placed }, idx) => {
            const jd = jellyByDate.get(date);
            return (
              <div key={date} className={`tg-col${date === today ? ' is-today' : ''}`} data-date={date} onPointerDown={(e) => press(e, { kind: 'create' })}>
                {jd?.blocks.map((b) => {
                  const c = clip(b.startMs, b.endMs, date, zone);
                  const t = jelly.find((x) => x.id === b.taskId);
                  if (!c || !t) return null;
                  const h = (c.endMin - c.startMin) * PPM;
                  const len = c.endMin - c.startMin;
                  const open = (el: HTMLElement) => onJellyClick(b.taskId, el.getBoundingClientRect());
                  return (
                    <button
                      key={b.taskId}
                      data-testid="jelly-block"
                      data-task={b.taskId}
                      className={`jelly${h < 40 ? ' jelly--compact' : ''}${b.pinned ? ' jelly--pinned' : ''}${b.bumped ? ' jelly--bumped' : ''}${dnd.dragId === b.taskId ? ' is-dragging' : ''}`}
                      style={{ top: c.startMin * PPM, height: h }}
                      onPointerDown={(e) => {
                        const r = e.currentTarget.getBoundingClientRect();
                        const el = e.currentTarget;
                        dnd.begin(e, { id: t.id, title: t.title, durationMin: t.durationMin, offsetMin: Math.max(0, (e.clientY - r.top) / PPM), onClick: () => open(el) });
                      }}
                      onClick={(e) => { if (e.detail === 0) open(e.currentTarget); }}
                      title={`${t.title}: ${durationLabel(len)}${b.bumped ? ' (pinned spot was taken, slid to a free gap)' : b.pinned ? ' (pinned: drag to move, open to unpin)' : ' (placed automatically: drag to pin it somewhere)'}`}
                    >
                      <span className="jelly-title">{t.title}</span>
                      <span className="jelly-meta">{durationLabel(len)}</span>
                      {b.pinned && <span className="jelly-pin" aria-label="Pinned"><IconPushpin /></span>}
                    </button>
                  );
                })}
                {segs.map((s) => {
                  const p = placed.get(s.occ.key)!;
                  const h = Math.max((s.endMin - s.startMin) * PPM, 18);
                  const o = s.occ;
                  const compact = h < 38;
                  const past = s.endMs < nowMs;
                  return (
                    <div
                      key={o.key}
                      className="ev-slot"
                      style={{ top: s.startMin * PPM, height: h, left: `${(p.col / p.cols) * 100}%`, width: `${(p.span / p.cols) * 100}%`, zIndex: s.dragging ? 5 : 1 }}
                    >
                      <div
                        className={`ev${compact ? ' ev--compact' : ''}${api.selected === o.event.id ? ' is-sel' : ''}${s.dragging ? ' is-dragging' : ''}${past ? ' is-past' : ''}${o.event.readOnly ? ' is-ro' : ''}`}
                        style={{ '--ev': color(o) } as CSSProperties}
                        role="button"
                        tabIndex={0}
                        aria-label={`${o.event.title}, ${timeLabel(s.startMs, zone, prefs.hour12)} to ${timeLabel(s.endMs, zone, prefs.hour12)}`}
                        {...(extras.length ? { title: `${o.event.title}\n${rangeInZones(s.startMs, s.endMs, zoneCols, prefs.hour12)}` } : {})}
                        onPointerDown={(e) => press(e, { kind: 'move', occ: o, seg: s, el: e.currentTarget, idx })}
                        onKeyDown={(e) => { if (e.key === 'Enter') { const r = e.currentTarget.getBoundingClientRect(); api.openEdit(o, draftFromOccurrence(o, zone), { left: r.left, right: r.right, top: r.top, bottom: r.bottom }); } }}
                      >
                        {s.first && !o.event.readOnly && <span className="ev-rz ev-rz--top" onPointerDown={(e) => press(e, { kind: 'start', occ: o, seg: s, el: e.currentTarget, idx })} />}
                        <span className="ev-title">{o.event.title}</span>
                        <span className="ev-time">{timeLabel(s.startMs, zone, prefs.hour12)} – {timeLabel(s.endMs, zone, prefs.hour12)}</span>
                        {s.last && !o.event.readOnly && <span className="ev-rz ev-rz--bottom" onPointerDown={(e) => press(e, { kind: 'end', occ: o, seg: s, el: e.currentTarget, idx })} />}
                      </div>
                    </div>
                  );
                })}
                {api.editor?.mode === 'new' && api.editor.draft.startDate === date && !api.editor.draft.allDay && <DraftGhost api={api} />}
                {drag?.kind === 'create' && drag.date === date && (
                  <div className="ev-slot" style={{ top: Math.min(drag.a, drag.b) * PPM, height: Math.max(Math.abs(drag.b - drag.a), STEP) * PPM }}>
                    <div className="ev ev--ghost"><span className="ev-title">New event</span><span className="ev-time">{minLabel(Math.min(drag.a, drag.b), prefs.hour12)} – {minLabel(Math.max(drag.a, drag.b, Math.min(drag.a, drag.b) + STEP), prefs.hour12)}</span></div>
                  </div>
                )}
                {date === today && <div className="nowline" style={{ top: nowMin * PPM }} aria-label="Current time"><i /></div>}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** The unsaved event while its editor is open. */
function DraftGhost({ api }: { api: CalApi }) {
  const d = api.editor!.draft;
  const [h1, m1] = d.startTime.split(':').map(Number);
  const [h2, m2] = d.endTime.split(':').map(Number);
  const s = h1! * 60 + m1!;
  let e = h2! * 60 + m2!;
  if (d.endDate > d.startDate || e <= s) e = 1440;
  return (
    <div className="ev-slot" style={{ top: s * PPM, height: Math.max((e - s) * PPM, 18), zIndex: 4 }}>
      <div className="ev ev--ghost"><span className="ev-title">{d.title || 'New event'}</span><span className="ev-time">{minLabel(s, api.prefs.hour12)} – {minLabel(e % 1440, api.prefs.hour12)}</span></div>
    </div>
  );
}
