/// <reference types="vite/client" />
interface ImportMetaEnv {
  readonly VITE_GOOGLE_CLIENT_ID?: string;
  readonly VITE_GOOGLE_MOCK?: string;
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_ANON_KEY?: string;
  /** "1" swaps the server for the in-memory MockApi and pretend sign-in. */
  readonly VITE_API_MOCK?: string;
  /** Public Cloudflare Turnstile site key. */
  readonly VITE_TURNSTILE_SITE_KEY?: string;
}
