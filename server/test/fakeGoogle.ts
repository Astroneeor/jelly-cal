/**
 * In-memory Google (OAuth, Calendar v3, Tasks v1) behind a `fetch` function, so the real HTTP client is exercised.
 * Extends the idea of src/cal/google/fake.ts with what the server needs: etags + If-Match (412), syncTokens
 * (incremental feeds incl. cancelled items, 410 on an expired token), events.instances, watch channels, tasks,
 * the OAuth code flow with PKCE verification, refresh tokens and revocation.
 *
 * Recurrence: only what the tests use (FREQ=DAILY|WEEKLY, INTERVAL, COUNT, UNTIL), expanded in UTC. This is the
 * fake standing in for Google; production code never expands rules.
 */
import { createHash } from 'node:crypto';
import type { GCalendarListEntry, GEvent, GTask, GTaskList } from '../src/google/types';

interface Stored extends GEvent { seq: number }
interface Cal { entry: GCalendarListEntry; events: Map<string, Stored> }

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const gerr = (status: number, reason = 'error', message = 'error') => json({ error: { code: status, message, errors: [{ reason }] } }, status);
const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
const DAY = 86_400_000;

export class FakeGoogle {
  readonly cals = new Map<string, Cal>();
  readonly taskLists = new Map<string, { list: GTaskList; tasks: GTask[] }>();
  readonly calls: string[] = [];
  readonly channels: { id: string; resourceId: string; token: string; address: string; kind: string; calendarId?: string; stopped?: boolean }[] = [];
  seq = 1;
  private idSeq = 1;
  /** Tokens issued before this seq answer 410 Gone. */
  tokensValidFrom = 0;
  readonly codes = new Map<string, { challenge: string; redirectUri: string; scope: string; sub: string; email: string; refresh: string }>();
  readonly refreshTokens = new Map<string, { sub: string; valid: boolean }>();
  readonly accessTokens = new Set<string>();
  readonly revoked: string[] = [];
  grantScope = 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/tasks.readonly';
  /** Responses to force for the next matching requests: [method+path regex, status]. */
  readonly failures: { re: RegExp; status: number; reason?: string; times: number }[] = [];
  /** Turns off push for calendars matching. */
  noWatch = new Set<string>();
  now: () => number = () => Date.parse('2026-12-01T00:00:00Z');

  addCalendar(entry: Partial<GCalendarListEntry> & { id: string }): void {
    this.cals.set(entry.id, { entry: { accessRole: 'owner', backgroundColor: '#7c9cff', summary: entry.id, ...entry }, events: new Map() });
  }

  private nextEtag() { this.seq += 1; return { seq: this.seq, etag: `"e${this.seq}"` }; }

  /** Seeds or changes an event "elsewhere" (as if edited in Google Calendar). */
  put(calendarId: string, ev: GEvent & { id?: string }): Stored {
    const cal = this.cals.get(calendarId)!;
    const id = ev.id ?? `ev${this.idSeq++}`;
    const prev = cal.events.get(id);
    const { seq, etag } = this.nextEtag();
    const s: Stored = { status: 'confirmed', ...prev, ...ev, id, seq, etag, updated: new Date(this.now()).toISOString(), htmlLink: `https://calendar.google.com/event?eid=${id}` };
    cal.events.set(id, s);
    return s;
  }

  remove(calendarId: string, id: string): void {
    const cal = this.cals.get(calendarId)!;
    const prev = cal.events.get(id);
    const { seq, etag } = this.nextEtag();
    cal.events.set(id, { ...(prev ?? { id }), id, status: 'cancelled', seq, etag });
    if (prev?.recurrence) for (const [k, e] of cal.events) if (e.recurringEventId === id && e.status !== 'cancelled') cal.events.set(k, { ...e, status: 'cancelled', seq, etag });
  }

