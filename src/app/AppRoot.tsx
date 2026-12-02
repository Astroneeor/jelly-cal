/** Signed-in app: the store, the first-run redirect, the shell with all views, dialogs and keyboard shortcuts. */
import { useEffect, useRef, useState } from 'react';
import type { Services } from '../api/index';
import type { Session } from '../auth/types';
import { StateCard } from '../design/Mascot';
import { IRefresh } from '../design/icons';
import type { JellyItem } from './logic';
import { navigate, type Route } from './router';
import { useStore, type Store } from './store';
import { AgendaView } from './ui/AgendaView';
import { Banners, TabBar, Toasts, TopBar } from './ui/Chrome';
import { Connect, SKIP_KEY } from './ui/Connect';
import { Dialog } from './ui/Dialog';
import { ConflictDialog, EventEditor, HelpDialog, JellyEditor, ScopeDialog } from './ui/Editors';
import { JellyDragProvider } from './ui/jellyDrag';
import { MonthView } from './ui/MonthView';
import { Settings } from './ui/Settings';
import { CalendarPicker, Rail, Sidebar } from './ui/Sidebar';
import { JellyPressBridge, TimeGrid } from './ui/TimeGrid';
import { Tray } from './ui/Tray';

function useWidth(): number {
  const [w, setW] = useState(() => window.innerWidth);
  useEffect(() => { const on = () => setW(window.innerWidth); window.addEventListener('resize', on); return () => window.removeEventListener('resize', on); }, []);
  return w;
}
const layoutOf = (w: number): 'phone' | 'tablet' | 'desktop' => (w <= 640 ? 'phone' : w < 1200 ? 'tablet' : 'desktop');

export function AppRoot({ services, session, route }: { services: Services; session: Session; route: Route }) {
  const width = useWidth();
  const store = useStore(services, session, width);

  // first run: not connected yet -> the connect step (unless skipped this session)
  useEffect(() => {
    if (store.phase !== 'ready' || store.offline || route !== '/app' || !store.me) return;
    let skipped = false;
    try { skipped = sessionStorage.getItem(SKIP_KEY) === '1'; } catch { /* ignore */ }
    if (!store.me.google.connected && store.me.google.status === 'none' && !skipped) navigate('/connect', { replace: true });
  }, [store.phase, store.me, route, store.offline]);

  // Back from Google's consent screen: <returnTo>?google=connected or /settings?google=error&reason=...
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const g = q.get('google');
    if (!g) return;
    if (g === 'connected') store.toast('Google connected. Your calendars and tasks are syncing.');
    else store.toast(GOOGLE_ERRORS[q.get('reason') ?? ''] ?? GOOGLE_ERRORS.google!, 'error');
    q.delete('google'); q.delete('reason'); q.delete('mock-google');
    const rest = q.toString();
    navigate(`${window.location.pathname}${rest ? `?${rest}` : ''}`, { replace: true });
    if (g === 'connected') void store.reload();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (route === '/connect') return <><Connect store={store} /><Toasts store={store} /></>;
  return <Shell store={store} route={route} width={width} />;
}

export const GOOGLE_ERRORS: Readonly<Record<string, string>> = {
  denied: 'Google access was not allowed, so nothing was connected. You can try again any time.',
  expired: 'The connect step took too long and expired. Please start it again.',
  browser: 'The connect step finished in a different browser or tab. Start it again from here.',
  upstream: 'Google did not answer while connecting. Try again in a moment.',
  invalid: 'The reply from Google was not valid. Please try again.',
  google: 'Google reported a problem while connecting. Please try again.',
};

