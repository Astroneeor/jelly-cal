/**
 * Design specimen of the main surface: the day ribbon with the anchor-move preview.
 * It renders hand-authored fixture schedules (src/fixtures/studyGymDay.ts). There is no
 * solver, persistence or sync behind it; one anchor (Gym) has one wired move (30 min earlier).
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { CSSProperties, FormEvent, KeyboardEvent, PointerEvent } from 'react';
import type { Allocation, Anchor, FlexTask, SolveResult } from '../domain/types';
import { base, gymMoved, gymMoveDelta, input, movedInput } from '../fixtures/studyGymDay';
import { clockLabel, duration, signedDuration } from './format';
import { StateSheet } from './StateSheet';

type Phase = 'base' | 'preview' | 'committed';

const PX_PER_MIN = 1.25;
const MOVE_MIN = -30;
const TALL_MIN = 60;
const ROOMY_MIN = 90;
const h = input.horizon;
const taskById = new Map<string, FlexTask>(input.tasks.map((t) => [t.id, t]));
const gymBase = input.anchors.find((a) => a.id === 'a-gym')!;
const deltaBySubject = new Map(gymMoveDelta.changed.map((d) => [d.subjectId, d]));
const hours = Array.from({ length: h.lengthMin / 60 + 1 }, (_, i) => i * 60);

const geo = (start: number, end: number, rank = 0) =>
  ({ '--start': start, '--span': end - start, '--rank': rank }) as CSSProperties;
const range = (s: number, e: number) => `${clockLabel(h, s)}–${clockLabel(h, e)}`;
const total = (r: SolveResult, taskId: string) =>
  r.allocations.filter((a) => a.taskId === taskId).reduce((n, a) => n + a.endMin - a.startMin, 0);
const explain = (r: SolveResult, id: string) =>
  (r.explanations.find((e) => e.subjectId === id) ?? base.explanations.find((e) => e.subjectId === id))?.detail;

const narrowQuery = '(max-width: 1099px)';
/** Below 1100px the ledger becomes the bottom drawer and takes the mode and capture controls with it. */
function useNarrow(): boolean {
  return useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia(narrowQuery);
      m.addEventListener('change', cb);
      return () => m.removeEventListener('change', cb);
    },
    () => window.matchMedia(narrowQuery).matches,
  );
}

