import { describe, expect, it } from 'vitest';
import { createNullSync } from '../../src/adapters/sync-null';
import { createSync, publicSyncConfig, type SyncTransport } from '../../src/adapters/sync-supabase';
import type { SyncState } from '../../src/adapters/ports';
import { createMemoryStore } from '../../src/adapters/store-memory';
import { pushDay } from '../../src/state/syncPush';
import type { ScheduleDoc } from '../../src/domain/types';

function doc(revision = 1, title = 'Lecture'): ScheduleDoc {
  return {
    schemaVersion: 1,
    id: 'day-1',
    revision,
    horizon: { date: '2026-11-12', zone: 'America/Toronto', startInstant: '2026-11-12T12:00:00Z', endInstant: '2026-11-13T04:00:00Z', lengthMin: 960 },
    mode: 'target',
    breakFloorMin: 0,
    anchors: [{ id: 'a1', title, startMin: 10, endMin: 70, source: 'manual' }],
    tasks: [],
    allocations: [],
  };
}

/** In-memory server holding one revision + doc, mirroring commit_schedule's contract. */
class FakeServer {
  revision = 0;
  doc: ScheduleDoc | null = null;
  commits = 0;
  signedIn = false;
  down = false;
  /** When set, fetch/commit return this instead of the stored doc (bad remote data). */
  poison: unknown = undefined;
  authListeners = new Set<() => void>();

  transport(): SyncTransport {
    const guard = (): void => {
      if (this.down) throw new TypeError('Failed to fetch https://x.supabase.co/rest/v1?apikey=SECRET');
    };
    return {
      session: async () => {
        guard();
        return this.signedIn ? { userId: 'u1' } : null;
      },
      onAuthChange: (cb) => {
        this.authListeners.add(cb);
        return () => void this.authListeners.delete(cb);
      },
      commit: async (id, base, d) => {
        guard();
        this.commits++;
        if (this.doc !== null && base !== this.revision) {
          return { status: 'conflict', revision: this.revision, doc: (this.poison ?? this.doc) as ScheduleDoc };
        }
        if (this.doc === null && base !== 0) return { status: 'rejected', detail: 'unknown schedule' };
        this.revision += 1;
        this.doc = { ...d, id, revision: this.revision };
        return { status: 'accepted', revision: this.revision };
      },
      fetch: async () => {
        guard();
        if (this.doc === null) return null;
        return { revision: this.revision, doc: (this.poison ?? this.doc) as ScheduleDoc };
      },
      signIn: async (email, password) => {
        guard();
        if (password !== 'correct horse') return { ok: false, detail: 'Invalid login credentials' };
        this.signedIn = true;
        return { ok: true };
      },
      signUp: async () => {
        guard();
        return { ok: true, needsConfirmation: true };
      },
      signOut: async () => {
        this.signedIn = false;
      },
    };
  }
}

async function signedInSync(server: FakeServer) {
  server.signedIn = true;
  const sync = createSync(server.transport());
  await sync.refresh();
  return sync;
}

