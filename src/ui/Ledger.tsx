/** The ledger: what would change, why a block sits where it does, what is waiting, and the day's file and sync status. */
import { Fragment, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { googleCalendar } from '../adapters/calendar-google';
import type { UnscheduledReason } from '../domain/types';
import { edits, SNAP_MIN } from '../state/planner';
import type { Action, PlannerState, Preview, Solved } from '../state/planner';
import { clockLabel } from '../time/zone';
import { duration, range, signedDuration } from './format';
import { moveLabel } from './Ribbon';
import type { Selection } from './Ribbon';
import { syncConfigured } from './useSync';
import type { SyncUi } from './useSync';

const WAITING: Record<UnscheduledReason, string> = {
  'needs-gap': 'needs a gap',
  'no-gap-assigned-fits': 'does not fit the gap it is pinned to',
  'no-contiguous-room': 'no unbroken stretch is long enough',
  'lower-priority-overflow': 'no room after higher-priority work',
  'blocked-by-order': 'waiting on another task',
};

export interface LedgerProps {
  readonly state: PlannerState;
  readonly shown: Solved;
  readonly preview: Preview | null;
  readonly selection: Selection;
  readonly onSelect: (s: Selection) => void;
  readonly dispatch: (a: Action) => void;
  readonly onEdit: (s: NonNullable<Selection>) => void;
  readonly controls: ReactNode | null;
  readonly files: { exportJson(): void; exportIcs(): void; importJson(f: File): void; importIcs(f: File): void; report: { tone: 'done' | 'refused'; lines: readonly string[] } | null };
  readonly storage: { durability: 'indexeddb' | 'memory-only' | null; note: string | null; saveError: string | null; savedRevision: number };
  readonly sync: SyncUi;
  readonly open: boolean;
  readonly onToggle: () => void;
}

export function StatusBar({ state, preview, dispatch }: Pick<LedgerProps, 'state' | 'preview' | 'dispatch'>) {
  const { draft, notice } = state;
  const clash = preview && preview.after.result.status === 'collision';
  const n = preview?.consequences ?? 0;
  // Name both sides of each overlap with their times: on a phone the half-width clash blocks have no
  // room for times beside the grip, so this sentence is where they are read (stage 05).
  const clashText = clash ? preview.after.result.collisions.map((c) => {
    const h = preview.after.input.horizon;
    const [x, y] = c.anchorIds.map((id) => preview.after.input.anchors.find((a) => a.id === id)!).sort((p, q) => p.startMin - q.startMin);
    return `${x!.title} ${range(h, x!.startMin, x!.endMin)} overlaps ${y!.title} ${range(h, y!.startMin, y!.endMin)} by ${duration(c.overlapMin)}.`;
  }).join(' ') : '';
  return (
    <div className="bar" role="status" aria-live="polite" data-phase={draft ? 'preview' : notice ? notice.tone : 'rest'}>
      {draft && preview && (
        <>
          {notice?.tone === 'refused' && <p className="bar-refused" role="alert">{notice.text}</p>}
          <p>
            <strong>Preview</strong> {draft.label}. {clash ? `${clashText} Fixed points cannot overlap, so this cannot be kept as it is. Nothing was moved or removed.` : `${n === 0 ? 'Nothing else would move' : `${n} ${n === 1 ? 'block' : 'blocks'} would adjust`}. Nothing is saved yet.`}
          </p>
          <span className="bar-actions">
            <button type="button" className="btn btn--solid" disabled={!!clash} onClick={() => dispatch({ type: 'keep' })}>Keep change</button>
            <button type="button" className="btn" onClick={() => dispatch({ type: 'cancel' })}>Cancel</button>
          </span>
        </>
      )}
      {!draft && notice && (
        <>
          <p>{notice.text}</p>
          <span className="bar-actions">
            {notice.canUndo && <button type="button" className="btn" onClick={() => dispatch({ type: 'undo' })}>Undo</button>}
            {!notice.canUndo && <button type="button" className="btn" onClick={() => dispatch({ type: 'dismiss' })}>OK</button>}
          </span>
        </>
      )}
    </div>
  );
}

function SyncPanel({ sync }: { sync: SyncUi }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  if (!syncConfigured || sync.state === 'disabled') {
    return <p className="note" data-testid="sync-status">Sync is off in this build. This day lives in this browser only; export a copy to move it.</p>;
  }
  const go = (create: boolean) => async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    await sync.signIn(email.trim(), password, create);
    setBusy(false);
  };
  const label: Record<string, string> = {
    'signed-out': 'Not signed in. Sync is optional; the planner works without it.',
    idle: 'Signed in. Kept changes are sent after they are saved here.',
    syncing: 'Sending…',
    offline: 'Sync is unreachable. Saved on this device; it will be sent when the connection is back.',
    conflict: 'Changed on another device. Choose below; neither version is overwritten.',
    error: 'Sync stopped on an error. Your day is still saved here.',
  };
  return (
    <div className="sync">
      <p className="note" data-testid="sync-status" data-state={sync.state}>{label[sync.state]}</p>
      {sync.message && <p className="banner banner--warn" role="alert" data-testid="sync-message">{sync.message}</p>}
      {(sync.state === 'signed-out' || (sync.state === 'offline' && !sync.conflict)) && (
        <form className="form" onSubmit={go(false)}>
          <label className="field"><span>Email</span><input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required /></label>
          <label className="field"><span>Password</span><input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" minLength={8} required /></label>
          <div className="form-actions">
            <button type="submit" className="btn" disabled={busy}>Sign in</button>
            <button type="button" className="btn" disabled={busy || !email || password.length < 8} onClick={go(true)}>Create account</button>
          </div>
        </form>
      )}
      {(sync.state === 'offline' || sync.state === 'error') && <button type="button" className="btn" onClick={() => void sync.retry()}>Try again</button>}
      {sync.state !== 'signed-out' && <button type="button" className="btn" onClick={() => void sync.signOut()}>Sign out</button>}
    </div>
  );
}