function Shell({ store, route, width }: { store: Store; route: Route; width: number }) {
  const layout = layoutOf(width);
  const [sidebar, setSidebar] = useState(() => window.innerWidth >= 1000);
  const [tray, setTray] = useState(() => window.innerWidth >= 1200);
  const [sheet, setSheet] = useState<'jelly' | 'lists' | null>(null);
  const [help, setHelp] = useState(false);
  const [jellyEd, setJellyEd] = useState<{ item: JellyItem; rect: DOMRect | null } | null>(null);
  const openJelly = (item: JellyItem, rect: DOMRect | null) => setJellyEd({ item, rect });
  const isSettings = route === '/settings';

  // keyboard shortcuts (v1 set)
  const latest = useRef({ store, layout });
  latest.current = { store, layout };
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const s = latest.current.store;
      const t = e.target as HTMLElement | null;
      if (t && (t.closest('input, textarea, select, [contenteditable="true"]') || document.querySelector('.scrim'))) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); void s.undo(); return; }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key;
      const map: Record<string, () => void> = {
        t: s.goToday, T: s.goToday,
        d: () => s.setView('day'), w: () => s.setView(window.innerWidth < 900 ? '3day' : 'week'), m: () => s.setView('month'), a: () => s.setView('agenda'), x: () => s.setView('3day'),
        ArrowLeft: () => s.go(-1), ArrowRight: () => s.go(1), j: () => s.go(1), k: () => s.go(-1),
        c: () => s.openNew(s.newDraftAt(s.view === 'day' || s.view === '3day' ? s.date : s.dates.includes(s.today) ? s.today : s.dates[0]!, Math.min(22 * 60, (new Date().getHours() + 1) * 60))),
        g: () => s.setPrefs({ jelly: !s.prefs.jelly }),
        '[': () => setSidebar((v) => !v), ']': () => setTray((v) => !v),
        '?': () => setHelp(true),
      };
      const fn = map[k];
      if (fn) { e.preventDefault(); fn(); }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);

  // phone: swipe left/right on the grid changes days
  const swipe = useRef<{ x: number; y: number; t: number } | null>(null);
  const onTouchStart = (e: React.TouchEvent) => { if (layout !== 'phone' || e.touches.length !== 1 || document.body.classList.contains('is-dragging')) return; swipe.current = { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY, t: Date.now() }; };
  const onTouchEnd = (e: React.TouchEvent) => {
    const s = swipe.current;
    swipe.current = null;
    if (!s || document.body.classList.contains('is-dragging')) return;
    const dx = e.changedTouches[0]!.clientX - s.x;
    const dy = e.changedTouches[0]!.clientY - s.y;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.6 && Date.now() - s.t < 600) store.go(dx < 0 ? 1 : -1);
  };

  const view = store.view;
  const body = (() => {
    if (store.phase === 'loading') return <GridSkeleton n={view === 'day' ? 1 : view === '3day' ? 3 : 7} />;
    if (store.phase === 'error') {
      const f = store.fatal;
      return (
        <div className="center-fill">
          <StateCard mood={f === 'offline' ? 'sleepy' : 'oops'} hue="peach" title={f === 'offline' ? 'You are offline' : f === 'rate_limited' ? 'Slow down a little' : 'Jellytime could not load'} actions={<button type="button" className="btn btn-primary" onClick={() => void store.reload()}><IRefresh /> Try again</button>}>
            {f === 'offline' ? 'And there is no saved copy on this device yet. Connect to the internet and try again.' : f === 'rate_limited' ? 'Too many requests in a short time. Wait a few seconds.' : 'The server did not answer as expected. It is probably a hiccup.'}
          </StateCard>
        </div>
      );
    }
    const k = `${view}:${store.dates[0]}`;
    const dir = store.navDir === 1 ? 'from-right' : store.navDir === -1 ? 'from-left' : '';
    return (
      <div key={k} className={`view-wrap liquid-in ${dir}`} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
        {view === 'month' ? <MonthView store={store} /> : view === 'agenda' ? <AgendaView store={store} onJellyOpen={openJelly} /> : <TimeGrid store={store} onJellyOpen={openJelly} />}
        {store.phase === 'ready' && store.me?.google.connected && store.occurrences.length === 0 && !store.eventsLoading && view !== 'agenda' ? (
          <div className="empty-float glass"><StateCard compact mood="sleepy" title="A blank page">No events here. Drag on the grid or press C to add one.</StateCard></div>
        ) : null}
      </div>
    );
  })();

  const showTrayPanel = !isSettings && tray && layout === 'desktop';
  const cls = ['shell', layout, sidebar ? 'side-open' : 'side-closed', showTrayPanel ? 'tray-open' : ''].join(' ');

  return (
    <JellyDragProvider disabled={store.readOnly} onDrop={(item, t) => {
      if (t.kind === 'col') void store.placeItem(item, t.date, t.min);
      else if (t.kind === 'cell') void store.placeItem(item, t.date, null);
      else void store.placeItem(item, null, null);
    }}>
      <JellyPressBridge />
      <a className="skip-link" href="#main">Skip to calendar</a>
      <div className={cls}>
        {layout !== 'phone' ? (sidebar ? <Sidebar store={store} /> : <Rail store={store} onExpand={() => setSidebar(true)} onLists={() => setSheet('lists')} onJelly={() => (layout === 'desktop' ? setTray((v) => !v) : setSheet(sheet === 'jelly' ? null : 'jelly'))} />) : null}
        <main id="main" className="main glass-main" tabIndex={-1}>
          {isSettings ? (
            <div className="settings-scroll">
              {layout !== 'phone' ? <button type="button" className="btn btn-sm btn-ghost back-btn" onClick={() => navigate('/app')}>← Back to calendar</button> : null}
              <Settings store={store} />
            </div>
          ) : (
            <>
              <TopBar store={store} layout={layout} onToggleSidebar={() => setSidebar((v) => !v)} onToggleTray={() => (layout === 'desktop' ? setTray((v) => !v) : setSheet(sheet === 'jelly' ? null : 'jelly'))} trayOpen={layout === 'desktop' ? tray : sheet === 'jelly'} />
              <Banners store={store} />
              <div className="view-host">{body}</div>
            </>
          )}
        </main>
        {showTrayPanel ? <Tray store={store} onOpen={openJelly} /> : null}
      </div>
      {layout === 'phone' ? <TabBar store={store} active={isSettings ? 'settings' : sheet === 'jelly' ? 'jelly' : sheet === 'lists' ? 'lists' : 'cal'} onJelly={() => { if (isSettings) navigate('/app'); setSheet(sheet === 'jelly' ? null : 'jelly'); }} onCalendars={() => setSheet(sheet === 'lists' ? null : 'lists')} /> : null}
      {sheet === 'jelly' && layout !== 'desktop' ? (
        <BottomSheet onClose={() => setSheet(null)} label="Jelly tray">
          <Tray store={store} onOpen={openJelly} onClose={() => setSheet(null)} sheet />
        </BottomSheet>
      ) : null}
      {sheet === 'lists' ? (
        <Dialog title="Calendars & task lists" onClose={() => setSheet(null)} testId="lists-sheet">
          <div className="sheet-picker"><CalendarPicker store={store} /></div>
        </Dialog>
      ) : null}
      {store.editor ? <EventEditor key={`${store.editor.mode}:${store.editor.occ?.key ?? 'new'}`} store={store} /> : null}
      {jellyEd ? <JellyEditor store={store} item={jellyEd.item} anchor={jellyEd.rect} onClose={() => setJellyEd(null)} /> : null}
      {store.scopeAsk ? <ScopeDialog ask={store.scopeAsk} /> : null}
      {store.conflict ? <ConflictDialog ask={store.conflict} store={store} /> : null}
      {help ? <HelpDialog onClose={() => setHelp(false)} /> : null}
      <Toasts store={store} />
    </JellyDragProvider>
  );
}

