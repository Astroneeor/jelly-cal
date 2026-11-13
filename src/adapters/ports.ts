/**
 * Ports between the pure core and the outside world (ADR-0005, ADR-0006).
 * Stage 02 defines the contracts only; stage 03 supplies implementations.
 *
 *   local/guest build : IndexedDbStore + NullSync      + IcsCalendar + DisabledGoogleCalendar
 *   deployed with keys: IndexedDbStore + SupabaseSync  + IcsCalendar + DisabledGoogleCalendar
 *
 * Both are the same bundle; the sync adapter is chosen at runtime from public env config.
 */
import type { Anchor, Horizon, ScheduleDoc } from '../domain/types';

export type StoreError =
  | { readonly kind: 'unavailable'; readonly detail: string } // private mode, blocked, quota
  | { readonly kind: 'corrupt'; readonly detail: string }
  | { readonly kind: 'newer-schema'; readonly found: number };

export type Result<T, E> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

/** Local-first persistence. Every committed edit lands here before anything else happens. */
export interface ScheduleStore {
  readonly durability: 'indexeddb' | 'memory-only';
  list(): Promise<Result<readonly { id: string; date: string; revision: number }[], StoreError>>;
  load(id: string): Promise<Result<ScheduleDoc | null, StoreError>>;
  /** Writes the document and appends it to the revision log in one transaction. */
  commit(doc: ScheduleDoc): Promise<Result<void, StoreError>>;
  /**
   * Explicit, user-chosen replacement of a record that cannot be read (corrupt or from a newer
   * schema). The unreadable record is kept aside, never deleted, and `doc` is written as the next
   * revision after whatever revision number the old record carried. Returns the revision written.
   */
  replaceUnreadable(doc: ScheduleDoc): Promise<Result<number, StoreError>>;
  /** Revision log backs undo/redo across reloads. Newest first. */
  revisions(id: string, limit: number): Promise<Result<readonly ScheduleDoc[], StoreError>>;
  /**
   * Server revision this device last pulled or had accepted, per schedule. It is the `baseRevision`
   * of the next push and is distinct from the local `ScheduleDoc.revision`. Null if never synced.
   */
  getSyncBase(id: string): Promise<Result<number | null, StoreError>>;
  setSyncBase(id: string, serverRevision: number): Promise<Result<void, StoreError>>;
}

export type SyncState = 'disabled' | 'signed-out' | 'idle' | 'syncing' | 'offline' | 'conflict' | 'error';

export type PushOutcome =
  | { readonly kind: 'accepted'; readonly revision: number }
  /** Server holds a different revision than the one this edit was based on. Never auto-resolved. */
  | { readonly kind: 'conflict'; readonly remote: ScheduleDoc }
  | { readonly kind: 'offline' }
  | { readonly kind: 'rejected'; readonly detail: string };

/** Opt-in cross-device sync. NullSync reports `disabled` and does nothing. */
export interface SyncPort {
  state(): SyncState;
  subscribe(listener: (s: SyncState) => void): () => void;
  pull(id: string): Promise<Result<{ doc: ScheduleDoc; serverRevision: number } | null, { readonly kind: 'offline' | 'rejected'; readonly detail: string }>>;
  /** `baseRevision` comes from `ScheduleStore.getSyncBase` (optimistic check). Never throws for network failure. */
  push(doc: ScheduleDoc, baseRevision: number): Promise<PushOutcome>;
}

export interface IcsIssue {
  readonly uid: string | null;
  readonly reason: 'floating-time' | 'unknown-tzid' | 'all-day' | 'recurrence' | 'malformed';
  readonly detail: string;
}

export interface IcsImport {
  readonly anchors: readonly Anchor[];
  readonly issues: readonly IcsIssue[];
  readonly skipped: { readonly outsideDay: number; readonly ownBlocks: number };
}

/** Calendar exchange. ICS is the only enabled implementation; unsupported constructs are reported, not guessed. */
export interface CalendarPort {
  readonly id: 'ics' | 'google';
  readonly enabled: boolean;
  /** Why the adapter is off, shown next to the disabled control. */
  readonly disabledReason?: string;
  /**
   * Never rejects for bad input: unreadable events come back as `issues`. Events are converted to
   * minutes on the given day window and clipped to it. `skipped` counts readable events that were
   * deliberately not imported: wholly outside the window, or flexible blocks from our own export.
   */
  importAnchors(source: string, day: Omit<Horizon, 'nowMin'>): Promise<IcsImport>;
  /** Pure serialisation of a valid document. */
  exportDay(doc: ScheduleDoc): Promise<string>;
}

/** Injected time source so the now boundary is testable. */
export interface Clock {
  now(): number; // epoch ms
}
