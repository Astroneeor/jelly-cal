/**
 * One push of the open day, with the sync base read and written for the signed-in account only
 * (ADR-0006). Never last-write-wins: a push with no base for this account goes as base 0, which the
 * server accepts only as a create and answers with a conflict if the account already has the day.
 */
import type { PushOutcome, ScheduleStore, SyncPort } from '../adapters/ports';
import type { ScheduleDoc } from '../domain/types';

export interface AccountPort extends Pick<SyncPort, 'push'> {
  account(): string | null;
}

/** The server's answer when a positive base names a day this account does not have there. */
const UNKNOWN_SCHEDULE = 'unknown schedule';

export async function pushDay(store: ScheduleStore, sync: AccountPort, doc: ScheduleDoc): Promise<PushOutcome> {
  const account = sync.account();
  if (account === null) return { kind: 'rejected', detail: 'Not signed in.' };
  const stored = await store.getSyncBase(account, doc.id);
  const base = stored.ok && stored.value !== null ? stored.value : 0;
  let r = await sync.push(doc, base);
  // The base points at a server copy that is not there (deleted elsewhere, or written by an older
  // build that did not key bases by account). Try again as a create: the server accepts it only if
  // this account has no copy, and answers conflict otherwise, so nothing is overwritten and sync is
  // not left stuck on a base that can never match.
  if (r.kind === 'rejected' && base > 0 && r.detail === UNKNOWN_SCHEDULE) r = await sync.push(doc, 0);
  // If the account changed while the push was in flight, whose copy accepted it is unknown: record no base.
  if (r.kind === 'accepted' && sync.account() === account) await store.setSyncBase(account, doc.id, r.revision);
  return r;
}
