/** Month: six weeks of day cells. Multi-day events are continuous bars, the rest a dotted list; jelly shows as beads.
 * Drag an event to another day to move it; drop a jelly block on a day to give it that date. */
import { useMemo, useRef, useState } from 'react';
import { dayNum, instantAt, localDateOf, monthGrid, timeLabel, wallMinutes, weekdayShort } from '../../cal/dates';
import { draftFromOccurrence, shiftByDays } from '../../cal/editing';
import { layoutMonthWeek, type MonthDay } from '../../cal/layout';
import type { Occurrence } from '../../cal/model';
import { diffDays } from '../../cal/dates';
import type { Store } from '../store';
import { jellyStyle, useJellyDrag } from './jellyDrag';

const MAX_LINES = 3;

export function MonthView({ store }: { store: Store }) {
  const { date, prefs, occurrences, today, zone, calById } = store;
  const weeks = useMemo(() => monthGrid(date, prefs.weekStart), [date, prefs.weekStart]);
  const rows = useMemo(() => weeks.map((w) => layoutMonthWeek(occurrences, w)), [weeks, occurrences]);
  const month = date.slice(0, 7);
  const jd = useJellyDrag();
  const [dragOver, setDragOver] = useState<string | null>(null);
  const drag = useRef<{ occ: Occurrence; id: number; x: number; y: number; started: boolean } | null>(null);

  const jellyCount = (d: string) => store.items.filter((i) => !i.done && i.date === d);

  const press = (e: React.PointerEvent, occ: Occurrence) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.stopPropagation();
    const el = e.currentTarget as HTMLElement;
    const ro = !!calById.get(occ.event.calendarId)?.readOnly || store.readOnly;
    drag.current = { occ, id: e.pointerId, x: e.clientX, y: e.clientY, started: false };
    const cellAt = (x: number, y: number) => (document.elementFromPoint(x, y) as HTMLElement | null)?.closest<HTMLElement>('[data-cell-date]')?.dataset.cellDate ?? null;
    let timer: number | null = null;
    const move = (ev: PointerEvent) => {
      const d = drag.current;
      if (!d || ev.pointerId !== d.id) return;
      if (!d.started) {
        const dist = Math.hypot(ev.clientX - d.x, ev.clientY - d.y);
        if (e.pointerType === 'touch' || ro) { if (dist > 10) stop(); return; }
        if (dist < 5) return;
        d.started = true;
        document.body.classList.add('is-dragging');
      }
      setDragOver(cellAt(ev.clientX, ev.clientY));
    };
    const stop = () => {
      if (timer) window.clearTimeout(timer);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      document.body.classList.remove('is-dragging');
      drag.current = null;
      setDragOver(null);
    };
    const up = (ev: PointerEvent) => {
      const d = drag.current;
      if (!d || ev.pointerId !== d.id) return;
      const started = d.started;
      const target = ev.type === 'pointerup' ? cellAt(ev.clientX, ev.clientY) : null;
      stop();
      if (!started) {
        if (ev.type !== 'pointerup') return;
        const r = el.getBoundingClientRect();
        store.openEdit(occ, draftFromOccurrence(occ, zone), { left: r.left, right: r.right, top: r.top, bottom: r.bottom });
        return;
      }
      if (target && target !== occ.startDate) void store.moveEvent(occ, shiftByDays(occ, diffDays(occ.startDate, target), zone));
    };
    if (e.pointerType === 'touch' && !ro) timer = window.setTimeout(() => { if (drag.current) { drag.current.started = true; document.body.classList.add('is-dragging'); navigator.vibrate?.(8); } }, 380);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  const jellyOver = jd.drag?.target?.kind === 'cell' ? jd.drag.target.date : null;
  const wdays = weeks[0]!;

  return (
    <div className="month" role="grid" aria-label="Month">
      <div className="month-head" role="row">
        {wdays.map((d) => <div key={d} role="columnheader" className="month-wd">{weekdayShort(d)}</div>)}
      </div>
      <div className="month-body">
        {rows.map((row, wi) => (
          <div className="month-row" role="row" key={wi}>
            {row.map((cell: MonthDay) => {
              const d = cell.date;
              const lanes = cell.lanes;
              const bars = lanes.slice(0, MAX_LINES);
              const room = Math.max(0, MAX_LINES - bars.length);
              const singles = cell.singles.slice(0, room);
              const hidden = lanes.slice(MAX_LINES).filter(Boolean).length + cell.singles.length - singles.length;
              const jl = jellyCount(d);
              return (
                <div
                  key={d} role="gridcell" data-cell-date={d}
                  className={`month-cell ${d.slice(0, 7) !== month ? 'other' : ''} ${d === today ? 'today' : ''} ${dragOver === d || jellyOver === d ? 'over' : ''}`}
                  onDoubleClick={() => store.openNew(store.newDraftAt(d))}
                >
                  <div className="mc-top">
                    <button type="button" className="mc-num" onClick={() => store.goDate(d, 'day')} aria-label={`Open ${d}`}>{dayNum(d)}</button>
                    {jl.length ? (
                      <span className="mc-jelly" title={`${jl.length} jelly block${jl.length > 1 ? 's' : ''}`} aria-label={`${jl.length} jelly blocks`}>
                        {jl.slice(0, 4).map((i) => <span key={i.key} className="bead-dot" style={jellyStyle(i.key)} />)}
                      </span>
                    ) : null}
                  </div>
                  <div className="mc-list">
                    {bars.map((it, li) => it ? (
                      <button type="button" key={it.occ.key} className={`chip-ev hue-${calById.get(it.occ.event.calendarId)?.hue ?? 'lav'} ${it.l ? 'l' : ''} ${it.r ? 'r' : ''} ${it.label ? '' : 'cont'}`} onPointerDown={(e) => press(e, it.occ)} aria-label={`${it.occ.event.title}, all day`}>
                        <span className="t">{it.occ.event.title}</span>
                      </button>
                    ) : <div key={`g${li}`} className="lane-gap" />)}
                    {singles.map((o) => (
                      <button type="button" key={o.key} className={`chip-ev dotted hue-${calById.get(o.event.calendarId)?.hue ?? 'lav'}`} onPointerDown={(e) => press(e, o)} aria-label={`${o.event.title} at ${timeLabel(o.startMs, zone, prefs.hour12)}`}>
                        <span className="tm">{timeLabel(o.startMs, zone, prefs.hour12)}</span>
                        <span className="t">{o.event.title}</span>
                      </button>
                    ))}
                    {hidden > 0 ? <button type="button" className="mc-more" onClick={() => store.goDate(d, 'day')}aria-label={`${hidden} more events`}>+{hidden}<span className="mc-more-word"> more</span></button> : null}
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

