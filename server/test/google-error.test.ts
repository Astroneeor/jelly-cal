import { describe, expect, it } from 'vitest';
import { GoogleApi } from '../src/google/client';
import { GoogleError } from '../src/google/types';

const reply = (status: number, body: unknown) => (async () => Response.json(body, { status })) as unknown as typeof fetch;

describe('Google error reasons', () => {
  it('keeps the machine reason of a 403 so the sync log can say why Google refused', async () => {
    const api = new GoogleApi({ fetch: reply(403, { error: { code: 403, message: 'Google Calendar API has not been used in project 1 before or it is disabled.', errors: [{ reason: 'accessNotConfigured' }] } }), maxRetries: 0 }, async () => 'tok');
    const e = await api.listCalendarList().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(GoogleError);
    expect((e as GoogleError).kind).toBe('forbidden');
    expect((e as GoogleError).reason).toBe('accessNotConfigured');
  });
  it('drops a reason that is not a plain label', () => {
    expect(new GoogleError('forbidden', 403, 'x', 'user@example.com said no').reason).toBe('');
  });
});
