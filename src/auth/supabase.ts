/**
 * Supabase session for the website. GoTrue is reached same-origin at /auth/v1 through the Jellytime server proxy,
 * which refuses /authorize until POST /api/turnstile has set its one-time cookie. Only the Supabase JWT reaches the
 * browser; Google tokens stay on the server.
 */
import { createClient, type Session as SbSession, type SupabaseClient } from '@supabase/supabase-js';
import type { AuthClient, Session, SessionUser } from './types';

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

export function toSession(s: SbSession | null): Session | null {
  if (!s) return null;
  const meta = (s.user.user_metadata ?? {}) as Record<string, unknown>;
  const email = s.user.email ?? str(meta.email) ?? '';
  const user: SessionUser = {
    id: s.user.id,
    email,
    name: str(meta.full_name) ?? str(meta.name) ?? (email.split('@')[0] || 'You'),
    avatarUrl: str(meta.avatar_url) ?? str(meta.picture),
  };
  return { accessToken: s.access_token, user };
}

export function createSupabaseAuth(): AuthClient {
  let client: SupabaseClient | null = null;
  const sb = (): SupabaseClient => {
    client ??= createClient(window.location.origin, import.meta.env.VITE_SUPABASE_ANON_KEY || 'public-anon-key', {
      auth: { flowType: 'pkce', detectSessionInUrl: true, persistSession: true, autoRefreshToken: true },
    });
    return client;
  };
  return {
    async getSession() {
      const { data } = await sb().auth.getSession();
      return toSession(data.session);
    },
    async accessToken() {
      // getSession refreshes an expired token itself when autoRefreshToken is on.
      const { data } = await sb().auth.getSession();
      return data.session?.access_token ?? null;
    },
    onChange(cb) {
      const { data } = sb().auth.onAuthStateChange((_event, s) => cb(toSession(s)));
      return () => data.subscription.unsubscribe();
    },
    async signInWithGoogle(redirectTo) {
      const { error } = await sb().auth.signInWithOAuth({ provider: 'google', options: { redirectTo } });
      if (error) throw error;
    },
    async signOut() {
      await sb().auth.signOut();
    },
  };
}