describe('state machine and push', () => {
  it('starts signed-out and settles to idle once a session exists', async () => {
    const server = new FakeServer();
    const sync = createSync(server.transport());
    expect(sync.state()).toBe('signed-out');
    await sync.refresh();
    expect(sync.state()).toBe('signed-out');
    server.signedIn = true;
    await sync.refresh();
    expect(sync.state()).toBe('idle');
  });

  it('accepted push returns the new server revision and goes back to idle', async () => {
    const server = new FakeServer();
    const sync = await signedInSync(server);
    expect(await sync.push(doc(1), 0)).toEqual({ kind: 'accepted', revision: 1 });
    expect(await sync.push(doc(2), 1)).toEqual({ kind: 'accepted', revision: 2 });
    expect(sync.state()).toBe('idle');
    expect(server.revision).toBe(2);
  });

  it('a stale base conflicts, the server is untouched, and the state stays conflict until cleared', async () => {
    const server = new FakeServer();
    const sync = await signedInSync(server);
    await sync.push(doc(1, 'server'), 0);
    await sync.push(doc(2, 'server v2'), 1);
    const before = structuredClone(server.doc);
    const r = await sync.push(doc(2, 'mine'), 1);
    expect(r.kind).toBe('conflict');
    if (r.kind === 'conflict') expect(r.remote.anchors[0]?.title).toBe('server v2');
    expect(server.doc).toEqual(before);
    expect(server.revision).toBe(2);
    expect(sync.state()).toBe('conflict');
    await sync.refresh();
    expect(sync.state()).toBe('conflict');
    const commitsBefore = server.commits;
    sync.clearConflict();
    expect(sync.state()).toBe('idle');
    expect(server.commits).toBe(commitsBefore); // never retried automatically
  });

  it('never retries a conflict: exactly one commit call per push', async () => {
    const server = new FakeServer();
    const sync = await signedInSync(server);
    await sync.push(doc(1), 0);
    const n = server.commits;
    await sync.push(doc(1, 'x'), 0);
    expect(server.commits).toBe(n + 1);
  });

  it('second device: A and B from base 1, A pushes, B conflicts and receives A doc', async () => {
    const server = new FakeServer();
    const a = await signedInSync(server);
    const b = await signedInSync(server);
    expect(await a.push(doc(1, 'base'), 0)).toEqual({ kind: 'accepted', revision: 1 });
    expect(await a.push(doc(2, 'from A'), 1)).toEqual({ kind: 'accepted', revision: 2 });
    const r = await b.push(doc(2, 'from B'), 1);
    expect(r.kind).toBe('conflict');
    if (r.kind === 'conflict') {
      expect(r.remote.anchors[0]?.title).toBe('from A');
      expect(r.remote.revision).toBe(2);
    }
    expect(server.doc?.anchors[0]?.title).toBe('from A');
    expect(b.state()).toBe('conflict');
    expect(a.state()).toBe('idle');
  });

  it('a rejected push becomes state error with a short detail', async () => {
    const server = new FakeServer();
    const sync = await signedInSync(server);
    const r = await sync.push(doc(1), 5); // unknown schedule
    expect(r).toEqual({ kind: 'rejected', detail: 'unknown schedule' });
    expect(sync.state()).toBe('error');
  });

  it('signed-out push never reaches the transport', async () => {
    const server = new FakeServer();
    const sync = createSync(server.transport());
    expect(await sync.push(doc(1), 0)).toEqual({ kind: 'rejected', detail: 'Not signed in.' });
    expect(await sync.pull('day-1')).toMatchObject({ ok: false, error: { kind: 'rejected', detail: 'Not signed in.' } });
    expect(server.commits).toBe(0);
    expect(sync.state()).toBe('signed-out');
  });
});

describe('offline handling', () => {
  it('push goes offline when the transport throws, and recovers to idle', async () => {
    const server = new FakeServer();
    const sync = await signedInSync(server);
    server.down = true;
    expect(await sync.push(doc(1), 0)).toEqual({ kind: 'offline' });
    expect(sync.state()).toBe('offline');
    server.down = false;
    expect(await sync.push(doc(1), 0)).toEqual({ kind: 'accepted', revision: 1 });
    expect(sync.state()).toBe('idle');
  });

  it('pull goes offline with a safe detail and recovers', async () => {
    const server = new FakeServer();
    const sync = await signedInSync(server);
    await sync.push(doc(1), 0);
    server.down = true;
    const r = await sync.pull('day-1');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.kind).toBe('offline');
      expect(r.error.detail).not.toMatch(/SECRET|https?:|apikey/i);
    }
    expect(sync.state()).toBe('offline');
    server.down = false;
    const ok = await sync.pull('day-1');
    expect(ok).toMatchObject({ ok: true, value: { serverRevision: 1 } });
    expect(sync.state()).toBe('idle');
  });

  it('refresh while the network is down reports offline', async () => {
    const server = new FakeServer();
    const sync = await signedInSync(server);
    server.down = true;
    await sync.refresh();
    expect(sync.state()).toBe('offline');
    server.down = false;
    await sync.refresh();
    expect(sync.state()).toBe('idle');
  });

  it('pull of a schedule the server does not have is null', async () => {
    const sync = await signedInSync(new FakeServer());
    expect(await sync.pull('day-1')).toEqual({ ok: true, value: null });
    expect(sync.state()).toBe('idle');
  });

  it('never throws for a network failure', async () => {
    const server = new FakeServer();
    const sync = await signedInSync(server);
    server.down = true;
    await expect(sync.push(doc(1), 0)).resolves.toBeDefined();
    await expect(sync.pull('x')).resolves.toBeDefined();
    await expect(sync.refresh()).resolves.toBeUndefined();
    await expect(sync.signIn('a@b.c', 'pw')).resolves.toBeDefined();
    await expect(sync.signOut()).resolves.toBeUndefined();
  });
});

