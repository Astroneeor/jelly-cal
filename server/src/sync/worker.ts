/**
 * Schedules sync work: per-user serialisation (one chain per user), debounced kicks from webhooks and API calls,
 * a 5-minute poll backstop over every connected user (which also rolls the window daily and renews channels).
 */
import type { Logger } from '../log';
import type { Store } from '../db/types';
import { ApiError } from '../http/errors';
import { CALENDAR_EVENTS_SCOPE, CALENDAR_LIST_SCOPE, GoogleError, TASKS_SCOPE } from '../google/types';
import type { GoogleConnections } from '../google/connection';
import type { CalendarSync } from './calendar';
import type { TaskSync } from './tasks';
import type { WatchManager } from './watch';

export const POLL_MS = 5 * 60_000;
const DEBOUNCE_MS = 1500;

export type Job = { kind: 'all' } | { kind: 'calendarList' } | { kind: 'calendar'; calendarId: string; full?: boolean } | { kind: 'tasks' };

export interface WorkerDeps {
  readonly store: Store;
  readonly log: Logger;
  readonly conns: GoogleConnections;
  readonly calendars: CalendarSync;
  readonly tasks: TaskSync;
  readonly watch: WatchManager;
  readonly debounceMs?: number;
}

export class SyncWorker {
  private readonly chains = new Map<string, Promise<void>>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private poller: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(private readonly d: WorkerDeps) {}

  /** Runs `fn` after everything already queued for this user. */
  private enqueue(owner: string, fn: () => Promise<void>): Promise<void> {
    const prev = this.chains.get(owner) ?? Promise.resolve();
    const next = prev.then(fn).catch((e) => this.report(owner, e));
    this.chains.set(owner, next);
    void next.finally(() => { if (this.chains.get(owner) === next) this.chains.delete(owner); });
    return next;
  }

  private report(owner: string, e: unknown) {
    if (e instanceof ApiError && (e.code === 'google_reconnect_required' || e.code === 'google_not_connected')) return;
    const err = e instanceof GoogleError ? `${e.kind}:${e.status}${e.reason ? `:${e.reason}` : ''}` : e instanceof ApiError ? e.code : e instanceof Error ? e.name : 'unknown';
    this.d.log.warn('sync job failed', { user: owner, err });
  }

  /** Runs a job now (serialised per user). Errors are logged, not thrown. */
  run(owner: string, job: Job): Promise<void> {
    return this.enqueue(owner, () => this.exec(owner, job));
  }

  /** Debounced: bursts of webhooks for the same thing collapse into one sync. */
  kick(owner: string, job: Job): void {
    if (this.stopped) return;
    const key = `${owner}|${job.kind}|${job.kind === 'calendar' ? job.calendarId : ''}`;
    const t = this.timers.get(key);
    if (t) clearTimeout(t);
    this.timers.set(key, setTimeout(() => { this.timers.delete(key); void this.run(owner, job); }, this.d.debounceMs ?? DEBOUNCE_MS));
  }

  private async exec(owner: string, job: Job): Promise<void> {
    switch (job.kind) {
      case 'calendar': await this.d.calendars.syncCalendar(owner, job.calendarId, job.full ? { full: true } : {}); return;
      case 'calendarList': await this.d.calendars.syncCalendarList(owner); await this.syncSelected(owner); await this.d.watch.ensure(owner); return;
      case 'tasks': if (await this.d.conns.hasScope(owner, TASKS_SCOPE)) await this.d.tasks.sync(owner); return;
      case 'all': await this.syncAll(owner);
    }
  }

  private async syncSelected(owner: string) {
    const cals = await this.d.store.server((tx) => tx.calendars(owner));
    for (const c of cals) {
      try { await this.d.calendars.syncCalendar(owner, c.googleId); } catch (e) {
        // One unreadable calendar must not stop the others; reconnect problems stop everything.
        if (e instanceof ApiError) throw e;
        this.report(owner, e);
      }
    }
  }

  private async syncAll(owner: string) {
    if (await this.d.conns.hasScope(owner, CALENDAR_EVENTS_SCOPE, CALENDAR_LIST_SCOPE)) {
      await this.d.calendars.syncCalendarList(owner);
      await this.syncSelected(owner);
      await this.d.watch.ensure(owner);
    }
    if (await this.d.conns.hasScope(owner, TASKS_SCOPE)) await this.d.tasks.sync(owner);
  }

  /** One poll round over all connected users, two at a time. */
  async pollAll(): Promise<void> {
    await this.d.store.server((tx) => tx.purgeExpired(new Date().toISOString())).catch(() => undefined);
    const owners = await this.d.store.server((tx) => tx.connectedOwners());
    let i = 0;
    const lane = async () => { while (i < owners.length && !this.stopped) { const o = owners[i++]!; await this.run(o, { kind: 'all' }); } };
    await Promise.all([lane(), lane()]);
  }

  start(): void {
    this.stopped = false;
    const tick = () => { void this.pollAll().catch((e) => this.d.log.error('poll failed', { err: e instanceof Error ? e.name : 'unknown' })); };
    setTimeout(tick, 5_000).unref();
    this.poller = setInterval(tick, POLL_MS);
    this.poller.unref();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.poller) clearInterval(this.poller);
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    await Promise.allSettled([...this.chains.values()]);
  }

  /** For tests: waits for every queued job. */
  async idle(): Promise<void> {
    while (this.chains.size || this.timers.size) await Promise.allSettled([...this.chains.values(), new Promise((r) => setTimeout(r, 5))]);
  }
}
