/** Forms for the parts of a day: an anchor, a flexible task, and starting a day. Native <dialog> for focus and Escape. */
import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { deriveGaps } from '../domain/gaps';
import type { Anchor, FlexTask, Horizon, ScheduleDoc, SolveInput } from '../domain/types';
import { horizonErrorText, newDay, TEMPLATES } from '../state/day';
import { clockLabel, isValidZone, wallToMinute } from '../time/zone';
import { gapLabel, range } from './format';
import { browserZone } from './useDay';

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => { if (d?.open) d.close(); };
  }, []);
  return (
    <dialog ref={ref} className="sheet-dialog" aria-labelledby={id} onCancel={(e) => { e.preventDefault(); onClose(); }} onClick={(e) => { if (e.target === ref.current) onClose(); }}>
      <div className="sheet-dialog-body">
        <h2 id={id}>{title}</h2>
        {children}
      </div>
    </dialog>
  );
}

function Problems({ list }: { list: readonly string[] }) {
  if (list.length === 0) return null;
  return (
    <ul className="problems" role="alert">
      {list.map((p) => <li key={p}>{p}</li>)}
    </ul>
  );
}

type DayHorizon = Omit<Horizon, 'nowMin'>;

export function AnchorForm({ horizon, anchor, onSubmit, onClose }: { horizon: DayHorizon; anchor: Anchor | null; onSubmit: (a: Omit<Anchor, 'id'>) => void; onClose: () => void }) {
  const [title, setTitle] = useState(anchor?.title ?? '');
  const [from, setFrom] = useState(anchor ? clockLabel(horizon, anchor.startMin) : '');
  const [to, setTo] = useState(anchor ? clockLabel(horizon, anchor.endMin) : '');
  const [problems, setProblems] = useState<string[]>([]);
  const window_ = range(horizon, 0, horizon.lengthMin);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const p: string[] = [];
    const name = title.trim();
    if (name.length === 0) p.push('Give it a name.');
    if (name.length > 120) p.push('Keep the name under 120 characters.');
    const s = wallToMinute(horizon, from);
    // An end time is looked for after the start, so 23:30 → 00:30 works on an overnight day.
    const eAll = wallToMinute(horizon, to);
    let end = eAll;
    if (s && eAll && eAll.min <= s.min) {
      const later = wallToMinute({ ...horizon, startInstant: new Date(Date.parse(horizon.startInstant) + (s.min + 1) * 60_000).toISOString() }, to);
      end = later ? { min: later.min + s.min + 1, adjusted: later.adjusted } : null;
    }
    if (!s) p.push(from.trim() === '' ? 'Choose a start time.' : `The start is outside this day (${window_}).`);
    if (!eAll) p.push(to.trim() === '' ? 'Choose an end time.' : `The end is outside this day (${window_}).`);
    else if (s && (!end || end.min <= s.min)) p.push('The end needs to be after the start.');
    setProblems(p);
    if (p.length > 0 || !s || !end) return;
    onSubmit({ title: name, startMin: s.min, endMin: end.min, source: anchor?.source ?? 'manual' });
  };

  return (
    <Dialog title={anchor ? `Edit “${anchor.title}”` : 'Add a fixed point'} onClose={onClose}>
      <form className="form" onSubmit={submit} noValidate>
        <p className="note">Something that happens at a set time. Flexible work is arranged around it and never moves it.</p>
        <label className="field"><span>Name</span><input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} autoFocus autoComplete="off" placeholder="Gym" /></label>
        <div className="field-row">
          <label className="field"><span>Starts</span><input type="time" value={from} onChange={(e) => setFrom(e.target.value)} step={300} required /></label>
          <label className="field"><span>Ends</span><input type="time" value={to} onChange={(e) => setTo(e.target.value)} step={300} required /></label>
        </div>
        <p className="note">Times are in {horizon.zone.replace(/_/g, ' ')}. This day runs {window_}.</p>
        <Problems list={problems} />
        <div className="form-actions">
          <button type="submit" className="btn btn--solid">{anchor ? 'Preview change' : 'Add'}</button>
          <button type="button" className="btn" onClick={onClose}>Close</button>
        </div>
      </form>
    </Dialog>
  );
}

