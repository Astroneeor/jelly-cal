/** The jelly tray: quick capture, the focused day's blocks, overdue, undated Google Tasks per list, later. */
import { useState } from 'react';
import { durationLabel, timeLabel } from '../../cal/dates';
import { StateCard } from '../../design/Mascot';
import { ICheck, IClose, IJelly, IPlus } from '../../design/icons';
import { squash } from '../../design/spring';
import { relDay, trayGroups, type JellyItem } from '../logic';
import type { Store } from '../store';
import { jellyStyle, useJellyDrag } from './jellyDrag';

export function Tray({ store, onOpen, onClose, sheet = false }: { store: Store; onOpen: (item: JellyItem, rect: DOMRect) => void; onClose?: () => void; sheet?: boolean }) {
  const focus = store.view === 'day' || store.view === '3day' ? store.date : store.dates.includes(store.today) ? store.today : store.dates[0]!;
  const groups = trayGroups(store.items, store.tasks, focus);
  const [text, setText] = useState('');
  const jd = useJellyDrag();
  const dropActive = jd.drag?.target?.kind === 'tray';
  const day = store.jellyByDate.get(focus);
  const empty = !groups.day.length && !groups.waiting.length && !groups.later.length && !groups.overdue.length;

  const submit = async () => {
    if (!text.trim()) return;
    if (await store.quickJelly(text, focus)) {
      setText('');
      requestAnimationFrame(() => { const el = document.querySelector<HTMLElement>('.tray-day .tray-item:last-child'); if (el) squash(el, 0.22, 'bottom'); });
    }
  };

  const Item = ({ it, note }: { it: JellyItem; note?: string }) => {
    const b = day?.blocks.find((x) => x.taskId === it.key);
    const un = day?.unplaced.find((x) => x.taskId === it.key);
    const sub = note ?? (b ? `${timeLabel(b.startMs, store.zone, store.prefs.hour12)}${b.pinned ? ' · held' : ''}` : un ? un.reason : it.date ? relDay(it.date, store.today) : 'No day yet');
    return (
      <li className="tray-item-li">
        <div
          className={`tray-item jb-mini ${un ? 'unplaced' : ''}`} role="button" tabIndex={0} style={jellyStyle(it.key)} data-jelly-key={b ? undefined : it.key}
          aria-label={`${it.title}, ${durationLabel(it.durationMin)}, ${sub}. Drag onto a day, or press Enter to edit.`}
          onPointerDown={(e) => { const el = e.currentTarget; jd.press(e, it, { onClick: () => onOpen(it, el.getBoundingClientRect()) }); }}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(it, e.currentTarget.getBoundingClientRect()); } }}
        >
          <span className="ti-blob" aria-hidden="true" />
          <span className="ti-main">
            <span className="ti-title">{it.title}</span>
            <span className={`ti-sub ${un ? 'warn' : ''}`}>{sub}</span>
          </span>
          <span className="ti-dur mono">{durationLabel(it.durationMin)}</span>
        </div>
        <button type="button" className="icon-btn icon-btn-sm ti-done" aria-label={`Mark “${it.title}” done`} disabled={store.readOnly} onClick={() => void store.updateItem(it, { done: true })}><ICheck /></button>
      </li>
    );
  };

  return (
    <aside className={`tray ${sheet ? 'as-sheet' : ''} ${dropActive ? 'drop-on' : ''}`} aria-label="Jelly tray" data-drop="tray" data-testid="tray">
      <header className="tray-head">
        <span className="tray-badge" aria-hidden="true"><IJelly /></span>
        <div>
          <h2>Jelly</h2>
          <p className="muted">Flexible tasks that settle into free time</p>
        </div>
        {onClose ? <button type="button" className="icon-btn icon-btn-sm" onClick={onClose} aria-label="Close jelly tray"><IClose /></button> : null}
      </header>
      <form className="capture" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <label className="sr-only" htmlFor="jelly-capture">New jelly block for {relDay(focus, store.today)}, with a duration</label>
        <input id="jelly-capture" className="input" placeholder="Write report 90m" value={text} onChange={(e) => setText(e.target.value)} disabled={store.readOnly} autoComplete="off" />
        <button type="submit" className="icon-btn capture-add" aria-label="Add jelly block" disabled={!text.trim() || store.readOnly}><IPlus /></button>
      </form>

      <div className="tray-scroll">
        {empty ? (
          <StateCard compact mood="happy" hue="lav" title="Nothing wobbling yet">Type a task with a duration above, like “Read 45m”.</StateCard>
        ) : null}
        {groups.day.length ? (
          <section className="tray-group tray-day">
            <h3>{relDay(focus, store.today)}<span className="count">{groups.day.length}</span></h3>
            <ul>{groups.day.map((it) => <Item key={it.key} it={it} />)}</ul>
          </section>
        ) : null}
        {groups.overdue.length ? (
          <section className="tray-group">
            <h3>Earlier, not done<span className="count">{groups.overdue.length}</span></h3>
            <ul>{groups.overdue.map((it) => <Item key={it.key} it={it} note={`${relDay(it.date!, store.today)} · drag to a day`} />)}</ul>
          </section>
        ) : null}
        {groups.waiting.map((g) => (
          <section className="tray-group" key={g.listId}>
            <h3>{g.title}<span className="count">{g.items.length}</span></h3>
            <ul>{g.items.map((it) => <Item key={it.key} it={it} note="Waiting · drag onto a day" />)}</ul>
          </section>
        ))}
        {groups.later.length ? (
          <section className="tray-group">
            <h3>Coming up<span className="count">{groups.later.length}</span></h3>
            <ul>{groups.later.slice(0, 12).map((it) => <Item key={it.key} it={it} />)}</ul>
          </section>
        ) : null}
        {dropActive ? <div className="tray-drop-hint">Drop to take it off its day</div> : null}
      </div>
    </aside>
  );
}
