import type { CSSProperties } from 'react';
import { addDays, longDate, timeLabel } from '../dates';
import { draftFromOccurrence } from '../editing';
import type { CalApi } from '../useCalendar';

export function AgendaView({ api }: { api: CalApi }) {
  const { dates, occurrences, zone, prefs, today, calById } = api;
  const days = dates.map((d) => ({ d, list: occurrences.filter((o) => o.startDate <= d && d < (o.allDay ? o.endDate : addDays(o.endDate, 1))).sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.startMs - b.startMs) }));
  const shown = days.filter((x) => x.list.length > 0 || x.d === today);
  const empty = days.every((x) => x.list.length === 0);
  return (
    <div className="ag" data-testid="agendaview">
      {shown.map(({ d, list }) => (
        <section key={d} className="ag-day">
          <h3 className={d === today ? 'is-today' : ''}>{longDate(d)}{d === today && <em>Today</em>}</h3>
          {list.length === 0 && <p className="ag-none">Nothing scheduled</p>}
          {list.map((o) => (
            <button
              key={`${d}-${o.key}`}
              className="ag-row"
              style={{ '--ev': calById.get(o.event.calendarId)?.color ?? '#7c9cff' } as CSSProperties}
              onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); api.openEdit(o, draftFromOccurrence(o, zone), { left: r.left, right: r.right, top: r.top, bottom: r.bottom }); }}
            >
              <span className="ag-time">{o.allDay ? 'All day' : <>{timeLabel(o.startMs, zone, prefs.hour12)}<br /><small>{timeLabel(o.endMs, zone, prefs.hour12)}</small></>}</span>
              <i className="ag-bar" />
              <span className="ag-main"><b>{o.event.title}</b><small>{[calById.get(o.event.calendarId)?.name, o.event.location].filter(Boolean).join(' · ')}</small></span>
            </button>
          ))}
        </section>
      ))}
      {empty && <p className="ag-empty">No events in the next two weeks. Press <kbd>c</kbd> to add one.</p>}
    </div>
  );
}
