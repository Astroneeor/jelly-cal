/** Per-user fan-out of live-update messages to open SSE streams (one process; no cross-instance bus needed yet). */

export type LiveMessage =
  | { readonly type: 'events-changed'; readonly calendarId: string }
  | { readonly type: 'tasks-changed' }
  | { readonly type: 'google-status' };

type Listener = (m: LiveMessage) => void;

export class Hub {
  private readonly subs = new Map<string, Set<Listener>>();
  /** Per-user cap so one account cannot hold unbounded streams open. */
  constructor(readonly maxPerUser = 8) {}

  subscribe(userId: string, fn: Listener): (() => void) | null {
    let set = this.subs.get(userId);
    if (!set) { set = new Set(); this.subs.set(userId, set); }
    if (set.size >= this.maxPerUser) return null;
    set.add(fn);
    return () => {
      set.delete(fn);
      if (set.size === 0) this.subs.delete(userId);
    };
  }

  publish(userId: string, m: LiveMessage): void {
    for (const fn of this.subs.get(userId) ?? []) {
      try { fn(m); } catch { /* a broken stream must not stop the others */ }
    }
  }

  count(userId?: string): number {
    if (userId) return this.subs.get(userId)?.size ?? 0;
    let n = 0;
    for (const s of this.subs.values()) n += s.size;
    return n;
  }
}