export function Specimen() {
  const narrow = useNarrow();
  const [phase, setPhase] = useState<Phase>('base');
  const [selected, setSelected] = useState<string | null>(null);
  const [dragMin, setDragMin] = useState<number | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [captured, setCaptured] = useState<readonly string[]>([]);
  const dragOrigin = useRef<number | null>(null);
  const justDragged = useRef(false);

  const moved = phase !== 'base';
  const day = moved ? gymMoved : base;
  const anchors = moved ? movedInput.anchors : input.anchors;
  const previewing = phase === 'preview';
  const freeMin = day.free.filter((f) => f.kind === 'free').reduce((n, f) => n + f.endMin - f.startMin, 0);
  const unscheduledCount = day.unscheduled.length + captured.length;

  const select = (id: string) => {
    // The click that ends a drag is not a selection (it would open the drawer over the ribbon on a phone).
    if (justDragged.current) { justDragged.current = false; return; }
    setSelected(id);
    setDrawerOpen(true);
  };
  const startPreview = () => phase === 'base' && setPhase('preview');
  const cancel = () => previewing && setPhase('base');
  const commit = () => previewing && setPhase('committed');
  const undo = () => phase === 'committed' && setPhase('base');

  // Escape cancels a pending preview from anywhere on the page, not only while Gym has focus.
  useEffect(() => {
    if (!previewing) return;
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') setPhase('base'); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [previewing]);

  const onGymKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowUp' && phase === 'base') { e.preventDefault(); startPreview(); }
    else if (e.key === 'ArrowDown' && previewing) { e.preventDefault(); cancel(); }
    else if (e.key === 'Enter' && previewing) { e.preventDefault(); commit(); }
  };
  const onGripDown = (e: PointerEvent<HTMLSpanElement>) => {
    if (phase === 'committed') return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragOrigin.current = e.clientY - (previewing ? MOVE_MIN * PX_PER_MIN : 0);
    setDragMin(previewing ? MOVE_MIN : 0);
  };
  const onGripMove = (e: PointerEvent<HTMLSpanElement>) => {
    if (dragOrigin.current === null) return;
    const raw = (e.clientY - dragOrigin.current) / PX_PER_MIN;
    const snapped = Math.max(MOVE_MIN, Math.min(0, Math.round(raw / 5) * 5));
    if (Math.abs(e.clientY - dragOrigin.current) > 3) justDragged.current = true;
    setDragMin(snapped);
    setPhase(snapped <= MOVE_MIN / 2 ? 'preview' : 'base');
  };
  const onGripUp = () => {
    dragOrigin.current = null;
    setDragMin(null);
  };
  const onCapture = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const field = e.currentTarget.elements.namedItem('capture') as HTMLInputElement;
    const title = field.value.trim();
    if (!title) return;
    setCaptured((c) => [...c, title]);
    field.value = '';
    setDrawerOpen(true);
  };

  const renderAnchor = (a: Anchor) => {
    const isGym = a.id === 'a-gym';
    const start = isGym && dragMin !== null ? gymBase.startMin + dragMin : a.startMin;
    const end = start + (a.endMin - a.startMin);
    const d = previewing ? deltaBySubject.get(a.id) : undefined;
    return (
      <li key={a.id} className={`block block--anchor${isGym && dragMin !== null ? ' is-dragging' : ''}`} style={geo(start, end)} data-testid={`block-${a.id}`}>
        <button type="button" className="block-hit" aria-pressed={selected === a.id} onClick={() => select(a.id)} onKeyDown={isGym ? onGymKey : undefined}
          aria-describedby={isGym ? 'gym-hint' : undefined}>
          <span className="block-title">{a.title}</span>
          <span className="block-time">{range(start, end)}</span>
          <span className="block-kind">fixed</span>
          {d && <span className="chip chip--delta">{signedDuration(d.startDeltaMin)} start</span>}
          {isGym && phase !== 'committed' && (
            <span className="grip" aria-hidden="true" onPointerDown={onGripDown} onPointerMove={onGripMove} onPointerUp={onGripUp} onPointerCancel={onGripUp}>
              <span /><span /><span />
            </span>
          )}
        </button>
      </li>
    );
  };

  const renderAllocation = (al: Allocation, index: number) => {
    const t = taskById.get(al.taskId)!;
    const parts = day.allocations.filter((x) => x.taskId === al.taskId);
    const part = parts.length > 1 ? `part ${parts.indexOf(al) + 1} of ${parts.length}` : null;
    const span = al.endMin - al.startMin;
    const sum = total(day, t.id);
    const done = al.state !== 'planned';
    const d = previewing ? deltaBySubject.get(t.id) : undefined;
    const showDelta = d && (parts.length === 1 || al.id === 'al-pset-2');
    const stretch = t.maxMin - t.minMin;
    const pct = (v: number) => `${stretch > 0 ? Math.round((Math.min(Math.max(v, t.minMin), t.maxMin) - t.minMin) / stretch * 100) : 100}%`;
    const limit = done ? null : sum >= t.maxMin ? 'at max' : sum <= t.minMin ? 'at min' : null;
    return (
      <li key={al.id} className={`block block--flex${done ? ' block--done' : ''}${span >= TALL_MIN ? ' block--tall' : ''}${span >= ROOMY_MIN ? ' block--roomy' : ''}`}
        style={geo(al.startMin, al.endMin, Math.abs(index - 4))} data-testid={`block-${al.id}`}>
        <button type="button" className="block-hit" aria-pressed={selected === t.id} onClick={() => select(t.id)}>
          <span className="block-title">{t.title}</span>
          <span className="block-time">{range(al.startMin, al.endMin)}</span>
          {done && <span className="block-kind">done</span>}
          {!done && <span className="sr-only">flexible</span>}
          {part && <span className="block-kind">{part}</span>}
          {limit && <span className="block-kind">{limit}</span>}
          {showDelta && <span className="chip chip--delta">{signedDuration(d.durationDeltaMin)}</span>}
          {!done && (
            <span className="block-meta">
              <span className="gauge" aria-hidden="true">
                <span className="gauge-target" style={{ left: pct(t.targetMin) }} />
                <span className="gauge-now" style={{ left: pct(sum) }} />
              </span>
              <span>
                {duration(sum)}{part ? ' in all' : ''} · can be {duration(t.minMin)} to {duration(t.maxMin)}
              </span>
            </span>
          )}
        </button>
      </li>
    );
  };

  const selectedTask = selected ? taskById.get(selected) : undefined;
  const selectedAnchor = selected ? anchors.find((a) => a.id === selected) : undefined;
  const selectedTitle = selectedTask?.title ?? selectedAnchor?.title;

  const controls = (
    <div className="controls">
          <fieldset className="modes">
            <legend>Spare time</legend>
            <label><input type="radio" name="mode" defaultChecked /><span>Share it out</span></label>
            <label><input type="radio" name="mode" disabled /><span>Keep targets</span></label>
            <label><input type="radio" name="mode" disabled /><span>Overflow list</span></label>
            <p className="note">Specimen shows “share it out” (proportional fill) only.</p>
          </fieldset>

          <form className="capture" onSubmit={onCapture}>
            <label htmlFor="capture">Quick capture</label>
            <div className="capture-row">
              <input id="capture" name="capture" type="text" autoComplete="off" placeholder="Something to fit in" />
              <button type="submit" className="btn">Add</button>
            </div>
            <p className="note">Lands in Unscheduled. Nothing moves until you place it.</p>
          </form>
    </div>
  );
  const bar = (
          <div className="bar" role="status" aria-live="polite" data-phase={phase}>
            {previewing && (
              <>
                <p><strong>Preview</strong> Gym {clockLabel(h, 600)} → {clockLabel(h, 570)}. 3 tasks would adjust. Nothing is saved yet.</p>
                <span className="bar-actions">
                  <button type="button" className="btn btn--solid" onClick={commit}>Keep change</button>
                  <button type="button" className="btn" onClick={cancel}>Cancel</button>
                </span>
              </>
            )}
            {phase === 'committed' && (
              <>
                <p>Gym moved to {clockLabel(h, 570)}. 3 tasks adjusted.</p>
                <span className="bar-actions"><button type="button" className="btn" onClick={undo}>Undo</button></span>
              </>
            )}
          </div>
  );

  return (
    <>
      <div className="page">
        <header className="masthead">
          <p className="eyebrow">Thu 12 Nov 2026 · {h.zone.replace('_', ' ')}</p>
          <h1>Thursday</h1>
          <p className="lede">Four fixed things. Everything else stretches to fit between them.</p>

          {!narrow && controls}

          <p className="note" id="gym-hint">Try it: drag Gym by its grip, or focus Gym and press ↑. You see what would change before anything is saved.</p>
        </header>

        <main className="day" aria-label="Day ribbon">
          <ol className="ribbon" style={{ '--len': h.lengthMin, '--ppm': `${PX_PER_MIN}px` } as CSSProperties}>
            <li className="past" style={geo(0, h.nowMin ?? 0)} aria-hidden="true"><span>earlier today, kept as it happened</span></li>
            {hours.map((m) => (
              <li key={m} className="hour" style={{ '--start': m } as CSSProperties} aria-hidden="true"><span>{clockLabel(h, m)}</span></li>
            ))}
            {previewing && gymMoveDelta.changed.flatMap((d) => {
              const olds = d.kind === 'anchor' ? [gymBase] : base.allocations.filter((a) => a.taskId === d.subjectId);
              return olds
                .filter((o) => !gymMoved.allocations.some((n) => n.id === o.id && n.startMin === o.startMin && n.endMin === o.endMin))
                .map((o) => <li key={`ghost-${o.id}`} className={`ghost${d.kind === 'anchor' ? ' ghost--anchor' : ''}`} style={geo(o.startMin, o.endMin)} aria-hidden="true" data-testid={`ghost-${o.id}`} />);
            })}
            {[
              ...anchors.map((a) => ({ at: a.startMin, node: renderAnchor(a) })),
              ...day.allocations.map((al, i) => ({ at: al.startMin, node: renderAllocation(al, i) })),
              ...day.free.map((f) => ({
                at: f.startMin,
                node: f.kind === 'break' ? (
                  <li key="break" className="block block--break" style={geo(f.startMin, f.endMin, 1)} data-testid="block-break">
                    <span className="block-time">break · {duration(f.endMin - f.startMin)}</span>
                  </li>
                ) : (
                  <li key={`free-${f.startMin}`} className="block block--free" style={geo(f.startMin, f.endMin)} data-testid="block-free">
                    <span className="block-time">Free · {duration(f.endMin - f.startMin)} · {range(f.startMin, f.endMin)}</span>
                  </li>
                ),
              })),
              // The now marker sits in reading order, just before whatever starts at now.
              { at: (h.nowMin ?? 0) - 0.5, node: <li key="now" className="now" style={{ '--start': h.nowMin ?? 0 } as CSSProperties}><span>now {clockLabel(h, h.nowMin ?? 0)}</span></li> },
            ]
              .sort((a, b) => a.at - b.at)
              .map((x) => x.node)}
          </ol>
        </main>

        <aside className="ledger" data-open={drawerOpen} aria-label="Day ledger">
          {bar}
          <button type="button" className="ledger-toggle" aria-expanded={drawerOpen} aria-controls="ledger-body" onClick={() => setDrawerOpen((o) => !o)}>
            <span className="ledger-handle" aria-hidden="true" />
            <span>{unscheduledCount} unscheduled · {duration(freeMin)} free</span>
            <span className="ledger-toggle-verb">{drawerOpen ? 'Close' : 'Open'}</span>
          </button>
          <div id="ledger-body" className="ledger-body">
            {previewing && (
              <section data-testid="ledger-changes">
                <h2>What would change</h2>
                <ul className="changes">
                  {gymMoveDelta.changed.map((d) => (
                    <li key={d.subjectId}>
                      <p className="changes-head">
                        <span>{d.kind === 'anchor' ? 'Gym' : taskById.get(d.subjectId)!.title}</span>
                        <span className="chip chip--delta">{d.kind === 'anchor' ? `${signedDuration(d.startDeltaMin)} start` : signedDuration(d.durationDeltaMin)}</span>
                      </p>
                      <p>{explain(gymMoved, d.subjectId)}</p>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <section data-testid="ledger-why">
              <h2>{selectedTitle ? `Why “${selectedTitle}” sits here` : 'Why it sits here'}</h2>
              {selected && selectedTitle ? (
                <>
                  <p>{selectedAnchor ? (selected === 'a-gym' && moved ? explain(gymMoved, 'a-gym') : 'Fixed. Flexible work is arranged around it and never moves it.') : explain(day, selected)}</p>
                  {selectedTask && (
                    <p className="bounds" data-testid="ledger-bounds">
                      {total(day, selectedTask.id) > 0 ? `${duration(total(day, selectedTask.id))} today` : 'Not placed'} · can be {duration(selectedTask.minMin)} to {duration(selectedTask.maxMin)} · target {duration(selectedTask.targetMin)}
                    </p>
                  )}
                  {selected === 'a-gym' && phase === 'base' && (
                    <button type="button" className="btn" onClick={startPreview}>Preview 30 min earlier</button>
                  )}
                </>
              ) : (
                <p className="note">Select any block to read the rule that put it there.</p>
              )}
            </section>
            <section data-testid="ledger-unscheduled">
              <h2>Unscheduled <span className="count">{unscheduledCount}</span></h2>
              <ul className="waiting">
                {day.unscheduled.map((u) => (
                  <li key={u.taskId}>
                    <button type="button" className="waiting-item" aria-pressed={selected === u.taskId} onClick={() => select(u.taskId)}>
                      <span className="block-title">{taskById.get(u.taskId)!.title}</span>
                      <span className="block-time">needs {duration(taskById.get(u.taskId)!.minMin)} unbroken · Lunch → Gym only</span>
                    </button>
                  </li>
                ))}
                {captured.map((c, i) => (
                  <li key={`${c}-${i}`}>
                    <span className="waiting-item">
                      <span className="block-title">{c}</span>
                      <span className="block-time">captured · needs a length and a gap</span>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
            {narrow && <section>{controls}</section>}
          </div>
        </aside>
      </div>
      <StateSheet />
    </>
  );
}
