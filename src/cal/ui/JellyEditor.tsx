import { useEffect, useState } from 'react';
import { durationLabel, minToHhmm, wallMinutes } from '../dates';
import { draftFromRange } from '../editing';
import type { JellyWindow } from '../model';
import type { CalApi } from '../useCalendar';
import { IconJelly, IconPin, IconTrash } from './icons';
import { Popover } from './Popover';
import { TimeInput } from './TimeInput';

const PRESETS = [15, 30, 45, 60, 90, 120] as const;
type WinKind = JellyWindow['kind'];

export function JellyEditor({ api, id, anchor, onClose }: { api: CalApi; id: string; anchor: DOMRect | null; onClose: () => void }) {
  const t = api.jelly.find((x) => x.id === id);
  const [title, setTitle] = useState(t?.title ?? '');
  const [dur, setDur] = useState(t?.durationMin ?? 60);
  const [kind, setKind] = useState<WinKind>(t?.window?.kind ?? 'work');
  const [from, setFrom] = useState(t?.window?.kind === 'custom' ? t.window.from : '18:00');
  const [to, setTo] = useState(t?.window?.kind === 'custom' ? t.window.to : '22:00');
  const save = () => {
    if (!t) return;
    if (kind === 'custom' && to <= from) return;
    const window: JellyWindow | undefined = kind === 'anytime' ? { kind } : kind === 'custom' ? { kind, from, to } : undefined;
    const { window: _w, ...rest } = t;
    api.updateJelly({ ...rest, title: title.trim() || t.title, durationMin: Math.max(5, Math.min(600, Math.round(dur) || t.durationMin)), ...(window ? { window } : {}) });
    onClose();
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, [onClose]);
  if (!t) return null;
  const block = api.jellyByDate.get(t.date)?.blocks.find((b) => b.taskId === id);
  const unplaced = api.jellyByDate.get(t.date)?.unplaced.find((u) => u.taskId === id);
  const badWindow = kind === 'custom' && to <= from;
  return (
    <Popover anchor={anchor} onClose={onClose} label="Edit jelly block">
      <form className="ed ed--jelly" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <div className="ed-top"><span className="ed-jelly-mark"><IconJelly /></span><input className="ed-title" value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Task" /></div>
        <div className="jl-grid">
          <span>Duration</span>
          <span className="jl-dur">
            <input type="number" min={5} max={600} step={5} value={dur} onChange={(e) => setDur(Number(e.target.value))} aria-label="Duration in minutes" /> min
          </span>
          <span className="jl-presets">{PRESETS.map((p) => <button key={p} type="button" className={p === dur ? 'is-on' : ''} onClick={() => setDur(p)}>{durationLabel(p)}</button>)}</span>
          <span>Fits in</span>
          <select value={kind} onChange={(e) => setKind(e.target.value as WinKind)} aria-label="Time window">
            <option value="work">Work hours ({api.prefs.workStart}-{api.prefs.workEnd})</option>
            <option value="anytime">Anytime</option>
            <option value="custom">Custom hours</option>
          </select>
          {kind === 'custom' && (
            <span className="jl-range">
              <TimeInput value={from} hour12={api.prefs.hour12} onChange={setFrom} label="Window from" up /> to <TimeInput value={to} hour12={api.prefs.hour12} onChange={setTo} label="Window to" up />
            </span>
          )}
        </div>
        {badWindow && <p className="ed-error" role="alert">The window must end after it starts.</p>}
        <p className="ed-hint ed-hint--pad">
          {t.pinMin !== undefined && <IconPin />}
          {unplaced ? `Not scheduled: ${unplaced.reason}.`
            : block ? `${block.bumped ? 'Pinned spot was taken, so it slid to ' : block.pinned ? 'Pinned at ' : 'Placed at '}${minToHhmm(wallMinutes(block.startMs, api.zone))} for ${durationLabel(Math.round((block.endMs - block.startMs) / 60000))}.`
              : 'Placed automatically in the first free gap that fits.'}
        </p>
        <div className="ed-foot">
          <button type="button" className="btn btn--ghost btn--danger-text" onClick={() => { api.removeJelly(id); onClose(); }}><IconTrash /> Delete</button>
          <span className="grow" />
          {t.pinMin !== undefined && <button type="button" className="btn btn--ghost" title="Back to automatic placement" onClick={() => { api.unpinJelly(id); onClose(); }}>Unpin</button>}
          {block && <button type="button" className="btn btn--ghost" title="Turn this block into a fixed event at its current time" onClick={() => {
            const d = draftFromRange(block.startMs, block.endMs, false, api.zone, api.defaultCalendar);
            api.openNew({ ...d, title: t.title }, anchor);
            api.updateJelly({ ...t, done: true });
            onClose();
          }}>Lock in as event</button>}
          <button type="submit" className="btn btn--primary" disabled={badWindow}>Save</button>
        </div>
      </form>
    </Popover>
  );
}
