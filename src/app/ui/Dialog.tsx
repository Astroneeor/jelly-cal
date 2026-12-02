/** Modal dialog: focus moves in and is trapped, Escape closes, focus returns to where it was. On phones it is a sheet.
 * With an `anchor` on wide screens it opens beside the clicked thing like a popover. */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { IClose } from '../../design/icons';
import type { Anchor } from '../store';

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Dialog({ title, onClose, children, anchor = null, wide = false, labelHidden = false, testId, initialFocus }: {
  title: string; onClose: () => void; children: React.ReactNode; anchor?: Anchor; wide?: boolean; labelHidden?: boolean; testId?: string; initialFocus?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  const [pos, setPos] = useState<React.CSSProperties | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const el = ref.current;
    const first = (initialFocus ? el?.querySelector<HTMLElement>(initialFocus) : null) ?? el?.querySelector<HTMLElement>('[data-autofocus]') ?? el?.querySelector<HTMLElement>(FOCUSABLE);
    first?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.querySelector('[data-timelist-open]')) return;
        e.stopPropagation();
        onCloseRef.current();
      } else if (e.key === 'Tab' && el) {
        const f = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.offsetParent !== null);
        if (!f.length) return;
        const a = f[0]!;
        const b = f[f.length - 1]!;
        if (e.shiftKey && document.activeElement === a) { e.preventDefault(); b.focus(); } else if (!e.shiftKey && document.activeElement === b) { e.preventDefault(); a.focus(); }
      }
    };
    window.addEventListener('keydown', key, true);
    return () => { window.removeEventListener('keydown', key, true); before?.focus?.({ preventScroll: true }); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // anchored placement on wide screens
  useLayoutEffect(() => {
    if (!anchor || window.innerWidth < 700 || !ref.current) { setPos(null); return; }
    const el = ref.current;
    const r = { width: el.offsetWidth, height: el.offsetHeight };
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const gap = 12;
    let left = anchor.right + gap;
    if (left + r.width > vw - 12) left = anchor.left - gap - r.width;
    if (left < 12) left = Math.max(12, Math.min(vw - r.width - 12, (anchor.left + anchor.right) / 2 - r.width / 2));
    const top = Math.max(12, Math.min(vh - r.height - 12, anchor.top - 20));
    setPos({ position: 'fixed', left, top, margin: 0 });
  }, [anchor]);

  return createPortal(
    <div className={`scrim sheet-on-phone ${anchor ? 'anchored' : ''}`} onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }} data-testid={testId ? `${testId}-scrim` : undefined}>
      <div ref={ref} className={`dialog ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={id} style={pos ?? undefined} data-testid={testId}>
        <h2 id={id} className={labelHidden ? 'sr-only' : ''}>{title}</h2>
        <button type="button" className="icon-btn icon-btn-sm dialog-close" onClick={onClose} aria-label="Close"><IClose /></button>
        {children}
      </div>
    </div>,
    document.body,
  );
}
