/**
 * Independent review (gate 4): sync base is keyed by schedule id only, not by account.
 * The server below mirrors commit_schedule (supabase/migrations/0001_jelly_timeline.sql §3):
 * rows are keyed by (owner, id); base must equal the stored revision; base > 0 on a missing row is rejected.
 * The client steps are exactly useSync.push (src/ui/useSync.ts:214-218) and signOut (line 255).
 */
import { describe, expect, it } from 'vitest';
import { createMemoryStore } from '../../src/adapters/store-memory';
import { createSync, type SyncTransport } from '../../src/adapters/sync-supabase';
import type { ScheduleStore } from '../../src/adapters/ports';
import type { ScheduleDoc } from '../../src/domain/types';

const day = (title: string, revision = 1): ScheduleDoc => ({
  schemaVersion: 1, id: 'day-2026-11-12', revision,
  horizon: { date: '2026-11-12', zone: 'America/Toronto', startInstant: '2026-11-12T12:00:00Z', endInstant: '2026-11-13T04:00:00Z', lengthMin: 960 },
  mode: 'target', breakFloorMin: 0, anchors: [{ id: 'a1', title, startMin: 10, endMin: 70, source: 'manual' }], tasks: [], allocations: [],
});

function server() {
  const rows = new Map<string, { revision: number; doc: ScheduleDoc }>();
  let user: string | null = null;
  const transport: SyncTransport = {
    session: async () => (user ? { userId: user } : null),
    onAuthChange: () => () => undefined,
    commit: async (id, base, d) => {
      const key = `${user}:${id}`;
      const cur = rows.get(key);
      if (!cur) {
        if (base !== 0) return { status: 'rejected', detail: 'unknown schedule' };
        rows.set(key, { revision: 1, doc: { ...d, revision: 1 } });
        return { status: 'accepted', revision: 1 };
      }
      if (cur.revision !== base) return { status: 'conflict', revision: cur.revision, doc: cur.doc };
      rows.set(key, { revision: cur.revision + 1, doc: { ...d, revision: cur.revision + 1 } });
      return { status: 'accepted', revision: cur.revision + 1 };
    },
    fetch: async (id) => rows.get(`${user}:${id}`) ?? null,
    signIn: async (email) => { user = email; return { ok: true }; },
    signUp: async (email) => { user = email; return { ok: true, needsConfirmation: false }; },
    signOut: async () => { user = null; },
  };
  return { rows, transport };
}

/** useSync.push, minus React. [coder fix R6: sync bases are now read and written per signed-in account, as useSync/pushDay do.] */
async function push(store: ScheduleStore, sync: ReturnType<typeof createSync>, doc: ScheduleDoc) {
  const account = sync.account()!;
  const base = await store.getSyncBase(account, doc.id);
  const r = await sync.push(doc, base.ok && base.value !== null ? base.value : 0);
  if (r.kind === 'accepted') await store.setSyncBase(account, doc.id, r.revision);
  return r;
}

describe('review: sync base survives an account switch on the same device', () => {
  it('R6 signing in as another account must not push over that account\'s server day without a conflict', async () => {
    const { rows, transport } = server();
    // Account B already has this day on the server from its own phone.
    const sync = createSync(transport);
    await sync.signIn('b@example.test', 'pw');
    rows.set('b@example.test:day-2026-11-12', { revision: 1, doc: day('B phone plan') });
    await sync.signOut();

    // On a shared laptop, account A signs in and syncs its day once.
    const store = createMemoryStore();
    await sync.signIn('a@example.test', 'pw');
    expect((await push(store, sync, day('A laptop plan'))).kind).toBe('accepted'); // base 0 -> server rev 1
    await sync.signOut(); // useSync.signOut does not touch the store's sync bases

    // B signs in on the laptop; the laptop's day (A's content) is pushed with A's base (1).
    await sync.signIn('b@example.test', 'pw');
    const r = await push(store, sync, day('A laptop plan', 7));
    // Contract (SPEC): optimistic revision checks; never last-write-wins silently.
    expect(r.kind).toBe('conflict');
    expect(rows.get('b@example.test:day-2026-11-12')!.doc.anchors[0]!.title).toBe('B phone plan');
  });
});
