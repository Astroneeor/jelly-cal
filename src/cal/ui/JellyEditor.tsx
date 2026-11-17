import { useState } from 'react';
import { durationLabel, minToHhmm, wallMinutes } from '../dates';
import { draftFromRange } from '../editing';
import type { CalApi } from '../useCalendar';
import { IconJelly, IconTrash } from './icons';
import { Popover } from './Popover';

export function JellyEditor({ api, id, anchor, onClose }: { api: CalApi; id: string; anchor: DOMRect | null; onClose: () => void }) {
  const t = api.jelly.find((x) => x.id === id);
  const [title, setTitle] = useState(t?.title ?? '');
  const [target, setTarget] = useState(t?.targetMin ?? 60);
  const [min, setMin] = useState(t?.minMin ?? 30);
  const [max, setMax] = useState(t?.maxMin ?? 120);
  if (!t) return null;
  const block = api.jellyByDate.get(t.date)?.blocks.find((b) => b.taskId === id);
  const step = (v: number, on: (n: number) => void) => (
    <span className="stepper">
      <button type="button" onClick={() => on(Math.max(5, v - 15))} aria-label="Less">-</button>
      <b>{durationLabel(v)}</b>
      <button type="button" onClick={() => on(Math.min(600, v + 15))} aria-label="More">+</button>
    </span>
  );
  const save = () => {
    const tg = Math.max(5, target);
    api.updateJelly({ ...t, title: title.trim() || t.title, targetMin: tg, minMin: Math.min(min, tg), maxMin: Math.max(max, tg) });
    onClose();
  };
  return (
    <Popover anchor={anchor} onClose={onClose} label="Edit jelly task">
      <div className="ed ed--jelly">
        <div className="ed-top"><span className="ed-jelly-mark"><IconJelly /></span><input className="ed-title" value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Task" onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') onClose(); }} autoFocus /></div>
        <p className="ed-hint ed-hint--pad">Jelly time settles into the free gaps of {t.date} and stretches between its minimum and maximum as your events move.</p>
        <div className="jl-grid">
          <span>Minimum</span>{step(min, setMin)}
          <span>Target</span>{step(target, setTarget)}
          <span>Maximum</span>{step(max, setMax)}
        </div>
        {block && <p className="ed-hint ed-hint--pad">Now placed at {minToHhmm(wallMinutes(block.startMs, api.zone))} for {durationLabel(Math.round((block.endMs - block.startMs) / 60000))}.</p>}
        <div className="ed-foot">
          <button type="button" className="btn btn--ghost btn--danger-text" onClick={() => { api.removeJelly(id); onClose(); }}><IconTrash /> Delete</button>
          <span className="grow" />
          {block && <button type="button" className="btn btn--ghost" title="Turn this block into a fixed event at its current time" onClick={() => {
            const d = draftFromRange(block.startMs, block.endMs, false, api.zone, api.defaultCalendar);
            api.openNew({ ...d, title: t.title }, anchor);
            api.updateJelly({ ...t, done: true });
            onClose();
          }}>Lock in as event</button>}
          <button type="button" className="btn btn--primary" onClick={save}>Save</button>
        </div>
      </div>
    </Popover>
  );
}