const PRIORITIES = [[1, '1 · placed first'], [2, '2'], [3, '3'], [4, '4 · placed last']] as const;
const WEIGHTS = [[0, '0 · takes no spare time'], [1, '1'], [2, '2'], [3, '3'], [4, '4'], [5, '5']] as const;

export function TaskForm({ input, task, onSubmit, onClose }: { input: SolveInput; task: FlexTask | null; onSubmit: (t: Omit<FlexTask, 'id'>) => void; onClose: () => void }) {
  const gaps = deriveGaps(input.horizon.lengthMin, input.anchors);
  const [title, setTitle] = useState(task?.title ?? '');
  const [target, setTarget] = useState(String(task?.targetMin ?? 45));
  const [min, setMin] = useState(String(task?.minMin ?? 30));
  const [max, setMax] = useState(String(task?.maxMin ?? 90));
  const [priority, setPriority] = useState(task?.priority ?? 2);
  const [weight, setWeight] = useState(task?.weight ?? 1);
  const [splittable, setSplittable] = useState(task?.splittable ?? false);
  const [chunk, setChunk] = useState(String(task?.minChunkMin ?? 15));
  const [where, setWhere] = useState<'auto' | 'gaps'>(task?.placement.kind ?? 'auto');
  const [chosen, setChosen] = useState<readonly string[]>(task?.placement.kind === 'gaps' ? task.placement.gapIds.filter((id) => gaps.some((g) => g.id === id)) : []);
  const [after, setAfter] = useState(task?.after?.[0] ?? '');
  const [problems, setProblems] = useState<string[]>([]);
  const others = input.tasks.filter((t) => t.id !== task?.id);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const p: string[] = [];
    const name = title.trim();
    const [tg, mn, mx, ck] = [target, min, max, chunk].map((v) => (/^\d+$/.test(v.trim()) ? Number(v) : NaN)) as [number, number, number, number];
    if (name.length === 0) p.push('Give it a name.');
    if (name.length > 120) p.push('Keep the name under 120 characters.');
    if ([tg, mn, mx].some(Number.isNaN)) p.push('Lengths are whole minutes.');
    else {
      if (mn < 1) p.push('The shortest length is at least 1 minute.');
      if (mn > tg) p.push('The shortest length cannot be more than the target.');
      if (mx < tg) p.push('The longest length cannot be less than the target.');
      if (mx > input.horizon.lengthMin) p.push('The longest length is more than the whole day.');
    }
    if (splittable && (Number.isNaN(ck) || ck < 1 || ck > mn)) p.push('The smallest piece is between 1 minute and the shortest length.');
    if (where === 'gaps' && chosen.length === 0) p.push('Choose at least one gap, or let it go anywhere.');
    setProblems(p);
    if (p.length > 0) return;
    onSubmit({
      title: name, targetMin: tg, minMin: mn, maxMin: mx, priority, weight, splittable,
      ...(splittable ? { minChunkMin: ck } : {}),
      ...(after ? { after: [after, ...(task?.after ?? []).slice(1).filter((d) => d !== after)] } : {}),
      placement: where === 'auto' ? { kind: 'auto' } : { kind: 'gaps', gapIds: chosen },
    });
  };
  const toggle = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));

  return (
    <Dialog title={task ? `Edit “${task.title}”` : 'Add flexible work'} onClose={onClose}>
      <form className="form" onSubmit={submit} noValidate>
        <label className="field"><span>Name</span><input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} autoFocus autoComplete="off" placeholder="Essay draft" /></label>
        <div className="field-row field-row--3">
          <label className="field"><span>Target, min</span><input inputMode="numeric" value={target} onChange={(e) => setTarget(e.target.value)} /></label>
          <label className="field"><span>Shortest</span><input inputMode="numeric" value={min} onChange={(e) => setMin(e.target.value)} /></label>
          <label className="field"><span>Longest</span><input inputMode="numeric" value={max} onChange={(e) => setMax(e.target.value)} /></label>
        </div>
        <fieldset className="choice">
          <legend>Where it may go</legend>
          <label><input type="radio" name="where" checked={where === 'auto'} onChange={() => setWhere('auto')} /><span>Anywhere it fits first</span></label>
          <label><input type="radio" name="where" checked={where === 'gaps'} onChange={() => setWhere('gaps')} /><span>Only in the gaps I choose</span></label>
          {where === 'gaps' && (
            <div className="gap-list">
              {gaps.length === 0 && <p className="note">There is no open gap in this day.</p>}
              {gaps.map((g) => (
                <label key={g.id}><input type="checkbox" checked={chosen.includes(g.id)} onChange={() => toggle(g.id)} /><span>{gapLabel(g, input)} <em>{range(input.horizon, g.startMin, g.endMin)}</em></span></label>
              ))}
            </div>
          )}
        </fieldset>
        <div className="field-row">
          <label className="field"><span>Priority</span>
            <select value={priority} onChange={(e) => setPriority(Number(e.target.value))}>{PRIORITIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          </label>
          <label className="field"><span>Share of spare time</span>
            <select value={weight} onChange={(e) => setWeight(Number(e.target.value))}>{WEIGHTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          </label>
        </div>
        <fieldset className="choice">
          <legend>Shape</legend>
          <label><input type="checkbox" checked={splittable} onChange={(e) => setSplittable(e.target.checked)} /><span>Can be split around fixed points</span></label>
          {splittable && <label className="field field--inline"><span>Smallest piece, min</span><input inputMode="numeric" value={chunk} onChange={(e) => setChunk(e.target.value)} /></label>}
        </fieldset>
        {others.length > 0 && (
          <label className="field"><span>Comes after</span>
            <select value={after} onChange={(e) => setAfter(e.target.value)}>
              <option value="">Nothing in particular</option>
              {others.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
            </select>
          </label>
        )}
        <Problems list={problems} />
        <div className="form-actions">
          <button type="submit" className="btn btn--solid">{task ? 'Preview change' : 'Add'}</button>
          <button type="button" className="btn" onClick={onClose}>Close</button>
        </div>
      </form>
    </Dialog>
  );
}

/** Shown when the chosen date has no document yet. One decision, with sensible defaults already filled in. */
export function StartDay({ date, onStart }: { date: string; onStart: (doc: ScheduleDoc) => void }) {
  const [templateId, setTemplateId] = useState('study-gym');
  const [zone, setZone] = useState(browserZone);
  const [startWall, setStartWall] = useState('07:00');
  const [endWall, setEndWall] = useState('23:00');
  const [problem, setProblem] = useState<string | null>(null);
  const zoneOk = isValidZone(zone.trim());

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const r = newDay({ date, zone: zone.trim(), startWall, endWall, templateId });
    if (!r.ok) { setProblem(horizonErrorText(r.error)); return; }
    onStart(r.value);
  };
  return (
    <form className="start" onSubmit={submit} data-testid="start-day" noValidate>
      <p className="block-title">Nothing planned for this day yet</p>
      <p className="note">Start from a shape, then change anything. Everything stays in this browser unless you turn sync on.</p>
      <fieldset className="choice">
        <legend>Start from</legend>
        {TEMPLATES.map((t) => (
          <label key={t.id}><input type="radio" name="template" checked={templateId === t.id} onChange={() => setTemplateId(t.id)} /><span className="template"><strong>{t.name}</strong><span className="note">{t.blurb}</span></span></label>
        ))}
      </fieldset>
      <details className="more">
        <summary>Hours and time zone</summary>
        <div className="field-row">
          <label className="field"><span>Day starts</span><input type="time" value={startWall} onChange={(e) => setStartWall(e.target.value)} step={900} /></label>
          <label className="field"><span>Day ends</span><input type="time" value={endWall} onChange={(e) => setEndWall(e.target.value)} step={900} /></label>
        </div>
        <label className="field"><span>Time zone (IANA name)</span><input value={zone} onChange={(e) => setZone(e.target.value)} autoComplete="off" spellCheck={false} aria-invalid={!zoneOk} /></label>
        <p className="note">An end at or before the start runs into the next morning. Days with a clock change come out 23 or 25 hours long.</p>
      </details>
      {problem && <ul className="problems" role="alert"><li>{problem}</li></ul>}
      <div className="form-actions"><button type="submit" className="btn btn--solid">Start this day</button></div>
    </form>
  );
}
