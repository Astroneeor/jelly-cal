/** Agenda: the next two weeks as a list, events and jelly blocks together, empty days folded away. */
import { addDays, durationLabel, longDate, timeLabel } from '../../cal/dates';
import { draftFromOccurrence } from '../../cal/editing';
import { lastDayOf } from '../../cal/layout';
import { StateCard } from '../../design/Mascot';
import { ILock, IMapPin } from '../../design/icons';
import { relDay, type JellyItem } from '../logic';
import type { Store } from '../store';
import { jellyStyle } from './jellyDrag';

export function AgendaView({ store, onJellyOpen }: { store: Store; onJellyOpen: (item: JellyItem, rect: DOMRect) => void }) {
  const { dates, occurrences, zone, prefs, today, calById, jellyByDate } = store;
  const days = dates.map((d) => {
    const evs = occurrences.filter((o) => o.startDate <= d && lastDayOf(o) >= d).sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.startMs - b.startMs);
    const jelly = (jellyByDate.get(d)?.blocks ?? []).map((b) => ({ b, item: store.itemByKey.get(b.taskId) })).filter((x) => x.item);
    return { d, evs, jelly };
  });
  const any = days.some((x) => x.evs.length || x.jelly.length);
  if (!any) {
    return (
      <div className="agenda empty">
        <StateCard mood="sleepy" title="Two quiet weeks" actions={<button type="button" className="btn btn-primary" onClick={() => store.openNew(store.newDraftAt(today))}>Add an event</button>}>
          Nothing is planned from {relDay(dates[0]!, today).toLowerCase()} to {longDate(addDays(dates[0]!, 13))}.
        </StateCard>
      </div>
    );
  }
  return (
    <div className="agenda" role="list" aria-label="Agenda">
      {days.filter((x) => x.evs.length || x.jelly.length).map(({ d, evs, jelly }) => (
        <section key={d} className={`ag-day ${d === today ? 'today' : ''}`} role="listitem" aria-label={longDate(d)}>
          <header className="ag-date">
            <span className="ag-num display">{Number(d.slice(8))}</span>
            <span className="ag-wd"><b>{relDay(d, today)}</b><span className="muted">{longDate(d).split(', ').slice(0, 1).join('')}</span></span>
          </header>
          <ul className="ag-list">
            {[...evs.map((o) => {
              const cal = calById.get(o.event.calendarId);
              return { ms: o.allDay ? -Infinity : o.startMs, el: (
                <li key={o.key}>
                  <button type="button" className={`ag-item hue-${cal?.hue ?? 'lav'}`} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); store.openEdit(o, draftFromOccurrence(o, zone), { left: r.left, right: r.right, top: r.top, bottom: r.bottom }); }}>
                    <span className="ag-time mono">{o.allDay ? 'all day' : `${timeLabel(o.startMs, zone, prefs.hour12)}`}<small>{o.allDay ? '' : timeLabel(o.endMs, zone, prefs.hour12)}</small></span>
                    <span className="ag-bead" aria-hidden="true" />
                    <span className="ag-main">
                      <span className="ag-title">{cal?.readOnly ? <ILock className="ev-lock" /> : null}{o.event.title}</span>
                      <span className="ag-sub muted">{cal?.name}{o.event.location ? <> · <IMapPin className="inline-ic" />{o.event.location}</> : null}</span>
                    </span>
                  </button>
                </li>
              ) };
            }), ...jelly.map(({ b, item }) => ({ ms: b.startMs, el: (
              <li key={b.taskId}>
                <button type="button" className="ag-item jelly" onClick={(e) => onJellyOpen(item!, e.currentTarget.getBoundingClientRect())}>
                  <span className="ag-time mono">{timeLabel(b.startMs, zone, prefs.hour12)}<small>{durationLabel(item!.durationMin)}</small></span>
                  <span className="ag-bead jelly-bead" style={jellyStyle(b.taskId)} aria-hidden="true" />
                  <span className="ag-main">
                    <span className="ag-title">{item!.title}</span>
                    <span className="ag-sub muted">Jelly block · settles around {timeLabel(b.startMs, zone, prefs.hour12)}</span>
                  </span>
                </button>
              </li>
            ) }))].sort((a, b) => a.ms - b.ms).map((x) => x.el)}
          </ul>
        </section>
      ))}
    </div>
  );
}
