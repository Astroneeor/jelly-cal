/**
 * The shell around the pure planner: opens storage, loads the day in the address bar, feeds the
 * clock in, and writes every committed revision out before anything else happens (ADR-0005).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RevisionKind, ScheduleStore, StoreError } from '../adapters/ports';
import { openStore } from '../adapters/store-idb';
import { REVISION_LOG_LIMIT } from '../adapters/store-memory';
import type { ScheduleDoc } from '../domain/types';
import { dayId } from '../state/day';
import { freshState, previewOf, reduce, restoreState, solveDoc } from '../state/planner';
import type { Action, PlannerState } from '../state/planner';
import { addDays, localDateOf, nowMinFor } from '../time/zone';

export type Phase =
  | { readonly kind: 'opening' }
  | { readonly kind: 'no-day' }
  | { readonly kind: 'ready' }
  | { readonly kind: 'unreadable'; readonly error: StoreError };

export const browserZone = (): string => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
};
const dateFromHash = (): string | null => /^#(\d{4}-\d{2}-\d{2})$/.exec(window.location.hash)?.[1] ?? null;

/** Shown when a save is refused because another tab or window saved this day first. */
export const STALE_TEXT = 'This day was changed in another tab or window, so this tab stopped saving it rather than overwrite that change. Reload the page to see the latest version.';

/**
 * A refused (stale) save that is only the clock freezing a block, with nothing the user did queued
 * after it, no preview open, and no earlier write of the user's already refused for this day, loses
 * nothing by reloading the day from storage: the other tab's copy is taken and the clock settles it
 * again. Anything else stops saving and says so (STALE_TEXT); in particular a refused edit is never
 * discarded by a later tick's reload.
 */
export function reloadsOnStale(entry: { kind: RevisionKind; revision: number }, queuedRevision: number | null, drafting: boolean, userWriteRefused = false): boolean {
  return entry.kind === 'tick' && queuedRevision === entry.revision && !drafting && !userWriteRefused;
}

