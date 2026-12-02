/**
 * Dragging jelly blocks: from the tray, between days, back to the tray. Pointer based (works with touch after a long
 * press), with a floating ghost that squashes and stretches with the pointer's speed. Drop targets are found with
 * elementFromPoint: day columns of the time grid ([data-col-date]), month cells ([data-cell-date]) and the tray
 * ([data-drop="tray"]).
 */
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { durationLabel } from '../../cal/dates';
import { DragSquash, squash } from '../../design/spring';
import { jellyHues } from '../../design/hues';
import type { JellyItem } from '../logic';

export type JellyDropTarget = { kind: 'col'; date: string; min: number } | { kind: 'cell'; date: string } | { kind: 'tray' } | null;

interface DragState { item: JellyItem; target: JellyDropTarget }
interface Ctx {
  drag: DragState | null;
  /** Call from onPointerDown of a draggable jelly item. */
  press: (e: React.PointerEvent, item: JellyItem, opts?: { onClick?: () => void }) => void;
  /** Lets the grid compute minutes from a y coordinate. */
  setColMetrics: (fn: ((el: HTMLElement, clientY: number) => number) | null) => void;
}

const JellyDragCtx = createContext<Ctx | null>(null);
export const useJellyDrag = (): Ctx => {
  const c = useContext(JellyDragCtx);
  if (!c) throw new Error('JellyDragProvider missing');
  return c;
};

export const jellyStyle = (key: string): React.CSSProperties => {
  const [a, b] = jellyHues(key);
  // fills are theme-aware tints (AA-checked with --ev-ink); the bead and the border use the saturated hues
  return {
    ['--ja' as string]: `var(--${a}-jelly)`, ['--jb' as string]: `var(--${b}-jelly)`, ['--jbar' as string]: `var(--${a}-bar)`,
    ['--jdot-a' as string]: `var(--${a}-300)`, ['--jdot-b' as string]: `var(--${b}-300)`, ['--jga' as string]: `var(--${a}-300)`, ['--jgb' as string]: `var(--${b}-300)`,
  };
};

