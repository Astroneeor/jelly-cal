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
  | { readonly kind: 'newer-schema'; readonly found: number }
  /** Compare-and-swap refused: the stored revision is not the one this write was based on (another tab saved first). */
  | { readonly kind: 'stale'; readonly stored: number };

/**
 * Why a revision exists. Stored beside it so a reload rebuilds the same undo/redo history:
 * `edit` a user change, `replace` a whole document from outside (import, "take theirs"), `undo` and
 * `redo`, `tick` the clock freezing a block that started (never an undo step), `open` a new or
 * replaced day (history before it is not undoable).
 */
export type RevisionKind = 'edit' | 'replace' | 'undo' | 'redo' | 'tick' | 'open';
export interface StoredRevision { readonly doc: ScheduleDoc; readonly kind: RevisionKind | null }
export interface CommitOptions {
  /**
   * The stored revision this write is based on (0: no record may exist yet). The write is refused
   * with `stale` unless that is exactly what is stored: two tabs never overwrite each other.
   */
  readonly expected: number;
  readonly kind?: RevisionKind;
}

export type Result<T, E> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

/** Local-first persistence. Every committed edit lands here before anything else happens. */
export interface ScheduleStore {
  readonly durability: 'indexeddb' | 'memory-only';
  list(): Promise<Result<readonly { id: string; date: string; revision: number }[], StoreError>>;
  load(id: string): Promise<Result<ScheduleDoc | null, StoreError>>;
  /** Compare-and-swap on `expected`, then writes the document and appends it to the revision log in one transaction. */
  commit(doc: ScheduleDoc, options: CommitOptions): Promise<Result<void, StoreError>>;
  /**
   * Explicit, user-chosen replacement of a record that cannot be read (corrupt or from a newer
   * schema). The unreadable record is kept aside, never deleted, and `doc` is written as the next
   * revision after whatever revision number the old record carried (logged as kind `open`); its old
   * revision log is set aside with it. Compare-and-swap: if the stored record has become readable
   * (another tab replaced it already) nothing is written and `stale` is returned.
   * Returns the revision written.
   */
  replaceUnreadable(doc: ScheduleDoc): Promise<Result<number, StoreError>>;
  /** Revision log backs undo/redo across reloads. Newest first. */
  revisions(id: string, limit: number): Promise<Result<readonly ScheduleDoc[], StoreError>>;
  /**
   * The revision log with each revision's kind (null for revisions written before kinds were stored).
   * Newest first, ending early at the first entry that cannot be read.
   */
  history(id: string, limit: number): Promise<Result<readonly StoredRevision[], StoreError>>;
  /**
   * Server revision this device last pulled or had accepted, per signed-in account and schedule.
   * It is the `baseRevision` of the next push and is distinct from the local `ScheduleDoc.revision`.
   * Null if this account never synced this schedule from this device: never borrowed from another account.
   */
  getSyncBase(account: string, id: string): Promise<Result<number | null, StoreError>>;
  /**
   * `localRevision`: the local revision whose content the server holds at `serverRevision` (known
   * after an accepted push or an identical copy); omitted when they differ (keep mine, take theirs).
   */
  setSyncBase(account: string, id: string, serverRevision: number, localRevision?: number): Promise<Result<void, StoreError>>;
  /** The base with the local revision it is known to hold, if recorded by the last `setSyncBase`. */
  getSyncedLocal(account: string, id: string): Promise<Result<{ server: number; local: number } | null, StoreError>>;
}

export type SyncState = 'disabled' | 'signed-out' | 'idle' | 'syncing' | 'offline' | 'conflict' | 'error';

export type PushOutcome =
  | { readonly kind: 'accepted'; readonly revision: number }
  /** Server holds a different revision than the one this edit was based on. Never auto-resolved. */
  | { readonly kind: 'conflict'; readonly remote: ScheduleDoc }
  | { readonly kind: 'offline' }
  | { readonly kind: 'rejected'; readonly detail: string }
  /** Not sent: this tab's copy is not the newest saved on this device (another tab saved a later revision). */
  | { readonly kind: 'stale-local'; readonly stored: number };

/** Opt-in cross-device sync. NullSync reports `disabled` and does nothing. */
export interface SyncPort {
  state(): SyncState;
  subscribe(listener: (s: SyncState) => void): () => void;
  pull(id: string): Promise<Result<{ doc: ScheduleDoc; serverRevision: number } | null, { readonly kind: 'offline' | 'rejected'; readonly detail: string }>>;
  /** `baseRevision` comes from `ScheduleStore.getSyncBase` for the signed-in account (optimistic check). Never throws for network failure. */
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
