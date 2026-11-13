/** Jelly Timeline: one day, drawn as a ribbon. This file only composes; rules live in domain/ and state/. */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { FormEvent } from 'react';
import { icsCalendar } from './adapters/calendar-ics';
import { exportDoc, importDoc } from './adapters/json-io';
import type { ImportError } from './adapters/json-io';
import type { SolveMode } from './domain/types';
import { dayId } from './state/day';
import { edits, nextId } from './state/planner';
import { localDateOf } from './time/zone';
import { AnchorForm, StartDay, TaskForm } from './ui/Forms';
import { dayTitle, duration } from './ui/format';
import { Ledger } from './ui/Ledger';
import { Ribbon } from './ui/Ribbon';
import type { Selection } from './ui/Ribbon';
import { browserZone, useDay } from './ui/useDay';
import { useSync } from './ui/useSync';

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

const MODES: readonly (readonly [SolveMode, string, string])[] = [
  ['proportional', 'Share it out', 'Spare time is shared by weight, up to each maximum.'],
  ['target', 'Keep targets', 'Blocks keep their target length. Spare time is left free.'],
  ['overflow', 'Overflow list', 'Whatever cannot have its whole target waits in Unscheduled.'],
];

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function importErrorLines(e: ImportError): string[] {
  switch (e.kind) {
    case 'not-json': return ['That file is not a Jelly Timeline export (it is not JSON). Nothing was changed.'];
    case 'too-large': return ['That file is too large to be a day export. Nothing was changed.'];
    case 'not-a-schedule': return ['That file is JSON, but not a Jelly Timeline day. Nothing was changed.'];
    case 'newer-schema': return [`That file was made by a newer version (format ${e.found}). Update this app to open it. Nothing was changed.`];
    case 'invalid': return ['That file has problems, so nothing was changed:', ...e.problems];
  }
}

type FormState = { readonly kind: 'anchor' | 'task'; readonly id: string | null } | null;