export function JellyDragProvider({ children, onDrop, disabled }: { children: React.ReactNode; onDrop: (item: JellyItem, target: Exclude<JellyDropTarget, null>) => void; disabled: boolean }) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const onDropRef = useRef(onDrop);
  onDropRef.current = onDrop;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  // All gesture handlers are created once, so the same function objects are added and removed as listeners.
  const engine = useState(() => {
    let sq: DragSquash | null = null;
    let metrics: ((el: HTMLElement, clientY: number) => number) | null = null;
    let g: { id: number; x: number; y: number; started: boolean; touch: boolean; timer: number | null; item: JellyItem; onClick?: () => void; lx: number; ly: number; lt: number; target: JellyDropTarget; w: number } | null = null;

    const hit = (x: number, y: number): JellyDropTarget => {
      const el = document.elementFromPoint(x, y) as HTMLElement | null;
      if (!el) return null;
      const col = el.closest<HTMLElement>('[data-col-date]');
      if (col && metrics) return { kind: 'col', date: col.dataset.colDate!, min: metrics(col, y) };
      const cell = el.closest<HTMLElement>('[data-cell-date]');
      if (cell) return { kind: 'cell', date: cell.dataset.cellDate! };
      if (el.closest('[data-drop="tray"]')) return { kind: 'tray' };
      return null;
    };
    const place = (x: number, y: number) => {
      const el = ghost.current;
      if (el && g) el.style.translate = `${x - g.w / 2}px ${y - 18}px`;
    };
    const cleanup = () => {
      if (g?.timer) window.clearTimeout(g.timer);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('touchmove', blockTouch);
      sq?.stop();
      sq = null;
      g = null;
      document.body.classList.remove('is-dragging');
      setDrag(null);
    };
    const begin = () => {
      if (!g) return;
      g.started = true;
      document.body.classList.add('is-dragging');
      setDrag({ item: g.item, target: null });
      navigator.vibrate?.(8);
    };
    function blockTouch(e: Event) { if (g?.started && e.cancelable) e.preventDefault(); }
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape' && g) { e.stopPropagation(); cleanup(); } }
    function onMove(e: PointerEvent) {
      const p = g;
      if (!p || e.pointerId !== p.id) return;
      if (!p.started) {
        const d = Math.hypot(e.clientX - p.x, e.clientY - p.y);
        if (p.touch) { if (d > 10) cleanup(); return; }
        if (d < 5) return;
        begin();
      }
      const now = performance.now();
      const dt = Math.max(1, now - p.lt);
      if (!sq && ghost.current) sq = new DragSquash(ghost.current);
      sq?.move((e.clientX - p.lx) / dt, (e.clientY - p.ly) / dt);
      p.lx = e.clientX; p.ly = e.clientY; p.lt = now;
      place(e.clientX, e.clientY);
      const t = hit(e.clientX, e.clientY);
      if (JSON.stringify(t) !== JSON.stringify(p.target)) { p.target = t; setDrag({ item: p.item, target: t }); }
    }
    function onUp(e: PointerEvent) {
      const p = g;
      if (!p || e.pointerId !== p.id) return;
      if (!p.started) {
        const click = p.onClick;
        cleanup();
        if (e.type === 'pointerup') click?.();
        return;
      }
      const t = e.type === 'pointerup' ? hit(e.clientX, e.clientY) : null;
      const item = p.item;
      cleanup();
      if (t) {
        onDropRef.current(item, t);
        // land with a boing once the block has rendered in its new place
        requestAnimationFrame(() => requestAnimationFrame(() => {
          const el = document.querySelector<HTMLElement>(`[data-jelly-key="${CSS.escape(item.key)}"]`);
          if (el) squash(el, 0.12, 'bottom');
        }));
      }
    }
    const press = (e: React.PointerEvent, item: JellyItem, opts: { onClick?: () => void } = {}) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.stopPropagation();
      if (g) cleanup();
      const touch = e.pointerType === 'touch';
      const w = Math.min(220, Math.max(140, (e.currentTarget as HTMLElement).getBoundingClientRect().width));
      const p = { id: e.pointerId, x: e.clientX, y: e.clientY, started: false, touch, timer: null as number | null, item, lx: e.clientX, ly: e.clientY, lt: performance.now(), target: null as JellyDropTarget, w, ...(opts.onClick ? { onClick: opts.onClick } : {}) };
      g = p;
      const canDrag = !disabledRef.current;
      if (touch && canDrag) p.timer = window.setTimeout(() => { if (g === p) { begin(); requestAnimationFrame(() => place(p.x, p.y)); } }, 380);
      if (!canDrag) { p.touch = true; }
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
      window.addEventListener('keydown', onKey, true);
      window.addEventListener('touchmove', blockTouch, { passive: false });
    };
    const setColMetrics = (fn: ((el: HTMLElement, clientY: number) => number) | null) => { metrics = fn; };
    const ghostWidth = () => g?.w ?? 180;
    const replace = () => { if (g) place(g.lx, g.ly); };
    return { press, setColMetrics, cleanup, ghostWidth, replace };
  })[0];

  // put the ghost under the pointer as soon as it mounts
  useEffect(() => { if (drag) engine.replace(); }, [drag !== null]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => engine.cleanup, [engine]);

  const value = useMemo(() => ({ drag, press: engine.press, setColMetrics: engine.setColMetrics }), [drag, engine]);

  return (
    <JellyDragCtx.Provider value={value}>
      {children}
      {drag && createPortal(
        <div className="jelly-ghost-wrap" aria-hidden="true">
          <div ref={ghost} className="jb dragging jelly-ghost" style={{ ...jellyStyle(drag.item.key), width: engine.ghostWidth() }}>
            <span className="jb-bead" />
            <span className="jb-title">{drag.item.title}</span>
            <span className="jb-dur">{durationLabel(drag.item.durationMin)}</span>
          </div>
        </div>,
        document.body,
      )}
    </JellyDragCtx.Provider>
  );
}
