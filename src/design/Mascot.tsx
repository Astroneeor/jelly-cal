/**
 * "Wibble", Jellytime's mascot: a small gumdrop-shaped jelly cube with a curl on top, a lighter inner panel and glossy
 * highlights. Original artwork drawn for this app. Moods cover empty, loading, error and offline states.
 */
import { useId } from 'react';
import type { Hue } from './hues';

export type Mood = 'happy' | 'loading' | 'oops' | 'sleepy' | 'wink';

export function Mascot({ mood = 'happy', hue = 'mint', size = 96, label, className = '' }: { mood?: Mood; hue?: Hue; size?: number; label?: string; className?: string }) {
  const id = useId().replace(/:/g, '');
  const eyes = (() => {
    switch (mood) {
      case 'loading':
        return (<g fill="none" stroke="var(--h900)" strokeWidth="3.2" strokeLinecap="round"><path d="M44 62 q5 4 10 0" /><path d="M66 62 q5 4 10 0" /></g>);
      case 'sleepy':
        return (<g fill="none" stroke="var(--h900)" strokeWidth="3.2" strokeLinecap="round"><path d="M43 63 h11" /><path d="M66 63 h11" /></g>);
      case 'oops':
        return (
          <g>
            <ellipse className="m-eye" cx="49" cy="62" rx="4.2" ry="5.6" fill="var(--h900)" />
            <ellipse className="m-eye" cx="71" cy="62" rx="4.2" ry="5.6" fill="var(--h900)" />
            <g fill="none" stroke="var(--h900)" strokeWidth="2.6" strokeLinecap="round"><path d="M43 52 l9 3" /><path d="M77 52 l-9 3" /></g>
          </g>
        );
      case 'wink':
        return (
          <g>
            <ellipse className="m-eye" cx="49" cy="61" rx="4.2" ry="6" fill="var(--h900)" />
            <path d="M66 62 q5 -5 10 0" fill="none" stroke="var(--h900)" strokeWidth="3.2" strokeLinecap="round" />
          </g>
        );
      default:
        return (
          <g>
            <ellipse className="m-eye" cx="49" cy="61" rx="4.2" ry="6" fill="var(--h900)" />
            <ellipse className="m-eye" cx="71" cy="61" rx="4.2" ry="6" fill="var(--h900)" />
            <circle cx="50.6" cy="58.6" r="1.5" fill="#fff" />
            <circle cx="72.6" cy="58.6" r="1.5" fill="#fff" />
          </g>
        );
    }
  })();
  const mouth = mood === 'oops'
    ? <path d="M55 77 q5 -4 10 0" fill="none" stroke="var(--h900)" strokeWidth="3" strokeLinecap="round" />
    : mood === 'sleepy'
      ? <ellipse cx="60" cy="76" rx="3" ry="3.4" fill="var(--h900)" opacity="0.85" />
      : <path d="M54 73 q6 6 12 0" fill="none" stroke="var(--h900)" strokeWidth="3" strokeLinecap="round" />;
  return (
    <svg className={`mascot hue-${hue} ${mood === 'loading' ? 'bounce' : ''} ${className}`} width={size} height={size} viewBox="0 0 120 120" role={label ? 'img' : 'presentation'} aria-label={label} aria-hidden={label ? undefined : true}>
      <defs>
        <linearGradient id={`b${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--h200)" />
          <stop offset="1" stopColor="var(--h300)" />
        </linearGradient>
        <linearGradient id={`p${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity="0.55" />
          <stop offset="1" stopColor="#fff" stopOpacity="0.12" />
        </linearGradient>
      </defs>
      <ellipse className="m-shadow" cx="60" cy="110" rx="32" ry="4.5" fill="var(--h500)" opacity="0.22" />
      <g className="m-body">
        {/* curl on top */}
        <path d="M57 23 C53 13 59 6 67 7 C63 10 62 15 67 22 Z" fill="var(--h300)" stroke="var(--h500)" strokeWidth="2.4" strokeLinejoin="round" />
        {/* gumdrop body */}
        <path d="M24 42 C24 28 33 21 47 21 L73 21 C87 21 96 28 96 42 L99 86 C99.6 99 91 106 77 106 L43 106 C29 106 20.4 99 21 86 Z" fill={`url(#b${id})`} stroke="var(--h500)" strokeWidth="2.6" strokeLinejoin="round" />
        {/* lighter inner panel */}
        <path d="M35 44 C35 36 40 32 48 32 L72 32 C80 32 85 36 85 44 L87 82 C87 90 82 94 74 94 L46 94 C38 94 33 90 33 82 Z" fill={`url(#p${id})`} />
        {/* gloss */}
        <path d="M31 36 C33 29 39 26 46 26" fill="none" stroke="#fff" strokeWidth="4.5" strokeLinecap="round" opacity="0.9" />
        <circle cx="86" cy="34" r="3.4" fill="#fff" opacity="0.85" />
        <circle cx="91" cy="41" r="1.8" fill="#fff" opacity="0.7" />
        <circle cx="30" cy="92" r="2.2" fill="#fff" opacity="0.5" />
        <path d="M88 88 C90 82 90 76 89 70" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" opacity="0.55" />
        {/* cheeks */}
        <ellipse cx="40" cy="72" rx="5.5" ry="3.4" fill="var(--pink-300)" opacity="0.65" />
        <ellipse cx="80" cy="72" rx="5.5" ry="3.4" fill="var(--pink-300)" opacity="0.65" />
        {eyes}
        {mouth}
      </g>
    </svg>
  );
}

/** A centred state card: mascot, a title and a line of help, plus optional actions. */
export function StateCard({ mood, hue, title, children, actions, compact = false }: { mood: Mood; hue?: Hue; title: string; children?: React.ReactNode; actions?: React.ReactNode; compact?: boolean }) {
  return (
    <div className={`state-card ${compact ? 'compact' : ''}`} role={mood === 'oops' ? 'alert' : 'status'}>
      <Mascot mood={mood} hue={hue ?? 'mint'} size={compact ? 64 : 104} />
      <h3>{title}</h3>
      {children ? <p className="muted">{children}</p> : null}
      {actions ? <div className="state-actions">{actions}</div> : null}
    </div>
  );
}
