/** The signed-in session as the website needs it. Google tokens never reach the browser: only the Supabase JWT does. */
export interface SessionUser {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly avatarUrl: string | null;
}

export interface Session {
  readonly accessToken: string;
  readonly user: SessionUser;
}

export interface AuthClient {
  /** Current session (after any OAuth code in the URL has been exchanged), or null. */
  getSession(): Promise<Session | null>;
  /** Fresh access token for the Bearer header; refreshes when close to expiry. */
  accessToken(): Promise<string | null>;
  /** Called on sign-in, sign-out and token refresh. Returns an unsubscribe function. */
  onChange(cb: (s: Session | null) => void): () => void;
  /** Starts Google sign-in. Leaves the page (redirect); resolves only if it could not. */
  signInWithGoogle(redirectTo: string): Promise<void>;
  signOut(): Promise<void>;
}
