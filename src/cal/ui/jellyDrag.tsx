/**
 * Pointer drag for jelly blocks, shared by the grid (move a block to another time or day) and the Unscheduled
 * tray (drop a block that found no room). Dropping on a day column pins the block at the snapped time.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { durationLabel, minLabel } from '../dates';
import { HOUR_H } from './TimeGrid';
import type { CalApi } from '../useCalendar';

const PPM = HOUR_H / 60;
const STEP = 15;

export interface JellyDragSpec {
  readonly id: string;
  readonly title: string;
  readonly durationMin: number;
  /** Minutes from the top of the block to where the pointer grabbed it. */
  readonly offsetMin: number;
  /** Pressed and released without dragging. */
  readonly onClick?: () => void;
}
interface Live { x: number; y: number; target: { date: string; startMin: number; rect: DOMRect } | null }

export interface JellyDnd {
  begin: (e: React.PointerEvent, spec: JellyDragSpec) => void;
  /** Id of the block being dragged, if any. */
  dragId: string | null;
}

function hit(x: number, y: number, spec: JellyDragSpec): Live['target'] {
  const col = document.elementFromPoint(x, y)?.closest<HTMLElement>('.tg-col');
  if (!col?.dataset.date) return null;
  const rect = col.getBoundingClientRect();
  const raw = (y - rect.top) / PPM - spec.offsetMin;
  const startMin = Math.max(0, Math.min(1440 - spec.durationMin, Math.round(raw / STEP) * STEP));
  return { date: col.dataset.date, startMin, rect };
}

export function useJellyDrag(api: CalApi): JellyDnd & { ghost: React.ReactNode } {
  const [live, setLive] = useState<Live | null>(null);
  const [spec, setSpec] = useState<JellyDragSpec | null>(null);
  const pending = useRef<{ id: number; x: number; y: number; started: boolean; touch: boolean; timer: number | null; spec: JellyDragSpec } | null>(null);
  const apiRef = useRef(api);
  apiRef.current = api;
  const fns = useRef({ move: (_e: PointerEvent) => {}, up: (_e: PointerEvent) => {}, key: (_e: KeyboardEvent) => {}, touch: (_e: Event) => {} });
  const stable = useRef({
    move: (e: PointerEvent) => fns.current.move(e),
    up: (e: PointerEvent) => fns.current.up(e),
    key: (e: KeyboardEvent) => fns.current.key(e),
    touch: (e: Event) => fns.current.touch(e),
  });

  const stop = useCallback(() => {
    const s = stable.current;
    window.removeEventListener('pointermove', s.move);
    window.removeEventListener('pointerup', s.up);
    window.removeEventListener('pointercancel', s.up);
    window.removeEventListener('keydown', s.key, true);
    window.removeEventListener('touchmove', s.touch);
    if (pending.current?.timer) window.clearTimeout(pending.current.timer);
    pending.current = null;
    setLive(null);
    setSpec(null);
  }, []);
  useEffect(() => stop, [stop]);

  const start = (p: NonNullable<typeof pending.current>) => { p.started = true; setSpec(p.spec); setLive({ x: p.x, y: p.y, target: hit(p.x, p.y, p.spec) }); };
  fns.current.move = (e) => {
    const p = pending.current;
    if (!p || e.pointerId !== p.id) return;
    if (!p.started) {
      const dist = Math.hypot(e.clientX - p.x, e.clientY - p.y);
      if (p.touch) { if (dist > 8) stop(); return; }
      if (dist < 5) return;
      start(p);
    }
    setLive({ x: e.clientX, y: e.clientY, target: hit(e.clientX, e.clientY, p.spec) });
  };
  fns.current.up = (e) => {
    const p = pending.current;
    if (!p || e.pointerId !== p.id) return;
    const wasStarted = p.started;
    const target = wasStarted && e.type !== 'pointercancel' ? hit(e.clientX, e.clientY, p.spec) : null;
    const s = p.spec;
    stop();
    if (e.type === 'pointercancel') return;
    if (!wasStarted) s.onClick?.();
    else if (target) apiRef.current.pinJelly(s.id, target.date, target.startMin);
  };
  fns.current.key = (e) => { if (e.key === 'Escape' && pending.current) { e.stopPropagation(); stop(); } };
  fns.current.touch = (e) => { if (pending.current?.started && e.cancelable) e.preventDefault(); };

  const begin = useCallback((e: React.PointerEvent, s: JellyDragSpec) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.stopPropagation();
    if (pending.current) stop();
    const touch = e.pointerType === 'touch';
    const p = { id: e.pointerId, x: e.clientX, y: e.clientY, started: false, touch, timer: null as number | null, spec: s };
    pending.current = p;
    if (touch) p.timer = window.setTimeout(() => { if (pending.current === p) { start(p); navigator.vibrate?.(8); } }, 380);
    const f = stable.current;
    window.addEventListener('pointermove', f.move);
    window.addEventListener('pointerup', f.up);
    window.addEventListener('pointercancel', f.up);
    window.addEventListener('keydown', f.key, true);
    window.addEventListener('touchmove', f.touch, { passive: false });
  }, [stop]); // eslint-disable-line react-hooks/exhaustive-deps

  let ghost: React.ReactNode = null;
  if (live && spec) {
    const t = live.target;
    const style: CSSProperties = t
      ? { left: t.rect.left + 4, width: t.rect.width - 10, top: t.rect.top + t.startMin * PPM, height: spec.durationMin * PPM }
      : { left: live.x + 12, top: live.y + 12, minWidth: 120, height: 34 };
    ghost = (
      <div className={`jelly jelly-ghost${t ? '' : ' is-free'}`} style={style} aria-hidden="true" data-testid="jelly-ghost">
        <span className="jelly-title">{spec.title}</span>
        <span className="jelly-meta">{t ? `${minLabel(t.startMin, api.prefs.hour12)} · ${durationLabel(spec.durationMin)} · pins here` : 'Drop on a day to pin'}</span>
      </div>
    );
  }
  return { begin, dragId: spec?.id ?? null, ghost };
}
