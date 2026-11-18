/** Jelly blocks that fit nowhere on their day. Drag one onto the grid to pin it, or click it to change its length or window. */
import { durationLabel, shortDate } from '../dates';
import type { CalApi } from '../useCalendar';
import { IconJelly } from './icons';
import type { JellyDnd } from './jellyDrag';

export function JellyTray({ api, dnd, onEdit }: { api: CalApi; dnd: JellyDnd; onEdit: (id: string, rect: DOMRect) => void }) {
  if (!api.prefs.jelly || (api.view !== 'day' && api.view !== 'week')) return null;
  const items = api.dates.flatMap((d) => (api.jellyByDate.get(d)?.unplaced ?? []).map((u) => ({ ...u, date: d })));
  if (items.length === 0) return null;
  return (
    <section className="tray" aria-label="Unscheduled jelly" data-testid="jelly-tray">
      <span className="tray-h"><IconJelly /> Unscheduled</span>
      <div className="tray-list">
        {items.map((u) => {
          const t = api.jelly.find((x) => x.id === u.taskId);
          if (!t) return null;
          return (
            <button
              key={u.taskId}
              className={`tray-chip${dnd.dragId === u.taskId ? ' is-dragging' : ''}`}
              data-testid="tray-chip"
              title={`${t.title}: ${u.reason}. Drag onto the grid to pin it.`}
              onPointerDown={(e) => { const el = e.currentTarget; dnd.begin(e, { id: t.id, title: t.title, durationMin: t.durationMin, offsetMin: 10, onClick: () => onEdit(t.id, el.getBoundingClientRect()) }); }}
              onKeyDown={(e) => { if (e.key === 'Enter') onEdit(t.id, e.currentTarget.getBoundingClientRect()); }}
            >
              <b>{t.title}</b>
              <small>{durationLabel(t.durationMin)}{api.dates.length > 1 ? ` · ${shortDate(u.date)}` : ''} · {u.reason}</small>
            </button>
          );
        })}
      </div>
      <span className="tray-tip">Drag onto the grid to pin it</span>
    </section>
  );
}