  /** Generated instances of a master (exceptions applied), in [lo, hi). */
  instances(cal: Cal, master: Stored, lo: number, hi: number): GEvent[] {
    const out: GEvent[] = [];
    const rule = (master.recurrence ?? []).find((l) => /^RRULE:/i.test(l));
    if (!rule || master.status === 'cancelled') return out;
    const p = Object.fromEntries(rule.slice(6).split(';').map((kv) => kv.split('=') as [string, string]));
    const allDay = !!master.start?.date;
    const s0 = allDay ? Date.parse(`${master.start!.date}T00:00:00Z`) : Date.parse(master.start!.dateTime!);
    const dur = (allDay ? Date.parse(`${master.end!.date}T00:00:00Z`) : Date.parse(master.end!.dateTime!)) - s0;
    const step = (p.FREQ === 'WEEKLY' ? 7 : 1) * DAY * Number(p.INTERVAL ?? 1);
    const count = p.COUNT ? Number(p.COUNT) : Infinity;
    let until = Infinity;
    if (p.UNTIL) {
      const u = p.UNTIL;
      until = u.length === 8 ? Date.parse(`${u.slice(0, 4)}-${u.slice(4, 6)}-${u.slice(6, 8)}T23:59:59Z`) : Date.parse(`${u.slice(0, 4)}-${u.slice(4, 6)}-${u.slice(6, 8)}T${u.slice(9, 11)}:${u.slice(11, 13)}:${u.slice(13, 15)}Z`);
    }
    for (let i = 0, t = s0; i < count && t <= until && i < 2000; i += 1, t += step) {
      if (t + dur <= lo || t >= hi) { if (t >= hi) break; continue; }
      const id = `${master.id}_${allDay ? stamp(t).slice(0, 8) : stamp(t)}`;
      const exc = cal.events.get(id);
      if (exc) { if (exc.status !== 'cancelled') out.push(this.clean(exc)); continue; }
      const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
      const { recurrence: _r, ...base } = this.clean(master);
      out.push({
        ...base, id, recurringEventId: master.id!,
        start: allDay ? { date: day(t) } : { dateTime: new Date(t).toISOString(), timeZone: master.start!.timeZone ?? 'UTC' },
        end: allDay ? { date: day(t + dur) } : { dateTime: new Date(t + dur).toISOString(), timeZone: master.end!.timeZone ?? 'UTC' },
        originalStartTime: allDay ? { date: day(t) } : { dateTime: new Date(t).toISOString() },
      });
    }
    return out;
  }

  private clean(e: Stored | GEvent): GEvent { const { seq: _s, ...rest } = e as Stored; return rest; }

  /** The event or generated instance with this id (for get / patch / delete). */
  private find(cal: Cal, id: string): { ev: GEvent; stored: boolean; master?: Stored } | null {
    const s = cal.events.get(id);
    if (s) return { ev: this.clean(s), stored: true };
    const m = /^(.+)_(\d{8}(?:T\d{6}Z)?)$/.exec(id);
    if (!m) return null;
    const master = cal.events.get(m[1]!);
    if (!master?.recurrence) return null;
    const st = m[2]!;
    const t = st.length === 8 ? Date.parse(`${st.slice(0, 4)}-${st.slice(4, 6)}-${st.slice(6, 8)}T00:00:00Z`) : Date.parse(`${st.slice(0, 4)}-${st.slice(4, 6)}-${st.slice(6, 8)}T${st.slice(9, 11)}:${st.slice(11, 13)}:${st.slice(13, 15)}Z`);
    const inst = this.instances(cal, master, t, t + 1).find((x) => x.id === id);
    return inst ? { ev: inst, stored: false, master } : null;
  }

  private overlaps(e: GEvent, lo: number, hi: number) {
    const s = e.start?.date ? Date.parse(`${e.start.date}T00:00:00Z`) : Date.parse(e.start?.dateTime ?? '');
    const en = e.end?.date ? Date.parse(`${e.end.date}T00:00:00Z`) : Date.parse(e.end?.dateTime ?? '');
    return en > lo && s < hi;
  }

  /** Simulates the user consenting on Google's page: returns the callback path the browser would be sent to. */
  consent(consentUrl: string, who: { sub: string; email: string } = { sub: 'google-sub-1', email: 'owner@example.com' }, opts: { deny?: boolean; scope?: string } = {}): string {
    const u = new URL(consentUrl);
    const state = u.searchParams.get('state')!;
    const redirect = new URL(u.searchParams.get('redirect_uri')!);
    if (opts.deny) return `${redirect.pathname}?error=access_denied&state=${encodeURIComponent(state)}`;
    const code = `code-${this.idSeq++}`;
    const refresh = `1//refresh-${this.idSeq++}`;
    this.codes.set(code, { challenge: u.searchParams.get('code_challenge')!, redirectUri: redirect.toString(), scope: opts.scope ?? this.grantScope, sub: who.sub, email: who.email, refresh });
    return `${redirect.pathname}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}&scope=x`;
  }

  /** Gives a user a refresh token directly (skips the consent dance in tests that do not need it). */
  issueRefresh(sub = 'google-sub-1'): string {
    const r = `1//refresh-${this.idSeq++}`;
    this.refreshTokens.set(r, { sub, valid: true });
    return r;
  }

  fetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = (init.method ?? 'GET').toUpperCase();
    const headers = new Headers(init.headers);
    const bodyText = typeof init.body === 'string' ? init.body : '';
    this.calls.push(`${method} ${url.host}${url.pathname}${url.search}`);
    for (const f of this.failures) {
      if (f.times > 0 && f.re.test(`${method} ${url.pathname}`)) { f.times -= 1; return gerr(f.status, f.reason); }
    }

    if (url.host === 'oauth2.googleapis.com') return this.oauth(url, bodyText);

    const auth = headers.get('authorization') ?? '';
    if (!this.accessTokens.has(auth.replace(/^Bearer /, ''))) return gerr(401, 'authError', 'Invalid Credentials');

    if (url.host === 'tasks.googleapis.com') return this.tasks(url);
    if (url.host !== 'www.googleapis.com') return new Response('no route', { status: 599 });
    const path = url.pathname.replace('/calendar/v3', '');
    const q = url.searchParams;
    const body = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : {};

    if (path === '/users/me/calendarList' && method === 'GET') return json({ items: [...this.cals.values()].map((c) => c.entry) });
    if (path === '/users/me/calendarList/watch' && method === 'POST') return this.watch('calendarList', undefined, body);
    if (path === '/channels/stop' && method === 'POST') {
      const ch = this.channels.find((c) => c.id === body.id && c.resourceId === body.resourceId);
      if (!ch) return gerr(404, 'notFound');
      ch.stopped = true;
      return new Response(null, { status: 204 });
    }

    const m = /^\/calendars\/([^/]+)\/events(?:\/([^/]+))?(?:\/(instances|move|watch))?$/.exec(path);
    if (!m) return gerr(404, 'notFound');
    const calId = decodeURIComponent(m[1]!);
    const cal = this.cals.get(calId);
    if (!cal) return gerr(404, 'notFound');
    const evId = m[2] ? decodeURIComponent(m[2]) : undefined;
    const sub = m[3];

    if (!evId && method === 'GET') {
      if (q.get('syncToken')) {
        const tm = /^st:(\d+)$/.exec(q.get('syncToken')!);
        if (!tm || Number(tm[1]) < this.tokensValidFrom) return gerr(410, 'fullSyncRequired', 'Sync token is no longer valid');
        const since = Number(tm[1]);
        const items = [...cal.events.values()].filter((e) => e.seq > since).map((e) => (e.status === 'cancelled' ? { id: e.id, status: 'cancelled', ...(e.recurringEventId ? { recurringEventId: e.recurringEventId } : {}) } : this.clean(e)));
        return json({ items, nextSyncToken: `st:${this.seq}` });
      }
      if (q.get('singleEvents') === 'true') {
        const lo = Date.parse(q.get('timeMin') ?? '1970-01-01T00:00:00Z');
        const hi = Date.parse(q.get('timeMax') ?? '2999-01-01T00:00:00Z');
        const items: GEvent[] = [];
        for (const e of cal.events.values()) {
          if (e.status === 'cancelled' || e.recurringEventId) continue;
          if (e.recurrence) items.push(...this.instances(cal, e, lo, hi));
          else if (this.overlaps(e, lo, hi)) items.push(this.clean(e));
        }
        return json({ items });
      }
      // singleEvents=false, no bounds: everything stored, paged in twos so the client's pagination is exercised.
      const all = [...cal.events.values()].filter((e) => e.status !== 'cancelled').map((e) => this.clean(e));
      const page = Number(q.get('pageToken') ?? 0);
      const items = all.slice(page, page + 2);
      return json(page + 2 < all.length ? { items, nextPageToken: String(page + 2) } : { items, nextSyncToken: `st:${this.seq}` });
    }
    if (!evId && method === 'POST') {
      const s = this.put(calId, { ...(body as GEvent), id: undefined as unknown as string });
      return json(this.clean(s));
    }
    if (evId === 'watch' && method === 'POST') {
      if (this.noWatch.has(calId)) return gerr(400, 'pushNotSupportedForRequestedResource');
      return this.watch('events', calId, body);
    }
    if (!evId) return gerr(404, 'notFound');

    if (sub === 'instances') {
      const master = cal.events.get(evId);
      if (!master || master.status === 'cancelled') return gerr(410, 'deleted');
      return json({ items: this.instances(cal, master, Date.parse(q.get('timeMin')!), Date.parse(q.get('timeMax')!)) });
    }
    if (sub === 'move') {
      const dest = this.cals.get(q.get('destination') ?? '');
      const s = cal.events.get(evId);
      if (!dest || !s) return gerr(404, 'notFound');
      const moved = [...cal.events.values()].filter((e) => e.id === evId || e.recurringEventId === evId);
      for (const e of moved) { this.remove(calId, e.id!); const { seq, etag } = this.nextEtag(); dest.events.set(e.id!, { ...e, seq, etag }); }
      return json(this.clean(dest.events.get(evId)!));
    }

