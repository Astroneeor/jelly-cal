/**
 * Opt-in sync (ADR-0006). `createSync` is the testable core; `createSupabaseTransport` is the only
 * code that imports supabase-js. Only the public anon key is ever used.
 */
import { createClient } from '@supabase/supabase-js';
import type { ScheduleDoc } from '../domain/types';
import { validateDoc } from './json-io';
import type { PushOutcome, Result, SyncPort, SyncState } from './ports';

export interface SyncTransport {
  session(): Promise<{ userId: string } | null>;
  onAuthChange(cb: () => void): () => void;
  commit(
    scheduleId: string,
    baseRevision: number,
    doc: ScheduleDoc,
  ): Promise<{ status: 'accepted'; revision: number } | { status: 'conflict'; revision: number; doc: ScheduleDoc } | { status: 'rejected'; detail: string }>;
  fetch(scheduleId: string): Promise<{ revision: number; doc: ScheduleDoc } | null>;
  signIn(email: string, password: string): Promise<{ ok: true } | { ok: false; detail: string }>;
  signUp(email: string, password: string): Promise<{ ok: true; needsConfirmation: boolean } | { ok: false; detail: string }>;
  signOut(): Promise<void>;
}

export interface AccountSync extends SyncPort {
  /** The signed-in user id, or null. Sync bases are kept per account: one account's base is never used for another's push. */
  account(): string | null;
  refresh(): Promise<void>;
  signIn(email: string, password: string): Promise<{ ok: true } | { ok: false; detail: string }>;
  signUp(email: string, password: string): Promise<{ ok: true; needsConfirmation: boolean } | { ok: false; detail: string }>;
  signOut(): Promise<void>;
  clearConflict(): void;
}

const UNREACHABLE = 'Sync server unreachable. Your plan is still saved on this device.';
const NOT_SIGNED_IN = 'Not signed in.';
const BAD_REMOTE = 'The server sent a schedule this app cannot read.';

export function createSync(transport: SyncTransport): AccountSync {
  let state: SyncState = 'signed-out';
  let signedIn = false;
  let userId: string | null = null;
  const listeners = new Set<(s: SyncState) => void>();
  const set = (s: SyncState): void => {
    if (s === state) return;
    state = s;
    for (const l of [...listeners]) {
      try {
        l(s);
      } catch {
        /* a bad listener must not break sync */
      }
    }
  };
  /** Leave `syncing` for the resting state implied by the session. */
  const settle = (): void => set(signedIn ? 'idle' : 'signed-out');

  async function refresh(): Promise<void> {
    try {
      const s = await transport.session();
      signedIn = s !== null;
      userId = s?.userId ?? null;
      if (state === 'conflict' && signedIn) return;
      settle();
    } catch {
      set('offline');
    }
  }
  transport.onAuthChange(() => void refresh());

  async function pull(id: string): ReturnType<SyncPort['pull']> {
    if (!signedIn) return { ok: false, error: { kind: 'rejected', detail: NOT_SIGNED_IN } };
    const resting = state === 'conflict' ? 'conflict' : null;
    set('syncing');
    try {
      const r = await transport.fetch(id);
      if (r === null) {
        resting ? set(resting) : settle();
        return { ok: true, value: null };
      }
      const v = validateDoc(r.doc);
      if (!v.ok) {
        set('error');
        return { ok: false, error: { kind: 'rejected', detail: BAD_REMOTE } };
      }
      resting ? set(resting) : settle();
      return { ok: true, value: { doc: v.value, serverRevision: r.revision } };
    } catch {
      set('offline');
      return { ok: false, error: { kind: 'offline', detail: UNREACHABLE } };
    }
  }

  async function push(doc: ScheduleDoc, baseRevision: number): Promise<PushOutcome> {
    if (!signedIn) return { kind: 'rejected', detail: NOT_SIGNED_IN };
    set('syncing');
    try {
      const r = await transport.commit(doc.id, baseRevision, doc);
      if (r.status === 'accepted') {
        settle();
        return { kind: 'accepted', revision: r.revision };
      }
      if (r.status === 'conflict') {
        const v = validateDoc(r.doc);
        if (!v.ok) {
          set('error');
          return { kind: 'rejected', detail: BAD_REMOTE };
        }
        set('conflict');
        return { kind: 'conflict', remote: v.value };
      }
      set('error');
      return { kind: 'rejected', detail: r.detail.slice(0, 200) };
    } catch {
      set('offline');
      return { kind: 'offline' };
    }
  }

  async function account<T extends { ok: boolean }>(fn: () => Promise<T>): Promise<T | { ok: false; detail: string }> {
    try {
      const r = await fn();
      await refresh();
      return r;
    } catch {
      set('offline');
      return { ok: false, detail: UNREACHABLE };
    }
  }

  return {
    state: () => state,
    account: () => (signedIn ? userId : null),
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    pull,
    push,
    refresh,
    signIn: (e, p) => account(() => transport.signIn(e, p)),
    signUp: (e, p) => account(() => transport.signUp(e, p)),
    async signOut() {
      try {
        await transport.signOut();
      } catch {
        /* local sign-out below still applies */
      }
      signedIn = false;
      userId = null;
      set('signed-out');
    },
    clearConflict() {
      if (state === 'conflict') settle();
    },
  };
}

