/**
 * Opt-in sync, wired after local persistence (ADR-0006). With no public keys in the build this
 * hook does nothing and never loads the Supabase client. A conflict is never resolved here:
 * it is handed to the user.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SyncState } from '../adapters/ports';
import type { AccountSync } from '../adapters/sync-supabase';
import type { ScheduleDoc } from '../domain/types';
import { pushDay } from '../state/syncPush';
import type { DayApi } from './useDay';

// Only these two public values are read, by name, so the bundler inlines them and nothing else from
// the build environment can end up in the bundle.
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const URL_ = str(import.meta.env.VITE_SUPABASE_URL);
const KEY = str(import.meta.env.VITE_SUPABASE_ANON_KEY);
const env: Record<string, string> = { VITE_SUPABASE_URL: URL_, VITE_SUPABASE_ANON_KEY: KEY };
export const syncConfigured = URL_ !== '' && KEY !== '';

export interface SyncUi {
  readonly state: SyncState;
  readonly conflict: ScheduleDoc | null;
  readonly message: string | null;
  signIn(email: string, password: string, create: boolean): Promise<void>;
  signOut(): Promise<void>;
  keepMine(): Promise<void>;
  takeTheirs(): Promise<void>;
  retry(): Promise<void>;
}

/** A conflict belongs to one day; it is only ever resolved with that day open. */
const wrongDay = (remote: ScheduleDoc) => `That conflict is for ${remote.horizon.date}. Open that day to choose; nothing was changed here.`;

export function useSync(day: DayApi): SyncUi {
  const [sync, setSync] = useState<AccountSync | null>(null);
  const [state, setState] = useState<SyncState>(syncConfigured ? 'signed-out' : 'disabled');
  const [conflict, setConflict] = useState<ScheduleDoc | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const pushed = useRef<string | null>(null);
  const busy = useRef(false);
  const { store, state: planner, savedRevision, dispatch } = day;
  const committed = planner?.committed ?? null;

  useEffect(() => {
    if (!syncConfigured) return;
    let live = true;
    let off = () => {};
    void import('../adapters/sync-supabase').then((m) => {
      const cfg = m.publicSyncConfig(env);
      if (!live || !cfg) { if (live) setState('disabled'); return; }
      const s = m.createSync(m.createSupabaseTransport(cfg.url, cfg.anonKey));
      off = s.subscribe(setState);
      setSync(s);
      void s.refresh();
    });
    return () => { live = false; off(); };
  }, []);

  const push = useCallback(async () => {
    if (!sync || !store || !committed || busy.current) return;
    if (committed.revision > savedRevision) return; // local write first
    const account = sync.account();
    if (account === null) return;
    const key = JSON.stringify([account, committed.id, committed.revision]);
    if (pushed.current === key) return;
    busy.current = true;
    try {
      const r = await pushDay(store, sync, committed);
      if (r.kind === 'accepted') {
        pushed.current = key;
        setMessage(null);
      } else if (r.kind === 'conflict') {
        setConflict(r.remote);
        setMessage(null);
      } else if (r.kind === 'stale-local') {
        pushed.current = key; // this tab's copy is out of date; the tab that saved the newer one syncs it
        setMessage('This tab is not showing the latest version of this day, so it did not sync it. Reload the page to see the latest version.');
      } else if (r.kind === 'offline') {
        setMessage('Sync is unreachable. Your edits are saved on this device and are not waiting on it.');
      } else {
        pushed.current = key; // do not hammer a server that said no; the next edit tries again
        setMessage(`The server did not accept this day: ${r.detail}`);
      }
    } finally {
      busy.current = false;
    }
  }, [sync, store, committed, savedRevision]);

  // Push after every locally saved revision while signed in and not in conflict.
  useEffect(() => {
    if (state === 'idle' && !conflict) void push();
  }, [state, conflict, push]);

  useEffect(() => {
    if (!sync) return;
    const back = () => void sync.refresh();
    window.addEventListener('online', back);
    return () => window.removeEventListener('online', back);
  }, [sync]);

  return {
    state, conflict, message,
    async signIn(email, password, create) {
      if (!sync) return;
      setMessage(null);
      const r = create ? await sync.signUp(email, password) : await sync.signIn(email, password);
      if (!r.ok) setMessage(r.detail);
      else if ('needsConfirmation' in r && r.needsConfirmation) setMessage('Account created. Confirm it from the email you were sent, then sign in.');
    },
    async signOut() { await sync?.signOut(); setConflict(null); setMessage(null); pushed.current = null; },
    async keepMine() {
      const account = sync?.account() ?? null;
      if (!sync || !store || !conflict || !committed || account === null) return;
      if (conflict.id !== committed.id) { setMessage(wrongDay(conflict)); return; }
      // The server copy becomes the base: this device's day is pushed on top of it as the next revision.
      await store.setSyncBase(account, committed.id, conflict.revision);
      setConflict(null);
      sync.clearConflict();
    },
    async takeTheirs() {
      const account = sync?.account() ?? null;
      if (!sync || !store || !conflict || !committed || account === null) return;
      if (conflict.id !== committed.id) { setMessage(wrongDay(conflict)); return; }
      await store.setSyncBase(account, committed.id, conflict.revision);
      dispatch({ type: 'adopt', doc: conflict, text: 'Took the version from the other device. Yours is one Undo away' });
      setConflict(null);
      sync.clearConflict();
    },
    async retry() { pushed.current = null; await sync?.refresh(); },
  };
}