export function Ledger(p: LedgerProps) {
  const { state, shown, preview, selection, dispatch } = p;
  const { input, result } = shown;
  const h = input.horizon;
  const taskOf = (id: string) => input.tasks.find((t) => t.id === id);
  const anchorOf = (id: string) => input.anchors.find((a) => a.id === id);
  const why = (id: string) => result.explanations.find((e) => e.subjectId === id)?.detail ?? '';
  const total = (id: string) => result.allocations.filter((a) => a.taskId === id).reduce((n, a) => n + a.endMin - a.startMin, 0);
  const freeMin = result.free.filter((f) => f.kind === 'free').reduce((n, f) => n + f.endMin - f.startMin, 0);
  const selTask = selection?.kind === 'task' ? taskOf(selection.id) : undefined;
  const selAnchor = selection?.kind === 'anchor' ? anchorOf(selection.id) : undefined;
  const selAlloc = selection?.allocationId ? result.allocations.find((a) => a.id === selection.allocationId) : undefined;
  const selWaiting = selTask ? result.unscheduled.find((u) => u.taskId === selTask.id) : undefined;
  const nudge = (by: number) => {
    if (!selAnchor) return;
    const origin = (preview?.before.input.anchors ?? input.anchors).find((a) => a.id === selAnchor.id) ?? selAnchor;
    const to = Math.max(0, Math.min(h.lengthMin - (selAnchor.endMin - selAnchor.startMin), selAnchor.startMin + by));
    dispatch({ type: 'propose', hold: true, subjectId: selAnchor.id, label: moveLabel(origin, to, h), edit: edits.moveAnchor(selAnchor.id, to) });
  };
  const subjectLine = (id: string) => {
    const a = anchorOf(id);
    const before = preview?.before.input.anchors.find((x) => x.id === id);
    if (a && before) return `You moved it from ${clockLabel(h, before.startMin)} to ${clockLabel(h, a.startMin)}${a.endMin - a.startMin !== before.endMin - before.startMin ? ` and it is now ${duration(a.endMin - a.startMin)} long` : ''}.`;
    return why(id);
  };

  return (
    <aside className="ledger" data-open={p.open} aria-label="Day ledger">
      <StatusBar state={state} preview={preview} dispatch={dispatch} />
      <button type="button" className="ledger-toggle" aria-expanded={p.open} aria-controls="ledger-body" onClick={p.onToggle}>
        <span className="ledger-handle" aria-hidden="true" />
        <span>{result.unscheduled.length} unscheduled · {duration(freeMin)} free</span>
        <span className="ledger-toggle-verb">{p.open ? 'Close' : 'Open'}</span>
      </button>
      <div id="ledger-body" className="ledger-body">
        {p.storage.durability === 'memory-only' && (
          <p className="banner banner--warn" role="alert" data-testid="storage-warning"><strong>This browser is not saving.</strong> Storage is blocked{p.storage.note ? ` (${p.storage.note})` : ''}. Export a copy to keep this plan. <button type="button" className="link" onClick={p.files.exportJson}>Export now</button></p>
        )}
        {p.storage.saveError && <p className="banner banner--warn" role="alert"><strong>The last change was not saved.</strong> {p.storage.saveError} It is still on screen; export a copy to keep it.</p>}
        {p.sync.conflict && p.sync.conflict.id !== state.committed.id && (
          <section data-testid="conflict">
            <h2>Changed on another device</h2>
            <p>The day {p.sync.conflict.horizon.date} was changed on another device too. Open that day to choose which version to keep; sync waits until you do.</p>
          </section>
        )}
        {p.sync.conflict && p.sync.conflict.id === state.committed.id && (
          <section data-testid="conflict">
            <h2>Changed on another device</h2>
            <p>The copy on the server has {p.sync.conflict.anchors.length} fixed points and {p.sync.conflict.tasks.length} tasks; this device has {state.committed.anchors.length} and {state.committed.tasks.length}. Neither has been overwritten.</p>
            <div className="form-actions">
              <button type="button" className="btn" onClick={() => void p.sync.keepMine()}>Keep mine</button>
              <button type="button" className="btn" onClick={() => void p.sync.takeTheirs()}>Take theirs</button>
              <button type="button" className="btn" onClick={p.files.exportJson}>Export mine first</button>
            </div>
          </section>
        )}
        {preview && (
          <section data-testid="ledger-changes">
            <h2>What would change</h2>
            {preview.delta.changed.length + preview.delta.newlyUnscheduled.length + preview.delta.newlyScheduled.length === 0 && <p className="note">Only the edit itself. No other block moves.</p>}
            {preview.delta.changed.length > 0 && <p className="note" data-testid="before-lane-note">The narrow dashed lane at the right edge of the day shows where each changed block was before.</p>}
            <ul className="changes">
              {preview.delta.changed.map((d) => (
                <li key={d.subjectId}>
                  <p className="changes-head">
                    <span>{d.kind === 'anchor' ? anchorOf(d.subjectId)?.title : taskOf(d.subjectId)?.title}</span>
                    <span className="chip chip--delta">{d.durationDeltaMin !== 0 ? signedDuration(d.durationDeltaMin) : `${signedDuration(d.startDeltaMin)} start`}</span>
                  </p>
                  <p>{d.kind === 'anchor' ? subjectLine(d.subjectId) : why(d.subjectId)}</p>
                </li>
              ))}
              {preview.delta.newlyUnscheduled.map((id) => (
                <li key={id}><p className="changes-head"><span>{taskOf(id)?.title}</span><span className="chip chip--delta">would not fit</span></p><p>{why(id)}</p></li>
              ))}
              {preview.delta.newlyScheduled.map((id) => (
                <li key={id}><p className="changes-head"><span>{taskOf(id)?.title}</span><span className="chip chip--delta">would be placed</span></p><p>{why(id)}</p></li>
              ))}
            </ul>
          </section>
        )}
        <section data-testid="ledger-why">
          <h2>{selTask || selAnchor ? `Why “${(selTask ?? selAnchor)!.title}” sits here` : 'Why it sits here'}</h2>
          {selAnchor && (
            <>
              <p>{preview?.delta.changed.some((c) => c.subjectId === selAnchor.id) ? subjectLine(selAnchor.id) : 'Fixed. Flexible work is arranged around it and never moves it.'}</p>
              <div className="form-actions">
                <button type="button" className="btn" onClick={() => nudge(-SNAP_MIN)}>Earlier 5 min</button>
                <button type="button" className="btn" onClick={() => nudge(SNAP_MIN)}>Later 5 min</button>
                <button type="button" className="btn" onClick={() => p.onEdit(selection!)}>Edit…</button>
                <button type="button" className="btn" onClick={() => dispatch({ type: 'propose', label: `Removed ${selAnchor.title}`, subjectId: selAnchor.id, edit: edits.removeAnchor(selAnchor.id) })}>Remove</button>
              </div>
            </>
          )}
          {selTask && (
            <>
              <p>{why(selTask.id)}</p>
              <p className="bounds" data-testid="ledger-bounds">
                {/* Each clause is kept on one line (stage 05: "target 30 / min" wrapped mid-value). */}
                {[total(selTask.id) > 0 ? `${duration(total(selTask.id))} today` : 'Not placed', `can be ${duration(selTask.minMin)} to ${duration(selTask.maxMin)}`, `target ${duration(selTask.targetMin)}`]
                  .map((clause, i) => <Fragment key={i}>{i > 0 ? ' · ' : ''}<span className="nowrap">{clause}</span></Fragment>)}
              </p>
              <div className="form-actions">
                <button type="button" className="btn" onClick={() => p.onEdit(selection!)}>Edit…</button>
                {selWaiting?.reason === 'needs-gap' && <button type="button" className="btn" onClick={() => dispatch({ type: 'propose', label: `“${selTask.title}” may go anywhere`, subjectId: selTask.id, hold: true, edit: edits.putTask({ ...selTask, placement: { kind: 'auto' } }) })}>Let it go anywhere</button>}
                {selAlloc?.state === 'frozen' && <button type="button" className="btn" onClick={() => dispatch({ type: 'propose', label: `Marked “${selTask.title}” done`, subjectId: selTask.id, edit: edits.markDone(selAlloc.id) })}>Mark done</button>}
                {selAlloc && selAlloc.state !== 'planned' && <button type="button" className="btn" onClick={() => dispatch({ type: 'propose', label: `Cleared a kept block of “${selTask.title}”`, subjectId: selTask.id, hold: true, edit: edits.clearBlock(selAlloc.id) })}>Clear this block</button>}
                <button type="button" className="btn" onClick={() => dispatch({ type: 'propose', label: `Removed “${selTask.title}”`, subjectId: selTask.id, edit: edits.removeTask(selTask.id) })}>Remove</button>
              </div>
            </>
          )}
          {!selTask && !selAnchor && <p className="note">Select any block to read the rule that put it there.</p>}
        </section>
        <section data-testid="ledger-unscheduled">
          <h2>Unscheduled <span className="count">{result.unscheduled.length}</span></h2>
          {result.unscheduled.length === 0 && <p className="note">Everything has a place today.</p>}
          <ul className="waiting">
            {result.unscheduled.map((u) => {
              const t = taskOf(u.taskId)!;
              return (
                <li key={u.taskId}>
                  <button type="button" className="waiting-item" aria-pressed={selection?.id === u.taskId} onClick={() => p.onSelect({ kind: 'task', id: u.taskId })}>
                    <span className="block-title">{t.title}</span>
                    <span className="block-time">{WAITING[u.reason]} · needs {duration(t.minMin)}{t.splittable ? '' : ' unbroken'}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          {result.deficits.length > 0 && (
            <ul className="waiting" data-testid="ledger-deficits">
              {result.deficits.map((d) => (
                <li key={d.taskId}>
                  <button type="button" className="waiting-item" aria-pressed={selection?.id === d.taskId} onClick={() => p.onSelect({ kind: 'task', id: d.taskId })}>
                    <span className="block-title">{taskOf(d.taskId)?.title}</span>
                    <span className="block-time">placed, but {duration(d.shortByMin)} short of its minimum</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        {p.controls && <section>{p.controls}</section>}
        <section data-testid="ledger-history">
          <h2>History</h2>
          <div className="form-actions">
            <button type="button" className="btn" disabled={state.undo.length === 0 || !!state.draft} onClick={() => dispatch({ type: 'undo' })}>Undo</button>
            <button type="button" className="btn" disabled={state.redo.length === 0 || !!state.draft} onClick={() => dispatch({ type: 'redo' })}>Redo</button>
          </div>
          <p className="note" data-testid="save-status">
            {p.storage.durability === 'memory-only' ? 'Not saved: storage is blocked.' : p.storage.savedRevision >= state.committed.revision ? `Saved in this browser · change ${state.committed.revision}` : 'Saving…'}
          </p>
        </section>
        <section data-testid="ledger-files">
          <h2>This day as a file</h2>
          <div className="form-actions">
            <button type="button" className="btn" onClick={p.files.exportJson}>Export day</button>
            <label className="btn">Import day<input type="file" className="sr-only" accept="application/json,.json" data-testid="import-json" onChange={(e) => { const f = e.target.files?.[0]; if (f) p.files.importJson(f); e.target.value = ''; }} /></label>
            <button type="button" className="btn" onClick={p.files.exportIcs}>Export calendar (.ics)</button>
            <label className="btn">Import calendar (.ics)<input type="file" className="sr-only" accept="text/calendar,.ics" data-testid="import-ics" onChange={(e) => { const f = e.target.files?.[0]; if (f) p.files.importIcs(f); e.target.value = ''; }} /></label>
            <button type="button" className="btn" disabled aria-describedby="google-why">Google Calendar</button>
          </div>
          <p className="note" id="google-why">{googleCalendar.disabledReason}</p>
          {p.files.report && (
            <ul className={`problems${p.files.report.tone === 'done' ? ' problems--info' : ''}`} role="status" data-testid="file-report">
              {p.files.report.lines.map((l, i) => <li key={i}>{l}</li>)}
            </ul>
          )}
          <p className="note">Clearing this browser’s site data deletes days kept only here.</p>
        </section>
        <section data-testid="ledger-sync">
          <h2>Sync</h2>
          <SyncPanel sync={p.sync} />
        </section>
      </div>
    </aside>
  );
}
