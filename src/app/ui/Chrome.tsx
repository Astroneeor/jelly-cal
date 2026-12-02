/** Top bar, phone tab bar, banners and toasts. */
import { useLayoutEffect, useRef, useState } from 'react';
import type { ViewKind } from '../../api/types';
import { timeLabel } from '../../cal/dates';
import { IAlert, ICal, IChevL, IChevR, ICloudOff, IGear, IJelly, ILayers, IPlus, IRefresh, ISidebar, IUndo } from '../../design/icons';
import { titleFor, type SyncProblem } from '../logic';
import { linkProps } from '../router';
import type { Store } from '../store';
import { ThemeToggle } from '../../pages/PublicChrome';

export function Segmented<T extends string>({ value, options, onChange, label, className = '' }: { value: T; options: readonly { v: T; label: string; short?: string; title?: string }[]; onChange: (v: T) => void; label: string; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pill, setPill] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current?.querySelector<HTMLElement>('[aria-checked="true"]');
    if (el) setPill({ left: el.offsetLeft, width: el.offsetWidth });
  }, [value, options.length]);
  return (
    <div className={`seg ${className}`} role="radiogroup" aria-label={label} ref={ref}>
      {pill ? <span className="seg-pill" style={{ left: pill.left, width: pill.width }} aria-hidden="true" /> : null}
      {options.map((o) => (
        <button key={o.v} type="button" role="radio" aria-checked={o.v === value} onClick={() => onChange(o.v)} title={o.title} data-view={o.v}>
          {o.short ? <><span className="seg-long">{o.label}</span><span className="seg-short" aria-hidden="true">{o.short}</span></> : o.label}
        </button>
      ))}
    </div>
  );
}

export const VIEW_OPTS: readonly { v: ViewKind; label: string; short: string; title: string }[] = [
  { v: 'day', label: 'Day', short: 'D', title: 'Day (D)' },
  { v: '3day', label: '3 days', short: '3', title: '3 days (X)' },
  { v: 'week', label: 'Week', short: 'W', title: 'Week (W)' },
  { v: 'month', label: 'Month', short: 'M', title: 'Month (M)' },
  { v: 'agenda', label: 'Agenda', short: 'A', title: 'Agenda (A)' },
];

export function TopBar({ store, layout, onToggleSidebar, onToggleTray, trayOpen }: { store: Store; layout: 'phone' | 'tablet' | 'desktop'; onToggleSidebar: () => void; onToggleTray: () => void; trayOpen: boolean }) {
  const t = titleFor(store.view, store.date, store.prefs.weekStart);
  const views = typeof window !== 'undefined' && window.innerWidth < 900 ? VIEW_OPTS.filter((o) => o.v !== 'week') : VIEW_OPTS;
  return (
    <header className="topbar">
      {layout !== 'phone' ? <button type="button" className="icon-btn" onClick={onToggleSidebar} aria-label="Show or hide the sidebar ([)" title="Sidebar ( [ )"><ISidebar /></button> : null}
      <h1 className="tb-title" aria-live="polite">
        <span className="tb-main">{t.main}</span> <span className="tb-sub">{t.sub}</span>
      </h1>
      <div className="tb-nav">
        <button type="button" className="icon-btn" onClick={() => store.go(-1)} aria-label="Previous (←)"><IChevL /></button>
        <button type="button" className="btn btn-sm tb-today" onClick={store.goToday}>Today</button>
        <button type="button" className="icon-btn" onClick={() => store.go(1)} aria-label="Next (→)"><IChevR /></button>
      </div>
      <span className="tb-grow" />
      <SyncDot store={store} />
      <Segmented className="tb-views" value={store.view} options={views} onChange={store.setView} label="View" />
      {layout !== 'phone' ? (
        <>
          <button type="button" className="icon-btn" aria-pressed={store.prefs.jelly} onClick={() => store.setPrefs({ jelly: !store.prefs.jelly })} aria-label="Show jelly blocks on the calendar (G)" title="Jelly layer (G)"><ILayers /></button>
          <button type="button" className="icon-btn" aria-pressed={trayOpen} onClick={onToggleTray} aria-label="Jelly tray ( ] )" title="Jelly tray ( ] )" data-testid="tray-toggle"><IJelly /></button>
          <ThemeToggle value={store.prefs.theme} onChange={(th) => store.setPrefs({ theme: th })} />
          <button type="button" className="btn btn-primary tb-new" onClick={() => store.openNew(store.newDraftAt(store.view === 'day' || store.view === '3day' ? store.date : store.dates.includes(store.today) ? store.today : store.dates[0]!, nextSlot()))} disabled={store.readOnly} data-testid="new-event"><IPlus /> <span>New</span></button>
        </>
      ) : null}
    </header>
  );
}

const nextSlot = (): number => { const d = new Date(); return Math.min(22 * 60, (d.getHours() + 1) * 60); };