    const found = this.find(cal, evId);
    if (method === 'GET') return found ? json(found.ev) : gerr(404, 'notFound');
    if (!found) return gerr(404, 'notFound');
    const ifMatch = headers.get('if-match');
    if (ifMatch && ifMatch !== found.ev.etag) return gerr(412, 'conditionNotMet', 'Precondition Failed');
    if (method === 'PATCH') {
      const patch = body as GEvent;
      const merged: GEvent = { ...found.ev, ...patch };
      for (const k of ['start', 'end'] as const) {
        if (patch[k]) merged[k] = Object.fromEntries(Object.entries(patch[k]!).filter(([, v]) => v !== null)) as NonNullable<GEvent['start']>;
      }
      if (merged.status === 'cancelled') merged.status = 'confirmed';
      const s = this.put(calId, { ...merged, id: evId });
      return json(this.clean(s));
    }
    if (method === 'DELETE') {
      if (found.stored) this.remove(calId, evId);
      else { const { seq, etag } = this.nextEtag(); cal.events.set(evId, { ...found.ev, id: evId, status: 'cancelled', seq, etag }); }
      return new Response(null, { status: 204 });
    }
    return gerr(405, 'method');
  };

  private watch(kind: string, calendarId: string | undefined, body: Record<string, unknown>): Response {
    const ch = { id: String(body.id), resourceId: `res-${this.idSeq++}`, token: String(body.token), address: String(body.address), kind, ...(calendarId ? { calendarId } : {}) };
    this.channels.push(ch);
    const ttl = Number((body.params as { ttl?: string } | undefined)?.ttl ?? 3600);
    return json({ kind: 'api#channel', id: ch.id, resourceId: ch.resourceId, expiration: String(this.now() + ttl * 1000) });
  }

  private tasks(url: URL): Response {
    const p = url.pathname.replace('/tasks/v1', '');
    if (p === '/users/@me/lists') return json({ items: [...this.taskLists.values()].map((l) => l.list) });
    const m = /^\/lists\/([^/]+)\/tasks$/.exec(p);
    const l = m ? this.taskLists.get(decodeURIComponent(m[1]!)) : undefined;
    if (!l) return gerr(404, 'notFound');
    return json({ items: l.tasks });
  }

  private oauth(url: URL, bodyText: string): Response {
    const f = new URLSearchParams(bodyText);
    if (url.pathname === '/revoke') {
      const t = f.get('token') ?? '';
      this.revoked.push(t);
      const r = this.refreshTokens.get(t);
      if (r) r.valid = false;
      return r ? new Response(null, { status: 200 }) : json({ error: 'invalid_token' }, 400);
    }
    if (url.pathname !== '/token') return json({ error: 'not_found' }, 404);
    if (f.get('client_id') !== 'test-client-id' || f.get('client_secret') !== 'test-client-secret') return json({ error: 'invalid_client' }, 401);
    const at = `ya29.access-${this.idSeq++}`;
    if (f.get('grant_type') === 'authorization_code') {
      const c = this.codes.get(f.get('code') ?? '');
      if (!c) return json({ error: 'invalid_grant' }, 400);
      this.codes.delete(f.get('code')!);
      const challenge = createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url');
      if (challenge !== c.challenge || f.get('redirect_uri') !== c.redirectUri) return json({ error: 'invalid_grant', error_description: 'PKCE or redirect mismatch' }, 400);
      this.refreshTokens.set(c.refresh, { sub: c.sub, valid: true });
      this.accessTokens.add(at);
      const idt = `${Buffer.from('{"alg":"RS256"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: c.sub, email: c.email })).toString('base64url')}.sig`;
      return json({ access_token: at, expires_in: 3599, refresh_token: c.refresh, scope: c.scope, id_token: idt, token_type: 'Bearer' });
    }
    if (f.get('grant_type') === 'refresh_token') {
      const r = this.refreshTokens.get(f.get('refresh_token') ?? '');
      if (!r || !r.valid) return json({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 400);
      this.accessTokens.add(at);
      return json({ access_token: at, expires_in: 3599, scope: this.grantScope, token_type: 'Bearer' });
    }
    return json({ error: 'unsupported_grant_type' }, 400);
  }

  /** Expires every access token (forces the client's 401 → refresh path). */
  expireAccessTokens() { this.accessTokens.clear(); }
}
