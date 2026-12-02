/** Pretend sign-in for dev mode and Playwright: no Google, no GoTrue. The session lives in localStorage. */
import type { AuthClient, Session } from './types';

const KEY = 'jt.mockSession';
export const MOCK_SESSION: Session = {
  accessToken: 'mock-token',
  user: { id: 'user-demo', email: 'robin@example.com', name: 'Robin Demo', avatarUrl: null },
};

export class MockAuth implements AuthClient {
  private readonly listeners = new Set<(s: Session | null) => void>();
  private readonly storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;

  constructor(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null = typeof localStorage === 'undefined' ? null : localStorage) {
    this.storage = storage;
  }

  private read(): Session | null {
    try { return this.storage?.getItem(KEY) ? MOCK_SESSION : null; } catch { return null; }
  }

  async getSession(): Promise<Session | null> { return this.read(); }
  async accessToken(): Promise<string | null> { return this.read()?.accessToken ?? null; }
  onChange(cb: (s: Session | null) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** Signs in without leaving the page. */
  signInNow(): Session {
    this.storage?.setItem(KEY, '1');
    for (const l of this.listeners) l(MOCK_SESSION);
    return MOCK_SESSION;
  }

  async signInWithGoogle(redirectTo: string): Promise<void> {
    this.signInNow();
    if (typeof window !== 'undefined') window.location.assign(redirectTo);
  }

  async signOut(): Promise<void> {
    this.storage?.removeItem(KEY);
    for (const l of this.listeners) l(null);
  }
}