export function useDay() {
  const [store, setStore] = useState<ScheduleStore | null>(null);
  const [storageNote, setStorageNote] = useState<string | null>(null);
  const [date, setDateState] = useState<string>(() => dateFromHash() ?? localDateOf(Date.now(), browserZone()));
  const [phase, setPhase] = useState<Phase>({ kind: 'opening' });
  const [state, setState] = useState<PlannerState | null>(null);
  const [reloads, setReloads] = useState(0);
  // Keyed by day id: a late write for one day must never mark another day as saved, or as failed.
  const [saveError, setSaveError] = useState<{ id: string; text: string } | null>(null);
  const [savedAt, setSavedAt] = useState<{ id: string; revision: number } | null>(null);
  /**
   * What storage holds per day, as far as this tab knows: the base of the next compare-and-swap
   * write of that day. It only moves on a confirmed load or write, never optimistically.
   */
  const stored = useRef(new Map<string, number>());
  /** Highest revision of the open day already handed to the write queue. */
  const queued = useRef<{ id: string; revision: number } | null>(null);
  // Day ids whose user write was refused as stale since the day was last shown: no automatic reload for them.
  const refusedUser = useRef<Set<string>>(new Set());
  const writes = useRef<Promise<void>>(Promise.resolve());
  /** Bumped whenever the open document is replaced; a load that started earlier must not land on top. */
  const generation = useRef(0);

  useEffect(() => {
    let live = true;
    void openStore().then((r) => {
      if (!live) return;
      setStore(r.store);
      setStorageNote(r.fallbackReason);
    });
    return () => { live = false; };
  }, []);

  const setDate = useCallback((next: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(next)) return;
    window.history.replaceState(null, '', `#${next}`);
    setDateState(next);
  }, []);
  // Changing day by editing the address while a preview is open would drop the preview: refuse it.
  const live = useRef<{ date: string; drafting: boolean }>({ date, drafting: false });
  live.current = { date, drafting: !!state?.draft };
  useEffect(() => {
    const onHash = () => {
      const d = dateFromHash();
      if (!d) return;
      if (live.current.drafting && d !== live.current.date) { window.history.replaceState(null, '', `#${live.current.date}`); return; }
      setDateState(d);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  /** Make `doc` the open document, known to be stored at `storedRevision` (null: not stored yet). */
  const show = useCallback((next: PlannerState, storedRevision: number | null) => {
    const id = next.committed.id;
    refusedUser.current.delete(id);
    if (storedRevision === null) stored.current.delete(id);
    else stored.current.set(id, storedRevision);
    queued.current = storedRevision === null ? null : { id, revision: storedRevision };
    setSavedAt(storedRevision === null ? null : { id, revision: storedRevision });
    setSaveError((e) => (e?.id === id ? null : e));
    setState(next);
    setPhase({ kind: 'ready' });
  }, []);

  // Load the day whenever storage opens, the date changes, or a reload is asked for.
  useEffect(() => {
    if (!store) return;
    const gen = ++generation.current;
    const current = () => gen === generation.current;
    setPhase({ kind: 'opening' });
    setState(null);
    void (async () => {
      const id = dayId(date);
      const loaded = await store.load(id);
      if (!current()) return;
      if (!loaded.ok) { setPhase({ kind: 'unreadable', error: loaded.error }); return; }
      if (!loaded.value) { stored.current.delete(id); queued.current = null; setPhase({ kind: 'no-day' }); return; }
      const log = await store.history(id, REVISION_LOG_LIMIT);
      if (!current()) return;
      // Newest first in the log; the newest is the document itself. Older ones, with the kind each was
      // saved as, rebuild the same undo and redo history this day had before the reload.
      const head = loaded.value;
      const entries = log.ok ? log.value : [];
      const older = entries.filter((e) => e.doc.revision < head.revision).reverse();
      const headKind = entries.find((e) => e.doc.revision === head.revision)?.kind ?? null;
      show(restoreState(head, nowMinFor(head.horizon, Date.now()), older, headKind), head.revision);
    })();
    return () => { if (current()) generation.current++; };
  }, [store, date, reloads, show]);

  const reload = useCallback(() => setReloads((n) => n + 1), []);
  const dispatch = useCallback((action: Action) => setState((s) => (s ? reduce(s, action) : s)), []);

  // The now boundary moves on its own. Checked often, but the state only changes when the minute does.
  const horizon = state?.committed.horizon;
  useEffect(() => {
    if (!horizon) return;
    const tick = () => dispatch({ type: 'tick', nowMin: nowMinFor(horizon, Date.now()) });
    const t = window.setInterval(tick, 15_000);
    document.addEventListener('visibilitychange', tick);
    return () => { window.clearInterval(t); document.removeEventListener('visibilitychange', tick); };
  }, [horizon, dispatch]);

  // Local first: every new revision is written here, in order, before any sync is attempted. Each
  // write is a compare-and-swap on the revision this tab last saw stored, so a second tab with the
  // same day open is refused (and told) instead of overwriting what the first one saved.
  const journal = state?.journal;
  useEffect(() => {
    if (!store || !journal) return;
    for (const entry of journal) {
      const doc = entry.doc;
      const q = queued.current;
      if (q && q.id === doc.id && q.revision >= doc.revision) continue;
      queued.current = { id: doc.id, revision: doc.revision };
      writes.current = writes.current.then(async () => {
        const r = await store.commit(doc, { expected: stored.current.get(doc.id) ?? 0, kind: entry.kind });
        if (r.ok) {
          stored.current.set(doc.id, doc.revision);
          setSaveError((e) => (e?.id === doc.id ? null : e));
          setSavedAt((p) => (p && p.id === doc.id && p.revision >= doc.revision ? p : { id: doc.id, revision: doc.revision }));
        } else if (r.error.kind === 'stale' && dayId(live.current.date) === doc.id && queued.current?.id === doc.id
          && reloadsOnStale({ kind: entry.kind, revision: doc.revision }, queued.current.revision, live.current.drafting, refusedUser.current.has(doc.id))) {
          // Another tab saved this day first and this tab only had a clock tick to write: take theirs.
          setReloads((n) => n + 1);
        } else {
          if (r.error.kind === 'stale' && entry.kind !== 'tick') refusedUser.current.add(doc.id);
          setSaveError({ id: doc.id, text: r.error.kind === 'stale' ? STALE_TEXT : r.error.kind === 'unavailable' ? r.error.detail : 'This change could not be written to storage.' });
        }
      });
    }
  }, [store, journal]);

  /** Start a day from a fresh document (a template, on a date with nothing stored). */
  const open = useCallback((doc: ScheduleDoc) => {
    generation.current++;
    show(freshState(doc, nowMinFor(doc.horizon, Date.now())), null);
  }, [show]);

  const shown = useMemo(() => (state ? solveDoc(state.draft?.doc ?? state.committed, state.nowMin) : null), [state]);
  const preview = useMemo(() => (state ? previewOf(state) : null), [state]);

  /**
   * Replace a day this browser cannot read, at the user's explicit request (an import from the
   * "could not be read" screen). The unreadable record is kept aside by the store, not deleted.
   * The day is shown only if it is still the one open when the write finishes.
   */
  const replaceUnreadable = useCallback(async (doc: ScheduleDoc): Promise<{ ok: true } | { ok: false; error: StoreError }> => {
    if (!store) return { ok: false, error: { kind: 'unavailable', detail: 'Storage is still opening.' } };
    const w = await store.replaceUnreadable(doc);
    if (!w.ok) {
      // Refused because another tab has already replaced it: show what is stored now.
      if (w.error.kind === 'stale' && dayId(live.current.date) === doc.id) setReloads((n) => n + 1);
      return { ok: false, error: w.error };
    }
    if (dayId(live.current.date) !== doc.id) return { ok: true };
    generation.current++;
    const written = { ...doc, revision: w.value };
    show(restoreState(written, nowMinFor(written.horizon, Date.now()), []), written.revision);
    return { ok: true };
  }, [store, show]);

  const currentId = state?.committed.id ?? null;
  const savedRevision = savedAt && savedAt.id === currentId ? savedAt.revision : 0;
  return {
    store, storageNote, phase, date, setDate, state, dispatch, open, reload, replaceUnreadable, shown, preview, savedRevision,
    saveError: saveError && saveError.id === currentId ? saveError.text : null,
    durability: store?.durability ?? null,
    shiftDate: (days: number) => setDate(addDays(date, days)),
  };
}
export type DayApi = ReturnType<typeof useDay>;
