/** Header and footer shared by the public pages. */
import { useEffect, useState } from 'react';
import type { ThemePref } from '../api/types';
import { IAuto, IMoon, ISun } from '../design/icons';
import { applyTheme, resolveTheme, storedTheme } from '../design/theme';
import { linkProps } from '../app/router';

export function Logo({ small = false }: { small?: boolean }) {
  return (
    <span className={`logo ${small ? 'small' : ''}`}>
      <svg viewBox="0 0 40 40" width={small ? 26 : 32} height={small ? 26 : 32} aria-hidden="true">
        <defs>
          <linearGradient id="lg-logo" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#b6a1ff" /><stop offset="1" stopColor="#ff9cc7" /></linearGradient>
        </defs>
        <path d="M7 15c0-5 3-8 8-8h10c5 0 8 3 8 8l1 13c0 4-3 6-7 6H13c-4 0-7-2-7-6Z" fill="url(#lg-logo)" />
        <path d="M11 14c.6-2.4 2.2-3.6 4.6-3.8" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" fill="none" opacity="0.9" />
        <circle cx="16" cy="21" r="1.9" fill="#2a1a5c" /><circle cx="24" cy="21" r="1.9" fill="#2a1a5c" />
        <path d="M17.5 25.5q2.5 2.2 5 0" stroke="#2a1a5c" strokeWidth="1.8" strokeLinecap="round" fill="none" />
      </svg>
      <span className="logo-word">Jellytime</span>
    </span>
  );
}

export function ThemeToggle({ value, onChange }: { value?: ThemePref; onChange?: (t: ThemePref) => void }) {
  const [local, setLocal] = useState<ThemePref>(() => value ?? storedTheme());
  useEffect(() => { if (value) setLocal(value); }, [value]);
  // One click always flips what you see; "system" stays available in Settings.
  const next: ThemePref = resolveTheme(local) === 'dark' ? 'light' : 'dark';
  const label = { system: 'Theme: follows your system', light: 'Theme: light', dark: 'Theme: dark' }[local];
  return (
    <button
      type="button" className="icon-btn" aria-label={`${label}. Switch to ${next}.`} title={label} data-testid="theme-toggle"
      onClick={() => { setLocal(next); if (onChange) onChange(next); else applyTheme(next); }}
    >
      {local === 'system' ? <IAuto /> : local === 'light' ? <ISun /> : <IMoon />}
    </button>
  );
}

export function PublicHeader({ signedIn }: { signedIn: boolean }) {
  return (
    <header className="pub-head">
      <a className="pub-brand" {...linkProps('/?home')} aria-label="Jellytime home"><Logo /></a>
      <nav className="pub-nav" aria-label="Site">
        <ThemeToggle />
        {signedIn
          ? <a className="btn btn-sm" {...linkProps('/app')}>Open calendar</a>
          : <a className="btn btn-sm" {...linkProps('/signin')}>Sign in</a>}
      </nav>
    </header>
  );
}

export function PublicFooter() {
  return (
    <footer className="pub-foot">
      <Logo small />
      <nav aria-label="Legal">
        <a {...linkProps('/privacy')}>Privacy</a>
        <a {...linkProps('/terms')}>Terms</a>
        <a {...linkProps('/?home')}>Home</a>
      </nav>
      <p className="muted">Made with wobble. Not affiliated with Google.</p>
    </footer>
  );
}