describe('remote data is validated', () => {
  it('an invalid remote doc on pull is rejected and not returned', async () => {
    const server = new FakeServer();
    const sync = await signedInSync(server);
    await sync.push(doc(1), 0);
    server.poison = { ...doc(1), mode: 'chaos' };
    const r = await sync.pull('day-1');
    expect(r).toMatchObject({ ok: false, error: { kind: 'rejected' } });
    expect(sync.state()).toBe('error');
  });
  it('an invalid remote doc in a conflict is rejected, not used', async () => {
    const server = new FakeServer();
    const sync = await signedInSync(server);
    await sync.push(doc(1), 0);
    server.poison = { not: 'a schedule' };
    const r = await sync.push(doc(1), 0);
    expect(r.kind).toBe('rejected');
    expect(sync.state()).toBe('error');
  });
  it('a valid remote doc is returned as a fresh validated object', async () => {
    const server = new FakeServer();
    const sync = await signedInSync(server);
    await sync.push(doc(1, 'hello'), 0);
    const r = await sync.pull('day-1');
    expect(r.ok && r.value?.doc.anchors[0]?.title).toBe('hello');
    expect(r.ok && r.value?.doc).not.toBe(server.doc);
  });
});

describe('subscribe', () => {
  it('notifies on every state change, not on repeats, and unsubscribes', async () => {
    const server = new FakeServer();
    const sync = createSync(server.transport());
    const seen: SyncState[] = [];
    const off = sync.subscribe((s) => seen.push(s));
    server.signedIn = true;
    await sync.refresh();
    await sync.push(doc(1), 0);
    expect(seen).toEqual(['idle', 'syncing', 'idle']);
    server.down = true;
    await sync.push(doc(2), 1);
    await sync.push(doc(2), 1);
    expect(seen.slice(3)).toEqual(['syncing', 'offline', 'syncing', 'offline']);
    off();
    const count = seen.length;
    server.down = false;
    await sync.push(doc(2), 1);
    expect(seen).toHaveLength(count);
  });
  it('a throwing listener does not break sync', async () => {
    const server = new FakeServer();
    const sync = await signedInSync(server);
    sync.subscribe(() => {
      throw new Error('boom');
    });
    expect(await sync.push(doc(1), 0)).toEqual({ kind: 'accepted', revision: 1 });
  });
  it('auth changes from the transport re-read the session', async () => {
    const server = new FakeServer();
    const sync = createSync(server.transport());
    server.signedIn = true;
    for (const cb of server.authListeners) cb();
    await new Promise((r) => setTimeout(r, 0));
    expect(sync.state()).toBe('idle');
  });
});

describe('account actions', () => {
  it('signIn success settles to idle; failure keeps signed-out with the server detail', async () => {
    const server = new FakeServer();
    const sync = createSync(server.transport());
    expect(await sync.signIn('a@b.c', 'wrong')).toEqual({ ok: false, detail: 'Invalid login credentials' });
    expect(sync.state()).toBe('signed-out');
    expect(await sync.signIn('a@b.c', 'correct horse')).toEqual({ ok: true });
    expect(sync.state()).toBe('idle');
  });
  it('signIn / signUp that throw return the unreachable message and set offline', async () => {
    const server = new FakeServer();
    const sync = createSync(server.transport());
    server.down = true;
    const msg = 'Sync server unreachable. Your plan is still saved on this device.';
    expect(await sync.signIn('a@b.c', 'correct horse')).toEqual({ ok: false, detail: msg });
    expect(sync.state()).toBe('offline');
    expect(await sync.signUp('a@b.c', 'correct horse')).toEqual({ ok: false, detail: msg });
  });
  it('signUp passes needsConfirmation through', async () => {
    const sync = createSync(new FakeServer().transport());
    expect(await sync.signUp('a@b.c', 'correct horse')).toEqual({ ok: true, needsConfirmation: true });
  });
  it('signOut returns to signed-out even if the network is down', async () => {
    const server = new FakeServer();
    const sync = await signedInSync(server);
    server.down = true;
    const t = server.transport();
    t.signOut = async () => {
      throw new TypeError('Failed to fetch');
    };
    const s2 = createSync(t);
    server.down = false;
    await s2.refresh();
    expect(s2.state()).toBe('idle');
    await s2.signOut();
    expect(s2.state()).toBe('signed-out');
    expect(await s2.push(doc(1), 0)).toEqual({ kind: 'rejected', detail: 'Not signed in.' });
    expect(sync.state()).toBe('idle');
  });
});

