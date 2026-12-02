/** Picks the real server or the in-memory mock (VITE_API_MOCK=1) and wires the session into the API client. */
import { MockAuth } from '../auth/mock';
import { createSupabaseAuth } from '../auth/supabase';
import type { AuthClient } from '../auth/types';
import { HttpApi } from './http';
import { exposeMock, MockApi, parseScenarios, type MockScenario } from './mock';
import type { ApiClient } from './types';

export const API_MOCK = import.meta.env.VITE_API_MOCK === '1';
export const SCENARIO_KEY = 'jt.mockScenario';

export interface Services { readonly api: ApiClient; readonly auth: AuthClient; readonly mock: MockApi | null }

/**
 * Scenarios for the mock from `?mock=a,b` (kept in sessionStorage so they survive navigation; `?mock=` clears).
 * Coming back from the pretend Google consent (`?mock-google=ok`) drops the not-connected / reconnect scenarios.
 */
export function mockScenarioFromLocation(search: string, store: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null): Set<MockScenario> {
  const q = new URLSearchParams(search);
  let raw: string | null = null;
  try { raw = store?.getItem(SCENARIO_KEY) ?? null; } catch { /* storage blocked */ }
  if (q.has('mock')) raw = q.get('mock') ?? '';
  const set = parseScenarios(raw);
  if (q.get('mock-google') === 'ok') { set.delete('notconnected'); set.delete('reconnect'); }
  try {
    if (set.size) store?.setItem(SCENARIO_KEY, [...set].join(','));
    else store?.removeItem(SCENARIO_KEY);
  } catch { /* storage blocked */ }
  return set;
}

export function createServices(): Services {
  if (API_MOCK) {
    const session = typeof sessionStorage === 'undefined' ? null : sessionStorage;
    const mock = new MockApi({ latencyMs: 150, scenario: mockScenarioFromLocation(window.location.search, session) });
    exposeMock(mock);
    return { api: mock, auth: new MockAuth(), mock };
  }
  const auth = createSupabaseAuth();
  const api = new HttpApi({ getToken: () => auth.accessToken(), onUnauthenticated: () => { void auth.signOut(); } });
  return { api, auth, mock: null };
}

export { ApiError, isApiError } from './types';
export type { MockScenario } from './mock';
