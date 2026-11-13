/**
 * One push of the open day, with the sync base read and written for the signed-in account only
 * (ADR-0006). Never last-write-wins: a push with no base for this account goes as base 0, which the
 * server accepts only as a create and answers with a conflict if the account already has the day.
 */
import { sameDocContent } from '../adapters/doc-equal';
import type { PushOutcome, ScheduleStore, SyncPort } from '../adapters/ports';
import type { ScheduleDoc } from '../domain/types';

export interface AccountPort extends Pick<SyncPort, 'push'> {
  account(): string | null;
  /** Leave the conflict state once a conflict turned out to be no conflict at all (identical copies). */
  clearConflict?(): void;
}

/** The server's answer when a positive base names a day this account does not have there. */
const UNKNOWN_SCHEDULE = 'unknown schedule';

export async function pushDay(store: ScheduleStore, sync: AccountPort, doc: ScheduleDoc): Promise<PushOutcome> {
  const account = sync.account();
  if (account === null) return { kind: 'rejected', detail: 'Not signed in.' };
  // The sync base is shared by every tab of this browser, so only the newest copy saved on this
  // device may be pushed on it: a tab still showing an older revision would otherwise put older
  // content on the server over newer content another tab already sent.
  // The base is read BEFORE the local check: a tab that saves and syncs after this read advances the
  // server past this base, so this push comes back as a conflict; one that saves before the check
  // makes this tab stale-local. Either way no older content is accepted over newer.
  const stored = await store.getSyncBase(account, doc.id);
  const local = await store.load(doc.id);
  if (!local.ok) return { kind: 'rejected', detail: 'This day could not be read back from this device’s storage, so it was not synced.' };
  if (local.value !== null && (local.value.revision !== doc.revision || !sameDocContent(local.value, doc))) {
    return { kind: 'stale-local', stored: local.value.revision };
  }
  const base = stored.ok && stored.value !== null ? stored.value : 0;
  // Already on the server: this exact local revision was accepted (or found identical) at this base.
  const synced = await store.getSyncedLocal(account, doc.id);
  if (synced.ok && synced.value !== null && synced.value.server === base && synced.value.local === doc.revision) {
    return { kind: 'accepted', revision: base };
  }
  let r = await sync.push(doc, base);
  // The base points at a server copy that is not there (deleted elsewhere, or written by an older
  // build that did not key bases by account). Try again as a create: the server accepts it only if
  // this account has no copy, and answers conflict otherwise, so nothing is overwritten and sync is
  // not left stuck on a base that can never match.
  if (r.kind === 'rejected' && base > 0 && r.detail === UNKNOWN_SCHEDULE) r = await sync.push(doc, 0);
  // The server copy is this very content (pushed earlier from this device under a base it no longer
  // has, or by another tab): nothing differs, so there is nothing to choose. Its revision becomes the base.
  if (r.kind === 'conflict' && r.remote.id === doc.id && sameDocContent(r.remote, doc)) {
    if (sync.account() !== account) return r;
    await store.setSyncBase(account, doc.id, r.remote.revision, doc.revision);
    sync.clearConflict?.();
    return { kind: 'accepted', revision: r.remote.revision };
  }
  // If the account changed while the push was in flight, whose copy accepted it is unknown: record no base.
  if (r.kind === 'accepted' && sync.account() === account) await store.setSyncBase(account, doc.id, r.revision, doc.revision);
  return r;
}
