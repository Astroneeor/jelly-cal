/**
 * The shell around the pure planner: opens storage, loads the day in the address bar, feeds the
 * clock in, and writes every committed revision out before anything else happens (ADR-0005).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ScheduleStore, StoreError } from '../adapters/ports';
import { openStore } from '../adapters/store-idb';
import type { ScheduleDoc } from '../domain/types';
import { dayId } from '../state/day';
import { initialState, previewOf, reduce, solveDoc } from '../state/planner';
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

export function useDay() {
  const [store, setStore] = useState<ScheduleStore | null>(null);
  const [storageNote, setStorageNote] = useState<string | null>(null);
  const [date, setDateState] = useState<string>(() => dateFromHash() ?? localDateOf(Date.now(), browserZone()));
  const [phase, setPhase] = useState<Phase>({ kind: 'opening' });
  const [state, setState] = useState<PlannerState | null>(null);
  // Keyed by day id: a late write for one day must never mark another day as saved, or as failed.
  const [saveError, setSaveError] = useState<{ id: string; text: string } | null>(null);
  const [savedAt, setSavedAt] = useState<{ id: string; revision: number } | null>(null);
  const saved = useRef<{ id: string; revision: number } | null>(null);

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

  // Load the day whenever storage opens or the date changes.
  useEffect(() => {
    if (!store) return;
    let live = true;
    setPhase({ kind: 'opening' });
    setState(null);
    void (async () => {
      const id = dayId(date);
      const loaded = await store.load(id);
      if (!live) return;
      if (!loaded.ok) { setPhase({ kind: 'unreadable', error: loaded.error }); return; }
      if (!loaded.value) { saved.current = null; setPhase({ kind: 'no-day' }); return; }
      const log = await store.revisions(id, 50);
      if (!live) return;
      // Newest first in the log; the newest is the document itself. Older ones become the undo stack.
      const history = log.ok ? log.value.filter((d) => d.revision < loaded.value!.revision).reverse() : [];
      saved.current = { id, revision: loaded.value.revision };
      setSavedAt({ id, revision: loaded.value.revision });
      setState(initialState(loaded.value, nowMinFor(loaded.value.horizon, Date.now()), history));
      setPhase({ kind: 'ready' });
    })();
    return () => { live = false; };
  }, [store, date]);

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

  // Local first: every new revision is written here, before any sync is attempted.
  const committed = state?.committed;
  useEffect(() => {
    if (!store || !committed) return;
    if (saved.current && saved.current.id === committed.id && saved.current.revision >= committed.revision) return;
    saved.current = { id: committed.id, revision: committed.revision };
    void store.commit(committed).then((r) => {
      if (r.ok) {
        setSaveError((e) => (e?.id === committed.id ? null : e));
        setSavedAt((p) => (p && p.id === committed.id && p.revision >= committed.revision ? p : { id: committed.id, revision: committed.revision }));
      } else setSaveError({ id: committed.id, text: r.error.kind === 'unavailable' ? r.error.detail : 'This change could not be written to storage.' });
    });
  }, [store, committed]);

  /** Start a day from a fresh document (template or import into an empty date). */
  const open = useCallback((doc: ScheduleDoc) => {
    saved.current = null;
    setSavedAt(null);
    setState(initialState(doc, nowMinFor(doc.horizon, Date.now())));
    setPhase({ kind: 'ready' });
  }, []);

  const shown = useMemo(() => (state ? solveDoc(state.draft?.doc ?? state.committed, state.nowMin) : null), [state]);
  const preview = useMemo(() => (state ? previewOf(state) : null), [state]);

  /**
   * Replace a day this browser cannot read, at the user's explicit request (an import from the
   * "could not be read" screen). The unreadable record is kept aside by the store, not deleted.
   */
  const replaceUnreadable = useCallback(async (doc: ScheduleDoc): Promise<boolean> => {
    if (!store) return false;
    const w = await store.replaceUnreadable(doc);
    if (!w.ok) return false;
    const written = { ...doc, revision: w.value };
    saved.current = { id: written.id, revision: written.revision };
    setSavedAt({ id: written.id, revision: written.revision });
    setState(initialState(written, nowMinFor(written.horizon, Date.now())));
    setPhase({ kind: 'ready' });
    return true;
  }, [store]);

  const currentId = state?.committed.id ?? null;
  const savedRevision = savedAt && savedAt.id === currentId ? savedAt.revision : 0;
  return {
    store, storageNote, phase, date, setDate, state, dispatch, open, replaceUnreadable, shown, preview, savedRevision,
    saveError: saveError && saveError.id === currentId ? saveError.text : null,
    durability: store?.durability ?? null,
    shiftDate: (days: number) => setDate(addDays(date, days)),
  };
}
export type DayApi = ReturnType<typeof useDay>;
