import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { addDays, dayNum, dayStartMs, monthGrid, shortDate, timeLabel, weekday } from '../dates';
import { draftFromOccurrence, draftFromRange } from '../editing';
import type { Occurrence } from '../model';
import type { CalApi } from '../useCalendar';

export function MonthView({ api }: { api: CalApi }) {
  const { date, today, prefs, zone, occurrences, calById } = api;
  const grid = monthGrid(date, prefs.weekStart);
  const ref = useRef<HTMLDivElement>(null);
  const [cap, setCap] = useState(3);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setCap(Math.max(1, Math.floor((el.clientHeight / 6 - 30) / 21))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const month = date.slice(0, 7);
  const color = (o: Occurrence) => calById.get(o.event.calendarId)?.color ?? '#7c9cff';
  const open = (o: Occurrence, el: HTMLElement) => { const r = el.getBoundingClientRect(); api.openEdit(o, draftFromOccurrence(o, zone), { left: r.left, right: r.right, top: r.top, bottom: r.bottom }); };

  return (
    <div className="mv" data-testid="monthview">
      <div className="mv-dow">
        {grid[0]!.map((d) => <span key={d}>{new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' }).format(new Date(`${d}T12:00:00Z`))}</span>)}
      </div>
      <div className="mv-grid" ref={ref}>
        {grid.flat().map((d) => {
          const here = occurrences
            .filter((o) => o.startDate <= d && d < (o.allDay ? o.endDate : addDays(o.endDate, 1)))
            .sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.startMs - b.startMs);
          const shown = here.slice(0, here.length > cap ? cap - 1 : cap);
          const more = here.length - shown.length;
          return (
            <div
              key={d}
              className={`mv-cell${d.slice(0, 7) !== month ? ' is-out' : ''}${d === today ? ' is-today' : ''}${weekday(d) === 0 || weekday(d) === 6 ? ' is-weekend' : ''}`}
              onClick={(e) => { if (e.target === e.currentTarget) api.openNew(draftFromRange(dayStartMs(d, zone), dayStartMs(addDays(d, 1), zone), true, zone, api.defaultCalendar), { left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY }); }}
            >
              <button className="mv-num" onClick={() => { api.setDate(d); api.setPrefs({ view: 'day' }); }} aria-label={`Open ${d}`}>{d.endsWith('-01') ? shortDate(d) : dayNum(d)}</button>
              {shown.map((o) => (
                <button key={o.key} className={`mv-chip${o.allDay ? ' mv-chip--fill' : ''}${api.selected === o.event.id ? ' is-sel' : ''}`} style={{ '--ev': color(o) } as CSSProperties} onClick={(e) => open(o, e.currentTarget)}>
                  {!o.allDay && <i />}
                  <span className="mv-t">{o.event.title}</span>
                  {!o.allDay && <time>{timeLabel(o.startMs, zone, prefs.hour12)}</time>}
                </button>
              ))}
              {more > 0 && <button className="mv-more" onClick={() => { api.setDate(d); api.setPrefs({ view: 'day' }); }}>{more} more</button>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