export function App() {
  const day = useDay();
  const sync = useSync(day);
  const narrow = useNarrow();
  const { state, shown, preview, dispatch, phase, date } = day;
  const [selection, setSelection] = useState<Selection>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [form, setForm] = useState<FormState>(null);
  const [report, setReport] = useState<{ tone: 'done' | 'refused'; lines: readonly string[] } | null>(null);

  // A report that caused the date change (an import into another day) survives that one change.
  const keepReport = useRef(false);
  useEffect(() => { setSelection(null); setForm(null); if (!keepReport.current) setReport(null); keepReport.current = false; }, [date]);
  // Async file handlers read the day that is open when they finish, not the one open when they started.
  const live = useRef({ date, state, phase: day.phase });
  live.current = { date, state, phase: day.phase };

  // Escape cancels a pending preview from anywhere; Ctrl/Cmd+Z and Shift+Z are undo and redo outside text fields.
  const drafting = !!state?.draft;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return;
      const typing = e.target instanceof HTMLElement && e.target.matches('input, textarea, select');
      if (e.key === 'Escape' && drafting) dispatch({ type: 'cancel' });
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); dispatch({ type: e.shiftKey ? 'redo' : 'undo' }); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drafting, dispatch]);

  const select = useCallback((s: Selection) => { setSelection(s); if (s) setDrawerOpen(true); }, []);
  // On a phone the drawer opened over the block that was just selected (stage 05 screenshot
  // phone-390-selected). Once it is open, bring that block into the strip of ribbon above it.
  const scrollTarget = useRef<string | null>(null);
  useEffect(() => {
    if (!narrow || !drawerOpen || !selection) return;
    const key = selection.allocationId ?? selection.id;
    if (scrollTarget.current === key) return;
    scrollTarget.current = key;
    const frame = window.requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(`[data-testid="block-${CSS.escape(key)}"]`);
      const drawer = document.querySelector<HTMLElement>('.ledger');
      if (!el || !drawer) return;
      const r = el.getBoundingClientRect();
      const visibleBottom = drawer.getBoundingClientRect().top;
      const margin = 40; // room for a now tag sitting on the line above the block
      if (r.top < margin || r.top > visibleBottom - 48) {
        const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        window.scrollBy({ top: r.top - margin, behavior: reduce ? 'auto' : 'smooth' });
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [narrow, drawerOpen, selection]);
  useEffect(() => { if (!drawerOpen || !selection) scrollTarget.current = null; }, [drawerOpen, selection]);
  const doc = state ? (state.draft?.doc ?? state.committed) : null;

  const onCapture = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!state) return;
    const field = e.currentTarget.elements.namedItem('capture') as HTMLInputElement;
    const title = field.value.trim().slice(0, 120);
    if (!title) return;
    const id = nextId('t', (state.draft?.doc ?? state.committed).tasks.map((t) => t.id));
    // Captured work has a default length and no gap, so it lands in Unscheduled and moves nothing.
    dispatch({ type: 'propose', label: `Captured “${title}”`, subjectId: id, edit: edits.putTask({ id, title, targetMin: 30, minMin: 15, maxMin: 60, priority: 3, weight: 1, splittable: false, placement: { kind: 'gaps', gapIds: [] } }) });
    field.value = '';
    setSelection({ kind: 'task', id });
    setDrawerOpen(true);
  };

  const files = {
    report,
    exportJson: () => { if (state) download(`jelly-timeline-${state.committed.horizon.date}.json`, exportDoc(state.committed), 'application/json'); },
    exportIcs: () => { if (state) void icsCalendar.exportDay(state.committed).then((text) => download(`jelly-timeline-${state.committed.horizon.date}.ics`, text, 'text/calendar')); },
    importJson: (file: File) => void (async () => {
      const r = importDoc(await file.text());
      if (!r.ok) { setReport({ tone: 'refused', lines: importErrorLines(r.error) }); return; }
      const incoming = { ...r.value, id: dayId(r.value.horizon.date) };
      const when = dayTitle(incoming.horizon.date, incoming.horizon.zone).long;
      const { date: openDate, state: openState, phase: openPhase } = live.current;
      const summary = `Imported ${when}: ${incoming.anchors.length} fixed points, ${incoming.tasks.length} tasks.`;
      if (incoming.horizon.date === openDate && openPhase.kind === 'unreadable') {
        // The user was told to import a copy to replace a day that cannot be read: do exactly that.
        const w = await day.replaceUnreadable(incoming);
        if (!w.ok) {
          setReport({ tone: 'refused', lines: [w.error.kind === 'stale'
            ? `${when} was already replaced from another tab and can be read again, so this file did not overwrite it. Nothing was changed; it is shown now. Import the file again if you still want to replace it.`
            : 'The file is fine, but it could not be written to this browser’s storage. Nothing was changed.'] });
          return;
        }
        setReport({ tone: 'done', lines: [summary, 'The unreadable copy was kept aside in this browser, not deleted.'] });
        return;
      }
      if (incoming.horizon.date === openDate && openState) {
        // Same day, open: it replaces what is open as a new revision, one Undo away.
        dispatch({ type: 'adopt', doc: incoming, text: `Imported ${when} from a file. The day you had is one Undo away` });
        setReport({ tone: 'done', lines: [summary] });
        return;
      }
      // Any other case (another date, or this date with nothing open yet, even while it is still
      // loading) writes through storage with a compare-and-swap on what is stored, then opens it.
      if (!day.store) { setReport({ tone: 'refused', lines: ['Storage is still opening. Try again in a moment. Nothing was changed.'] }); return; }
      const existing = await day.store.load(incoming.id);
      if (!existing.ok) { setReport({ tone: 'refused', lines: [`${when} already has a plan this browser cannot read. Open that day and import there to replace it. Nothing was changed.`] }); return; }
      const base = existing.value ? existing.value.revision : 0;
      const w = await day.store.commit({ ...incoming, revision: base + 1 }, { expected: base, kind: existing.value ? 'replace' : 'open' });
      if (!w.ok) { setReport({ tone: 'refused', lines: [w.error.kind === 'stale' ? `${when} was saved from another tab while this file was being read. Nothing was changed; import it again.` : 'The file is fine, but it could not be written to this browser’s storage. Nothing was changed.'] }); return; }
      const lines = [summary];
      if (existing.value) lines.push(`It replaced the plan you had for that day (change ${base}). Undo on that day brings it back.`);
      if (openState?.draft) lines.push(`The preview you had open (${openState.draft.label}) was not kept.`);
      keepReport.current = true;
      setReport({ tone: 'done', lines });
      if (live.current.date === incoming.horizon.date) day.reload();
      else day.setDate(incoming.horizon.date);
    })(),
    importIcs: (file: File) => void (async () => {
      if (!state) return;
      const r = await icsCalendar.importAnchors(await file.text(), state.committed.horizon);
      const have = new Set((state.draft?.doc ?? state.committed).anchors.map((a) => a.id));
      const fresh = r.anchors.filter((a) => !have.has(a.id));
      const lines = [
        `${fresh.length} ${fresh.length === 1 ? 'event' : 'events'} from the calendar file ${fresh.length === 0 ? 'to add' : 'added as fixed points; check the preview and keep it'}.`,
        ...(r.anchors.length - fresh.length > 0 ? [`${r.anchors.length - fresh.length} already in this day, left as they are.`] : []),
        ...(r.skipped.outsideDay > 0 ? [`${r.skipped.outsideDay} outside this day’s hours, not imported.`] : []),
        ...(r.skipped.ownBlocks > 0 ? [`${r.skipped.ownBlocks} flexible blocks from a Jelly Timeline export, not imported as fixed points.`] : []),
        ...r.issues.map((i) => `Not imported: ${i.detail}`),
      ];
      // Partly successful imports are not failures: what was added is pending in the preview, and the
      // skipped events are listed as information (QA 04 copy finding). Only 'nothing added' is refused.
      setReport({ tone: fresh.length === 0 ? 'refused' : 'done', lines });
      if (fresh.length > 0) dispatch({ type: 'propose', hold: true, label: `Imported ${fresh.length} calendar ${fresh.length === 1 ? 'event' : 'events'}`, subjectId: null, edit: edits.addAnchors(fresh) });
      setDrawerOpen(true);
    })(),
  };

  const title = dayTitle(date, doc?.horizon.zone ?? browserZone());
  const today = localDateOf(Date.now(), doc?.horizon.zone ?? browserZone());
  const fixedCount = doc?.anchors.length ?? 0;

  const controls = state && doc && (
    <div className="controls">
      <fieldset className="modes">
        <legend>Spare time</legend>
        {MODES.map(([mode, label, help]) => (
          <label key={mode} title={help}>
            <input type="radio" name="mode" checked={doc.mode === mode} onChange={() => dispatch({ type: 'propose', label: `Spare time: ${label.toLowerCase()}`, subjectId: null, edit: edits.setMode(mode) })} />
            <span>{label}</span>
          </label>
        ))}
        <p className="note">{MODES.find((m) => m[0] === doc.mode)![2]}</p>
      </fieldset>
      <label className="field field--inline">
        <span>Break between different tasks</span>
        <select value={doc.breakFloorMin} onChange={(e) => dispatch({ type: 'propose', label: `Breaks of ${e.target.value} min`, subjectId: null, edit: edits.setBreakFloor(Number(e.target.value)) })}>
          {[0, 5, 10, 15, 20, 30].map((m) => <option key={m} value={m}>{m === 0 ? 'none' : `${m} min`}</option>)}
        </select>
      </label>
      <form className="capture" onSubmit={onCapture}>
        <label htmlFor="capture">Quick capture</label>
        <div className="capture-row">
          <input id="capture" name="capture" type="text" autoComplete="off" maxLength={120} placeholder="Something to fit in" />
          <button type="submit" className="btn">Add</button>
        </div>
        <p className="note">Lands in Unscheduled. Nothing moves until you place it.</p>
      </form>
    </div>
  );

  const editing = form && state ? form : null;
  const editAnchor = editing?.kind === 'anchor' && editing.id ? (doc!.anchors.find((a) => a.id === editing.id) ?? null) : null;
  const editTask = editing?.kind === 'task' && editing.id ? (doc!.tasks.find((t) => t.id === editing.id) ?? null) : null;

  return (
    <div className="page" data-phase={phase.kind}>
      <header className="masthead">
        <p className="eyebrow">{title.long}</p>
        <h1>{title.weekday}</h1>
        <p className="lede">
          {phase.kind === 'ready' && doc
            ? fixedCount === 0 ? 'Nothing is fixed yet. Add what cannot move; the rest stretches to fit.' : `${fixedCount} fixed ${fixedCount === 1 ? 'point' : 'points'}. Everything else stretches to fit between them.`
            : 'One day at a time, drawn to scale.'}
        </p>
        <nav className="daynav" aria-label="Choose a day" title={drafting ? 'Keep or cancel the preview before changing day' : undefined}>
          <button type="button" className="btn btn--icon" onClick={() => day.shiftDate(-1)} disabled={drafting} aria-label="Previous day">←</button>
          <label className="sr-only" htmlFor="date">Date</label>
          <input id="date" type="date" value={date} disabled={drafting} onChange={(e) => day.setDate(e.target.value)} />
          <button type="button" className="btn btn--icon" onClick={() => day.shiftDate(1)} disabled={drafting} aria-label="Next day">→</button>
          {date !== today && <button type="button" className="btn" disabled={drafting} onClick={() => day.setDate(today)}>Today</button>}
        </nav>
        {state && (
          <div className="adders">
            <button type="button" className="btn btn--solid" onClick={() => setForm({ kind: 'anchor', id: null })}>Add fixed point</button>
            <button type="button" className="btn" onClick={() => setForm({ kind: 'task', id: null })}>Add flexible work</button>
          </div>
        )}
        {!narrow && controls}
        {state && fixedCount > 0 && <p className="note" id="move-hint">Drag a fixed point by its grip, or focus it and press ↑ or ↓. You see what would change before anything is saved; Enter keeps it, Esc cancels.</p>}
      </header>

      <main className="day" aria-label="Day ribbon">
        {phase.kind === 'opening' && <div className="skeleton" role="img" aria-label="Loading day"><span /><span /><span /></div>}
        {phase.kind === 'unreadable' && (
          <div className="empty" role="alert" data-testid="unreadable">
            <p className="block-title">This day could not be read</p>
            <p>{phase.error.kind === 'newer-schema' ? `It was saved by a newer version of this app (format ${phase.error.found}). Nothing has been changed.` : phase.error.kind === 'corrupt' ? `What is stored for this day is damaged (${phase.error.detail}). Nothing has been overwritten; import an exported copy to replace it.` : phase.error.kind === 'unavailable' ? `Storage did not answer (${phase.error.detail}).` : 'It was changed in another tab while loading. Reload the page.'}</p>
            <label className="btn">Import day<input type="file" className="sr-only" accept="application/json,.json" data-testid="import-json-unreadable" onChange={(e) => { const f = e.target.files?.[0]; if (f) files.importJson(f); e.target.value = ''; }} /></label>
            {report && <ul className="problems" role="status">{report.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>}
          </div>
        )}
        {phase.kind === 'no-day' && (
          <>
            {day.durability === 'memory-only' && <p className="banner banner--warn" role="alert"><strong>This browser is not saving.</strong> Storage is blocked, so a day planned here is gone when this tab closes. You can still plan, then use Export day to keep a copy.</p>}
            <StartDay date={date} onStart={day.open} />
            <div className="start-import">
              <label className="btn">Or import a day file<input type="file" className="sr-only" accept="application/json,.json" data-testid="import-json-empty" onChange={(e) => { const f = e.target.files?.[0]; if (f) files.importJson(f); e.target.value = ''; }} /></label>
              {report && <ul className={`problems${report.tone === 'done' ? ' problems--info' : ''}`} role="status" data-testid="file-report">{report.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>}
            </div>
          </>
        )}
        {phase.kind === 'ready' && state && shown && (
          <>
            {doc!.anchors.length === 0 && doc!.tasks.length === 0 && (
              <div className="empty" data-testid="empty-day">
                <p className="block-title">No fixed points yet</p>
                <p>Add the parts of the day that cannot move. Flexible work fills in around them. The whole day is {duration(doc!.horizon.lengthMin)} long.</p>
                <button type="button" className="btn btn--solid" onClick={() => setForm({ kind: 'anchor', id: null })}>Add a fixed point</button>
              </div>
            )}
            <Ribbon shown={shown} preview={preview} selection={selection} onSelect={select} dispatch={dispatch} />
          </>
        )}
      </main>

      {phase.kind === 'ready' && state && shown && (
        <Ledger
          state={state} shown={shown} preview={preview} selection={selection} onSelect={select} dispatch={dispatch}
          onEdit={(s) => setForm({ kind: s.kind, id: s.id })}
          controls={narrow ? controls : null}
          files={files}
          storage={{ durability: day.durability, note: day.storageNote, saveError: day.saveError, savedRevision: day.savedRevision }}
          sync={sync}
          open={drawerOpen} onToggle={() => setDrawerOpen((o) => !o)}
        />
      )}

      {editing?.kind === 'anchor' && state && (
        <AnchorForm
          horizon={doc!.horizon} anchor={editAnchor} onClose={() => setForm(null)}
          onSubmit={(a) => {
            const id = editAnchor?.id ?? nextId('a', doc!.anchors.map((x) => x.id));
            dispatch({ type: 'propose', label: editAnchor ? `Changed ${a.title}` : `Added ${a.title}`, subjectId: id, hold: !!editAnchor, edit: edits.putAnchor({ ...a, id }) });
            setForm(null);
            setSelection({ kind: 'anchor', id });
          }}
        />
      )}
      {editing?.kind === 'task' && state && (
        <TaskForm
          input={{ ...shown!.input, anchors: doc!.anchors, tasks: doc!.tasks }} task={editTask} onClose={() => setForm(null)}
          onSubmit={(t) => {
            const id = editTask?.id ?? nextId('t', doc!.tasks.map((x) => x.id));
            dispatch({ type: 'propose', label: editTask ? `Changed “${t.title}”` : `Added “${t.title}”`, subjectId: id, edit: edits.putTask({ ...t, id }) });
            setForm(null);
            setSelection({ kind: 'task', id });
          }}
        />
      )}
    </div>
  );
}