describe('publicSyncConfig', () => {
  it('needs both values and an http(s) url', () => {
    expect(publicSyncConfig({})).toBeNull();
    expect(publicSyncConfig({ VITE_SUPABASE_URL: '', VITE_SUPABASE_ANON_KEY: '' })).toBeNull();
    expect(publicSyncConfig({ VITE_SUPABASE_URL: 'https://x.supabase.co' })).toBeNull();
    expect(publicSyncConfig({ VITE_SUPABASE_ANON_KEY: 'k' })).toBeNull();
    expect(publicSyncConfig({ VITE_SUPABASE_URL: 'https://x.supabase.co', VITE_SUPABASE_ANON_KEY: '   ' })).toBeNull();
    expect(publicSyncConfig({ VITE_SUPABASE_URL: 'not a url', VITE_SUPABASE_ANON_KEY: 'k' })).toBeNull();
    expect(publicSyncConfig({ VITE_SUPABASE_URL: 'ftp://x.example', VITE_SUPABASE_ANON_KEY: 'k' })).toBeNull();
    expect(publicSyncConfig({ VITE_SUPABASE_URL: 'javascript:alert(1)', VITE_SUPABASE_ANON_KEY: 'k' })).toBeNull();
    expect(publicSyncConfig({ VITE_SUPABASE_URL: undefined, VITE_SUPABASE_ANON_KEY: 'k' })).toBeNull();
  });
  it('returns the pair when valid and ignores other variables', () => {
    expect(publicSyncConfig({ VITE_SUPABASE_URL: 'https://x.supabase.co', VITE_SUPABASE_ANON_KEY: 'anon', SERVICE_KEY: 's' })).toEqual({ url: 'https://x.supabase.co', anonKey: 'anon' });
    expect(publicSyncConfig({ VITE_SUPABASE_URL: 'http://127.0.0.1:54321', VITE_SUPABASE_ANON_KEY: 'anon' })).toEqual({ url: 'http://127.0.0.1:54321', anonKey: 'anon' });
  });
});

describe('null sync', () => {
  it('is disabled and inert', async () => {
    const s = createNullSync();
    expect(s.state()).toBe('disabled');
    expect(await s.pull('day-1')).toEqual({ ok: true, value: null });
    expect(await s.push(doc(), 0)).toEqual({ kind: 'rejected', detail: 'Sync is not configured in this build.' });
    const calls: SyncState[] = [];
    const off = s.subscribe((x) => calls.push(x));
    expect(typeof off).toBe('function');
    off();
    expect(calls).toEqual([]);
    expect(s.state()).toBe('disabled');
  });
});

describe('pushDay: sync bases per account (R6)', () => {
  it('exposes the signed-in account, and none after sign-out', async () => {
    const server = new FakeServer();
    const sync = createSync(server.transport());
    expect(sync.account()).toBeNull();
    await sync.signIn('me@example.test', 'correct horse');
    expect(sync.account()).toBe('u1');
    await sync.signOut();
    expect(sync.account()).toBeNull();
  });

  it('records the accepted revision as this account\'s base and pushes on top of it', async () => {
    const server = new FakeServer();
    const sync = await signedInSync(server);
    const store = createMemoryStore();
    expect(await pushDay(store, sync, doc(1))).toEqual({ kind: 'accepted', revision: 1 });
    expect(await store.getSyncBase('u1', 'day-1')).toEqual({ ok: true, value: 1 });
    expect(await pushDay(store, sync, doc(2, 'v2'))).toEqual({ kind: 'accepted', revision: 2 });
    expect(await store.getSyncBase('u1', 'day-1')).toEqual({ ok: true, value: 2 });
  });

  it('another account\'s base is never used: with no base of its own the push is a create, and conflicts if the server has a copy', async () => {
    const server = new FakeServer();
    const sync = await signedInSync(server);
    const store = createMemoryStore();
    await server.transport().commit('day-1', 0, doc(1, 'server copy'));
    await store.setSyncBase('someone-else', 'day-1', 1);
    const r = await pushDay(store, sync, doc(5, 'laptop'));
    expect(r.kind).toBe('conflict');
    expect(server.doc?.anchors[0]?.title).toBe('server copy');
  });

  it('a base the server does not know ("unknown schedule") does not wedge sync: it is retried once as a create', async () => {
    const server = new FakeServer();
    const sync = await signedInSync(server);
    const store = createMemoryStore();
    await store.setSyncBase('u1', 'day-1', 4); // e.g. the server copy was deleted
    const before = server.commits;
    expect(await pushDay(store, sync, doc(3))).toEqual({ kind: 'accepted', revision: 1 });
    expect(server.commits).toBe(before + 2);
    expect(sync.state()).toBe('idle');
    expect(await store.getSyncBase('u1', 'day-1')).toEqual({ ok: true, value: 1 });
  });

  it('signed out: nothing is pushed', async () => {
    const server = new FakeServer();
    const sync = createSync(server.transport());
    const store = createMemoryStore();
    expect(await pushDay(store, sync, doc(1))).toEqual({ kind: 'rejected', detail: 'Not signed in.' });
    expect(server.commits).toBe(0);
  });
});
