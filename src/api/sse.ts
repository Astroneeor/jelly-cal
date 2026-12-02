/** Server-sent events over fetch (so the Authorization header can be sent), with an incremental parser and reconnects. */
import type { StreamHandle, StreamMessage } from './types';

export interface SseEvent { event?: string; data: string; id?: string }

/** Incremental parser for the text/event-stream format. Feed it decoded chunks of any size. */
export function createSseParser(onEvent: (e: SseEvent) => void): { push(chunk: string): void } {
  let buf = '';
  let data: string[] = [];
  let event: string | undefined;
  let id: string | undefined;
  let lastWasCr = false;

  const dispatch = () => {
    if (data.length) {
      const e: SseEvent = { data: data.join('\n') };
      if (event !== undefined) e.event = event;
      if (id !== undefined) e.id = id;
      onEvent(e);
    }
    data = [];
    event = undefined;
  };
  const line = (l: string) => {
    if (l === '') { dispatch(); return; }
    if (l.startsWith(':')) return;
    const i = l.indexOf(':');
    const field = i < 0 ? l : l.slice(0, i);
    let value = i < 0 ? '' : l.slice(i + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') data.push(value);
    else if (field === 'event') event = value;
    else if (field === 'id') id = value;
  };

  return {
    push(chunk: string) {
      for (const ch of chunk) {
        if (ch === '\n') {
          if (lastWasCr) { lastWasCr = false; continue; }
          line(buf); buf = '';
        } else if (ch === '\r') {
          line(buf); buf = ''; lastWasCr = true; continue;
        } else buf += ch;
        lastWasCr = false;
      }
    },
  };
}

const TYPES = new Set(['events-changed', 'tasks-changed', 'google-status']);
export function toStreamMessage(data: string): StreamMessage | null {
  try {
    const v = JSON.parse(data) as { type?: unknown; calendarId?: unknown };
    if (!v || typeof v !== 'object' || typeof v.type !== 'string' || !TYPES.has(v.type)) return null;
    if (v.type === 'events-changed') return typeof v.calendarId === 'string' ? { type: 'events-changed', calendarId: v.calendarId } : null;
    return { type: v.type as 'tasks-changed' | 'google-status' };
  } catch { return null; }
}

export interface OpenStreamOptions {
  readonly url: string;
  readonly getToken: () => Promise<string | null>;
  readonly fetch?: typeof fetch;
  readonly onMessage: (m: StreamMessage) => void;
  readonly onStatus?: (live: boolean) => void;
  readonly onUnauthenticated?: () => void;
  readonly minDelayMs?: number;
  readonly maxDelayMs?: number;
}

/** Opens the stream and keeps it open (backoff 1 s .. 30 s, reset after a successful open) until `close()` or a 401. */
export function openStream(opts: OpenStreamOptions): StreamHandle {
  const doFetch = opts.fetch ?? ((i, n) => fetch(i, n));
  const min = opts.minDelayMs ?? 1000;
  const max = opts.maxDelayMs ?? 30_000;
  let closed = false;
  let delay = min;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let controller: AbortController | null = null;
  let live = false;
  const setLive = (v: boolean) => { if (v !== live) { live = v; opts.onStatus?.(v); } };

  const retry = () => {
    setLive(false);
    if (closed) return;
    timer = setTimeout(() => { timer = null; void connect(); }, delay);
    delay = Math.min(max, delay * 2);
  };

  const connect = async () => {
    if (closed) return;
    controller = new AbortController();
    try {
      const token = await opts.getToken();
      const headers: Record<string, string> = { Accept: 'text/event-stream' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await doFetch(opts.url, { headers, credentials: 'same-origin', signal: controller.signal, cache: 'no-store' });
      if (res.status === 401) { setLive(false); closed = true; opts.onUnauthenticated?.(); return; }
      if (!res.ok || !res.body) { retry(); return; }
      delay = min;
      setLive(true);
      const parser = createSseParser((e) => { const m = toStreamMessage(e.data); if (m) opts.onMessage(m); });
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parser.push(decoder.decode(value, { stream: true }));
      }
      retry();
    } catch {
      if (!closed) retry();
    }
  };

  void connect();
  return {
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      controller?.abort();
      setLive(false);
    },
  };
}