/** Both values are public by design. Null unless both are present and the URL is http(s). */
export function publicSyncConfig(env: Record<string, string | undefined>): { url: string; anonKey: string } | null {
  const url = (env['VITE_SUPABASE_URL'] ?? '').trim();
  const anonKey = (env['VITE_SUPABASE_ANON_KEY'] ?? '').trim();
  if (url === '' || anonKey === '') return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  } catch {
    return null;
  }
  return { url, anonKey };
}

class NetworkError extends Error {}

function looksLikeNetwork(err: { message?: string; status?: number | undefined }): boolean {
  const m = err.message ?? '';
  return err.status === 0 || /failed to fetch|networkerror|network request failed|load failed|fetch failed/i.test(m);
}
/** Short, key-free detail for the UI. */
function redact(msg: string | undefined): string {
  const s = (msg ?? 'Request failed.').replace(/https?:\/\/\S+/g, '[url]').replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[token]').replace(/\s+/g, ' ').trim();
  return s.length > 120 ? `${s.slice(0, 117)}...` : s;
}
function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function createSupabaseTransport(url: string, anonKey: string): SyncTransport {
  const client = createClient(url, anonKey, { auth: { persistSession: true, autoRefreshToken: true } });
  const net = (e: { message?: string; status?: number | undefined } | null): void => {
    if (e && looksLikeNetwork(e)) throw new NetworkError('network');
  };

  return {
    async session() {
      const { data, error } = await client.auth.getSession();
      net(error);
      const id = data.session?.user.id;
      return id ? { userId: id } : null;
    },
    onAuthChange(cb) {
      const { data } = client.auth.onAuthStateChange(() => cb());
      return () => data.subscription.unsubscribe();
    },
    async commit(scheduleId, baseRevision, doc) {
      const { data, error } = await client.rpc('commit_schedule', { p_schedule_id: scheduleId, p_base_revision: baseRevision, p_doc: doc as never });
      if (error) {
        net(error);
        return { status: 'rejected', detail: redact(error.message) };
      }
      if (!isObj(data)) return { status: 'rejected', detail: 'Unexpected server reply.' };
      const status = data['status'];
      if (status === 'accepted' && typeof data['revision'] === 'number') return { status, revision: data['revision'] };
      if (status === 'conflict' && typeof data['revision'] === 'number') {
        const v = validateDoc(data['doc']);
        if (!v.ok) return { status: 'rejected', detail: BAD_REMOTE };
        return { status, revision: data['revision'], doc: v.value };
      }
      if (status === 'rejected') return { status, detail: redact(typeof data['detail'] === 'string' ? data['detail'] : undefined) };
      return { status: 'rejected', detail: 'Unexpected server reply.' };
    },
    async fetch(scheduleId) {
      const { data, error } = await client.from('schedules').select('revision, doc').eq('id', scheduleId).maybeSingle();
      if (error) {
        net(error);
        throw new Error(redact(error.message));
      }
      if (!data) return null;
      const v = validateDoc(data.doc);
      if (!v.ok || typeof data.revision !== 'number') throw new Error(BAD_REMOTE);
      return { revision: data.revision, doc: v.value };
    },
    async signIn(email, password) {
      const { error } = await client.auth.signInWithPassword({ email, password });
      if (error) {
        net(error);
        return { ok: false, detail: redact(error.message) };
      }
      return { ok: true };
    },
    async signUp(email, password) {
      const { data, error } = await client.auth.signUp({ email, password });
      if (error) {
        net(error);
        return { ok: false, detail: redact(error.message) };
      }
      return { ok: true, needsConfirmation: data.session === null };
    },
    async signOut() {
      await client.auth.signOut();
    },
  };
}
