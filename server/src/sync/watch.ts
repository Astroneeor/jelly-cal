/**
 * Push channels: one `events.watch` channel per selected calendar and one `calendarList.watch` per user, delivering
 * to `${PUBLIC_ORIGIN}/api/google/webhook`. Each channel has its own random token (only its hash is stored); the
 * webhook accepts a notification only when channel id, token and resource id all match. Channels are renewed an
 * hour before they expire and stopped when a calendar is deselected or Google is disconnected.
 */
import { randomUUID } from 'node:crypto';
import { randomToken, safeEqual, sha256 } from '../crypto';
import type { Logger } from '../log';
import type { ChannelRow, Store } from '../db/types';
import type { GoogleApi } from '../google/client';
import { GoogleError } from '../google/types';

export const CHANNEL_TTL_SEC = 7 * 24 * 3600;
const RENEW_BEFORE_MS = 3600_000;

export interface WatchDeps {
  readonly store: Store;
  readonly log: Logger;
  readonly api: (owner: string) => GoogleApi;
  readonly publicOrigin: string;
  readonly now?: () => number;
}

export type WebhookVerdict =
  | { readonly ok: true; readonly ownerId: string; readonly kind: 'events' | 'calendarList'; readonly calendarId: string | null; readonly state: string }
  | { readonly ok: false; readonly reason: 'unknown' | 'forbidden' };

export class WatchManager {
  private readonly now: () => number;
  readonly address: string;
  constructor(private readonly d: WatchDeps) {
    this.now = d.now ?? Date.now;
    this.address = `${d.publicOrigin}/api/google/webhook`;
  }

  /** Google only delivers to public https endpoints; without one the poller is the only source of changes. */
  get enabled(): boolean { return this.address.startsWith('https://'); }

  async ensure(owner: string): Promise<void> {
    if (!this.enabled) return;
    const [channels, calendars] = await Promise.all([
      this.d.store.server((tx) => tx.channels(owner)),
      this.d.store.server((tx) => tx.calendars(owner)),
    ]);
    const wanted = new Set(calendars.filter((c) => c.selected).map((c) => c.googleId));
    const renewAt = this.now() + RENEW_BEFORE_MS;
    const live = (c: ChannelRow) => Date.parse(c.expiresAt) > renewAt;

    for (const ch of channels) {
      const stale = ch.kind === 'events' && (!ch.calendarId || !wanted.has(ch.calendarId));
      if (stale) await this.stop(owner, ch);
    }
    for (const calId of wanted) {
      const have = channels.filter((c) => c.kind === 'events' && c.calendarId === calId);
      if (have.some(live)) continue;
      if (await this.open(owner, 'events', calId)) for (const old of have) await this.stop(owner, old);
    }
    const lists = channels.filter((c) => c.kind === 'calendarList');
    if (!lists.some(live) && (await this.open(owner, 'calendarList', null))) for (const old of lists) await this.stop(owner, old);
  }

  private async open(owner: string, kind: 'events' | 'calendarList', calendarId: string | null): Promise<boolean> {
    const id = randomUUID();
    const token = randomToken(32);
    try {
      const api = this.d.api(owner);
      const res = kind === 'events'
        ? await api.watchEvents(calendarId!, { id, token, address: this.address, ttlSec: CHANNEL_TTL_SEC })
        : await api.watchCalendarList({ id, token, address: this.address, ttlSec: CHANNEL_TTL_SEC });
      const exp = Number(res.expiration);
      await this.d.store.server((tx) => tx.insertChannel({
        id, ownerId: owner, kind, calendarId, resourceId: res.resourceId, tokenHash: sha256(token),
        expiresAt: new Date(Number.isFinite(exp) && exp > 0 ? exp : this.now() + CHANNEL_TTL_SEC * 1000).toISOString(),
      }));
      return true;
    } catch (e) {
      // Some calendars (holidays, other people's) do not support push; polling still covers them.
      if (e instanceof GoogleError) { this.d.log.info('watch not available', { user: owner, kind, err: `${e.kind}:${e.status}` }); return false; }
      throw e;
    }
  }

  private async stop(owner: string, ch: ChannelRow): Promise<void> {
    try { await this.d.api(owner).stopChannel(ch.id, ch.resourceId); } catch { /* expired or already stopped */ }
    await this.d.store.server((tx) => tx.deleteChannel(ch.id));
  }

  async stopAll(owner: string): Promise<void> {
    for (const ch of await this.d.store.server((tx) => tx.channels(owner))) await this.stop(owner, ch);
  }

  /** Verifies a notification's X-Goog-* headers against the stored channel. */
  async verify(h: { channelId?: string | undefined; token?: string | undefined; resourceId?: string | undefined; state?: string | undefined }): Promise<WebhookVerdict> {
    if (!h.channelId || h.channelId.length > 200) return { ok: false, reason: 'unknown' };
    const ch = await this.d.store.server((tx) => tx.channel(h.channelId!));
    if (!ch) return { ok: false, reason: 'unknown' };
    if (!h.token || !safeEqual(sha256(h.token), ch.tokenHash) || h.resourceId !== ch.resourceId) return { ok: false, reason: 'forbidden' };
    return { ok: true, ownerId: ch.ownerId, kind: ch.kind, calendarId: ch.calendarId, state: h.state ?? '' };
  }
}
