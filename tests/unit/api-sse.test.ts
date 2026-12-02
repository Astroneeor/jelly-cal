import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSseParser, openStream, toStreamMessage, type SseEvent } from '../../src/api/sse';
import type { StreamMessage } from '../../src/api/types';

function collect() {
  const out: SseEvent[] = [];
  return { out, p: createSseParser((e) => out.push(e)) };
}

describe('SSE parser', () => {
  it('parses events split across chunks', () => {
    const { out, p } = collect();
    p.push('data: {"type":"tas');
    p.push('ks-changed"}\n');
    expect(out).toEqual([]);
    p.push('\n');
    expect(out).toEqual([{ data: '{"type":"tasks-changed"}' }]);
  });

  it('handles CRLF, CR, multi-line data, event and id fields', () => {
    const { out, p } = collect();
    p.push('event: x\r\nid: 7\r\ndata: a\r\ndata: b\r\n\r\n');
    p.push('data:c\r\rdata: d\n\n');
    expect(out).toEqual([{ event: 'x', id: '7', data: 'a\nb' }, { id: '7', data: 'c' }, { id: '7', data: 'd' }]);
  });

  it('handles a CRLF split between chunks', () => {
    const { out, p } = collect();
    p.push('data: a\r');
    p.push('\n\r');
    p.push('\n');
    expect(out).toEqual([{ data: 'a' }]);
  });

  it('ignores comments, heartbeats and empty events', () => {
    const { out, p } = collect();
    p.push(': ping\n\n:\n\nevent: only\n\n');
    expect(out).toEqual([]);
  });

  it('turns data into stream messages and drops junk', () => {
    expect(toStreamMessage('{"type":"events-changed","calendarId":"c1"}')).toEqual({ type: 'events-changed', calendarId: 'c1' });
    expect(toStreamMessage('{"type":"google-status"}')).toEqual({ type: 'google-status' });
    expect(toStreamMessage('{"type":"events-changed"}')).toBeNull();
    expect(toStreamMessage('{"type":"nope"}')).toBeNull();
    expect(toStreamMessage('not json')).toBeNull();
  });
});

function streamResponse(chunks: string[], status = 200): Response {
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({ start(c) { for (const ch of chunks) c.enqueue(enc.encode(ch)); c.close(); } });
  return new Response(body, { status, headers: { 'Content-Type': 'text/event-stream' } });
}

describe('openStream', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('sends Authorization, delivers messages, reconnects after the stream ends', async () => {
    vi.useFakeTimers();
    const inits: RequestInit[] = [];
    let n = 0;
    const f = (async (_u: RequestInfo | URL, init?: RequestInit) => {
      inits.push(init ?? {});
      n += 1;
      return streamResponse(n === 1 ? ['data: {"type":"tasks-changed"}\n\n'] : ['data: {"type":"google-status"}\n\n']);
    }) as typeof fetch;
    const msgs: StreamMessage[] = [];
    const status: boolean[] = [];
    const h = openStream({ url: '/api/stream', getToken: async () => 'tok', fetch: f, onMessage: (m) => msgs.push(m), onStatus: (l) => status.push(l) });
    await vi.advanceTimersByTimeAsync(0);
    expect(msgs).toEqual([{ type: 'tasks-changed' }]);
    const h0 = inits[0]!.headers as Record<string, string>;
    expect(h0.Authorization).toBe('Bearer tok');
    expect(h0.Accept).toBe('text/event-stream');
    expect(n).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(n).toBe(2);
    expect(msgs).toEqual([{ type: 'tasks-changed' }, { type: 'google-status' }]);
    expect(status).toEqual([true, false, true, false]);
    h.close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(n).toBe(2);
  });

  it('backs off on failures and stops on 401', async () => {
    vi.useFakeTimers();
    let n = 0;
    const f = (async () => { n += 1; if (n <= 2) throw new TypeError('down'); return new Response('', { status: 401 }); }) as typeof fetch;
    const onUnauthenticated = vi.fn();
    openStream({ url: '/s', getToken: async () => null, fetch: f, onMessage: () => {}, onUnauthenticated });
    await vi.advanceTimersByTimeAsync(0);
    expect(n).toBe(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(n).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(n).toBe(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(n).toBe(3);
    expect(onUnauthenticated).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(n).toBe(3);
  });
});
