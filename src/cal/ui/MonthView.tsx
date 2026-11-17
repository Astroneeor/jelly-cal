/** Month grid: bars for all-day and multi-day events, a list for the rest, drag to move between days, click an empty day to create. */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { addDays, dayNum, dayStartMs, diffDays, monthGrid, shortDate, timeLabel, weekday } from '../dates';
import { draftFromOccurrence, draftFromRange, shiftByDays } from '../editing';
import { layoutMonthWeek, type LaneItem } from '../layout';
import type { Occurrence } from '../model';
import type { CalApi } from '../useCalendar';

interface Press { id: number; x: number; y: number; started: boolean; touch: boolean; timer: number | null; occ: Occurrence; from: string; el: HTMLElement }
interface Drag { key: string; from: string; over: string | null; x: number; y: number }

export function MonthView({ api }: { api: CalApi }) {
  const { date, today, prefs, zone, occurrences, calById } = api;
  const grid = monthGrid(date, prefs.weekStart);
  const ref = useRef<HTMLDivElement>(null);
  const [cap, setCap] = useState(3);
  const [drag, setDrag] = useState<Drag | null>(null);
  const press = useRef<Press | null>(null);
  const latest = useRef({ api, zone });
  latest.current = { api, zone };

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setCap(Math.max(1, Math.floor((el.clientHeight / 6 - 30) / 21))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const weeks = useMemo(() => grid.map((w) => layoutMonthWeek(occurrences, w)), [grid.flat().join(), occurrences]); // eslint-disable-line react-hooks/exhaustive-deps
  const month = date.slice(0, 7);
  const color = (o: Occurrence) => calById.get(o.event.calendarId)?.color ?? '#7c9cff';
  const open = (o: Occurrence, el: HTMLElement) => { const r = el.getBoundingClientRect(); api.openEdit(o, draftFromOccurrence(o, zone), { left: r.left, right: r.right, top: r.top, bottom: r.bottom }); };

  const dateAt = (x: number, y: number): string | null => (document.elementFromPoint(x, y)?.closest('[data-date]') as HTMLElement | null)?.dataset.date ?? null;

  // One set of window listeners per gesture, through stable wrappers that call the latest handlers.
  const h = useRef({ move: (_e: PointerEvent) => {}, up: (_e: PointerEvent) => {}, key: (_e: KeyboardEvent) => {} });
  const stable = useRef({ move: (e: PointerEvent) => h.current.move(e), up: (e: PointerEvent) => h.current.up(e), key: (e: KeyboardEvent) => h.current.key(e), touch: (e: Event) => { if (press.current?.started && e.cancelable) e.preventDefault(); } });
  const stop = () => {
    const s = stable.current;
    window.removeEventListener('pointermove', s.move);
    window.removeEventListener('pointerup', s.up);
    window.removeEventListener('pointercancel', s.up);
    window.removeEventListener('keydown', s.key, true);
    window.removeEventListener('touchmove', s.touch);
    if (press.current?.timer) window.clearTimeout(press.current.timer);
    press.current = null;
    setDrag(null);
  };
  useEffect(() => stop, []); // eslint-disable-line react-hooks/exhaustive-deps

  const begin = (x: number, y: number) => {
    const p = press.current;
    if (!p) return;
    p.started = true;
    setDrag({ key: p.occ.key, from: p.from, over: p.from, x, y });
  };
  h.current.move = (e) => {
    const p = press.current;
    if (!p || e.pointerId !== p.id) return;
    const dist = Math.hypot(e.clientX - p.x, e.clientY - p.y);
    if (!p.started) {
      if (p.touch) { if (dist > 8) stop(); return; }
      if (dist < 4) return;
      begin(p.x, p.y);
    }
    setDrag({ key: p.occ.key, from: p.from, over: dateAt(e.clientX, e.clientY), x: e.clientX, y: e.clientY });
  };
  h.current.up = (e) => {
    const p = press.current;
    if (!p || e.pointerId !== p.id) return;
    if (e.type === 'pointercancel') { stop(); return; }
    const { api: a, zone: z } = latest.current;
    if (!p.started) { const el = p.el; const occ = p.occ; stop(); open2(a, occ, el, z); return; }
    const over = dateAt(e.clientX, e.clientY);
    const { occ, from } = p;
    stop();
    if (over && over !== from) void a.moveOccurrence(occ, shiftByDays(occ, diffDays(from, over), z));
  };
  h.current.key = (e) => { if (e.key === 'Escape' && press.current) { e.stopPropagation(); stop(); } };

  const down = (e: React.PointerEvent, occ: Occurrence, from: string) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.stopPropagation();
    if (press.current) stop();
    const touch = e.pointerType === 'touch';
    const p: Press = { id: e.pointerId, x: e.clientX, y: e.clientY, started: false, touch, timer: null, occ, from, el: e.currentTarget as HTMLElement };
    press.current = p;
    if (touch && !occ.event.readOnly) p.timer = window.setTimeout(() => { if (press.current === p) { begin(p.x, p.y); navigator.vibrate?.(8); } }, 380);
    const s = stable.current;
    window.addEventListener('pointermove', s.move);
    window.addEventListener('pointerup', s.up);
    window.addEventListener('pointercancel', s.up);
    window.addEventListener('keydown', s.key, true);
    window.addEventListener('touchmove', s.touch, { passive: false });
  };

  const chip = (o: Occurrence, d: string, item?: LaneItem) => {
    const bar = !!item;
    const dragging = drag?.key === o.key;
    return (
      <button
        key={o.key}
        className={`mv-chip${o.allDay || bar ? ' mv-chip--fill' : ''}${item?.l ? ' mv-chip--l' : ''}${item?.r ? ' mv-chip--r' : ''}${api.selected === o.event.id ? ' is-sel' : ''}${dragging ? ' is-dragging' : ''}${o.event.readOnly ? ' is-ro' : ''}`}
        style={{ '--ev': color(o) } as CSSProperties}
        onPointerDown={(e) => down(e, o, d)}
        onKeyDown={(e) => { if (e.key === 'Enter') open(o, e.currentTarget); }}
        aria-label={o.event.title}
      >
        {!o.allDay && !bar && <i />}
        <span className="mv-t">{!item || item.label ? o.event.title : ' '}</span>
        {!o.allDay && !bar && <time>{timeLabel(o.startMs, zone, prefs.hour12)}</time>}
      </button>
    );
  };

  const dragged = drag ? occurrences.find((o) => o.key === drag.key) : undefined;

  return (
    <div className={`mv${drag ? ' is-dragging' : ''}`} data-testid="monthview">
      <div className="mv-dow">
        {grid[0]!.map((d) => <span key={d}>{new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' }).format(new Date(`${d}T12:00:00Z`))}</span>)}
      </div>
      <div className="mv-grid" ref={ref}>
        {weeks.flat().map((day) => {
          const d = day.date;
          const rows: (LaneItem | Occurrence | null)[] = [...day.lanes, ...day.singles];
          const room = rows.length > cap ? cap - 1 : cap;
          const shown = rows.slice(0, room);
          const more = rows.slice(room).filter((r) => r !== null).length;
          return (
            <div
              key={d}
              data-date={d}
              className={`mv-cell${d.slice(0, 7) !== month ? ' is-out' : ''}${d === today ? ' is-today' : ''}${weekday(d) === 0 || weekday(d) === 6 ? ' is-weekend' : ''}${drag?.over === d && drag.over !== drag.from ? ' is-drop' : ''}`}
              onClick={(e) => { if (e.target === e.currentTarget) api.openNew(draftFromRange(dayStartMs(d, zone), dayStartMs(addDays(d, 1), zone), true, zone, api.defaultCalendar), { left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY }); }}
            >
              <button className="mv-num" onClick={() => { api.setDate(d); api.setPrefs({ view: 'day' }); }} aria-label={`Open ${d}`}>{d.endsWith('-01') ? shortDate(d) : dayNum(d)}</button>
              {shown.map((r, i) => {
                if (r === null) return <span key={`gap${i}`} className="mv-gap" aria-hidden="true" />;
                return 'occ' in r ? chip(r.occ, d, r) : chip(r, d);
              })}
              {more > 0 && <button className="mv-more" onClick={() => { api.setDate(d); api.setPrefs({ view: 'day' }); }}>{more} more</button>}
            </div>
          );
        })}
      </div>
      {drag && dragged && <div className="mv-ghost" style={{ left: drag.x + 12, top: drag.y + 10, '--ev': color(dragged) } as CSSProperties}>{dragged.event.title}</div>}
    </div>
  );
}

function open2(a: CalApi, occ: Occurrence, el: HTMLElement, zone: string) {
  const r = el.getBoundingClientRect();
  a.openEdit(occ, draftFromOccurrence(occ, zone), { left: r.left, right: r.right, top: r.top, bottom: r.bottom });
}