function SyncDot({ store }: { store: Store }) {
  const state = store.offline ? 'offline' : store.syncProblem ? 'error' : store.eventsLoading ? 'syncing' : store.live ? 'live' : 'idle';
  const label = { offline: 'Offline', error: 'Sync problem: see the message above the calendar', syncing: 'Syncing with Google', live: 'Live: changes in Google appear within seconds', idle: 'Connected' }[state];
  return <span className={`sync-dot ${state}`} role="status" aria-label={label} title={label} />;
}

export function TabBar({ store, active, onJelly, onCalendars }: { store: Store; active: 'cal' | 'jelly' | 'lists' | 'settings'; onJelly: () => void; onCalendars: () => void }) {
  return (
    <nav className="tabbar" aria-label="Main">
      <a className={`tab ${active === 'cal' ? 'on' : ''}`} {...linkProps('/app')} aria-current={active === 'cal' ? 'page' : undefined}><ICal /><span>Calendar</span></a>
      <button type="button" className={`tab ${active === 'jelly' ? 'on' : ''}`} onClick={onJelly} data-testid="tab-jelly"><IJelly /><span>Jelly</span></button>
      <button type="button" className="tab-new" onClick={() => store.openNew(store.newDraftAt(store.date, nextSlot()))} aria-label="New event" disabled={store.readOnly}><IPlus /></button>
      <button type="button" className={`tab ${active === 'lists' ? 'on' : ''}`} onClick={onCalendars} data-testid="tab-calendars"><ILayers /><span>Calendars</span></button>
      <a className={`tab ${active === 'settings' ? 'on' : ''}`} {...linkProps('/settings')} aria-current={active === 'settings' ? 'page' : undefined}><IGear /><span>Settings</span></a>
    </nav>
  );
}

export function Banners({ store }: { store: Store }) {
  const out: React.ReactNode[] = [];
  if (store.offline) {
    out.push(
      <div key="off" className="banner" role="status" data-testid="offline-banner">
        <ICloudOff />
        <span className="grow">Offline. Showing what was loaded{store.offline.savedAt ? ` at ${timeLabel(store.offline.savedAt, store.zone, store.prefs.hour12)}` : ''}; read-only until you are back.</span>
        <button type="button" className="btn btn-sm" onClick={() => void store.reload()}><IRefresh /> Retry</button>
      </div>,
    );
  } else if (store.syncProblem) {
    out.push(<SyncProblemBanner key="sync" problem={store.syncProblem} retrying={store.retrying} onRetry={() => void store.retrySync()} onReconnect={() => void store.connectGoogle('/app')} />);
  } else if (store.phase === 'ready' && store.me && !store.me.google.connected) {
    out.push(
      <div key="nc" className="banner info" role="status">
        <ICal />
        <span className="grow">Connect Google Calendar & Tasks to see your events here. Your own jelly blocks work already.</span>
        <button type="button" className="btn btn-sm btn-primary" onClick={() => void store.connectGoogle('/app')}>Connect</button>
      </div>,
    );
  }
  return out.length ? <div className="banners">{out}</div> : null;
}

/** Google sync is broken: a reconnect is needed, or Google refused some or all calendars. Plain words, a way out. */
export function SyncProblemBanner({ problem, retrying = false, onRetry, onReconnect }: { problem: SyncProblem; retrying?: boolean; onRetry: () => void; onReconnect: () => void }) {
  const reconnect = problem.kind === 'reconnect';
  return (
    <div className="banner danger" role="alert" data-testid={reconnect ? 'reconnect-banner' : 'sync-error-banner'} data-kind={problem.kind}>
      <IAlert />
      <span className="grow"><b>{problem.title}</b><small>{problem.detail}</small></span>
      <span className="banner-actions">
        {reconnect ? (
          <button type="button" className="btn btn-sm btn-primary" onClick={onReconnect}>Reconnect</button>
        ) : (
          <>
            <button type="button" className="btn btn-sm" onClick={onRetry} disabled={retrying} data-testid="sync-retry"><IRefresh className={retrying ? 'spin' : ''} /> {retrying ? 'Retrying…' : 'Retry'}</button>
            <button type="button" className="btn btn-sm btn-ghost" onClick={onReconnect}>Reconnect Google</button>
          </>
        )}
      </span>
    </div>
  );
}

export function Toasts({ store }: { store: Store }) {
  return (
    <div className="toasts" aria-live="polite" aria-relevant="additions">
      {store.toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`} role={t.kind === 'error' ? 'alert' : 'status'}>
          <span className="grow">{t.text}</span>
          {t.action ? <button type="button" className="btn btn-sm" onClick={() => { t.action!.run(); store.dismissToast(t.id); }}><IUndo /> {t.action.label}</button> : null}
          <button type="button" className="icon-btn icon-btn-sm" onClick={() => store.dismissToast(t.id)} aria-label="Dismiss">×</button>
        </div>
      ))}
    </div>
  );
}