/** The jelly tray on phones and tablets: a sheet that leaves the calendar visible above it, so blocks can be dragged up onto a day. */
function BottomSheet({ children, onClose, label }: { children: React.ReactNode; onClose: () => void; label: string }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.scrim')) onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="bottom-sheet" role="dialog" aria-label={label}>
      <div className="sheet-grip" aria-hidden="true" />
      {children}
    </div>
  );
}

function GridSkeleton({ n }: { n: number }) {
  const blocks = [[1, 2.2, 1.2], [0, 4, 1.6], [2, 1, 0.8], [1, 6, 2], [3, 3.2, 1], [4, 5.4, 1.4], [5, 2, 1.8], [6, 4.4, 1.1]];
  return (
    <div className="skeleton-grid" role="status" aria-label="Loading your calendar" style={{ ['--n' as string]: n }}>
      <div className="skg-head">{Array.from({ length: n }, (_, i) => <div key={i} className="skel skg-day" />)}</div>
      <div className="skg-body">
        {Array.from({ length: n }, (_, c) => (
          <div key={c} className="skg-col">
            {blocks.filter((b) => b[0]! % n === c).map((b, i) => <div key={i} className="skel skg-ev" style={{ top: `${b[1]! * 52}px`, height: `${b[2]! * 52}px` }} />)}
          </div>
        ))}
      </div>
    </div>
  );
}
