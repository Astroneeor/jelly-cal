import { useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

interface Anchor { left: number; top: number; right: number; bottom: number }

/** Floating card beside an anchor rectangle on wide screens; a bottom sheet on phones (CSS). */
export function Popover({ anchor, onClose, label, children }: { anchor: Anchor | null; onClose: () => void; label: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const focused = useRef(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const a = anchor ?? { left: vw / 2, right: vw / 2, top: vh / 2 - h / 2, bottom: vh / 2 };
    const gap = 10;
    let left = a.right + gap;
    if (left + w > vw - 12) left = a.left - gap - w;
    if (left < 12) left = Math.min(Math.max(12, (a.left + a.right) / 2 - w / 2), vw - w - 12);
    let top = a.top - 8;
    top = Math.min(Math.max(12, top), vh - h - 12);
    setPos({ left, top });
  }, [anchor, children]);
  // Once positioned (it is hidden until then, and a hidden element cannot take focus): put the cursor in the field
  // marked data-autofocus with its text selected, or on the card itself so Delete and Esc act on what is open.
  useLayoutEffect(() => {
    if (!pos || focused.current) return;
    focused.current = true;
    const el = ref.current;
    if (!el) return;
    const field = el.querySelector<HTMLInputElement>('[data-autofocus]');
    (field ?? el).focus({ preventScroll: true });
    field?.select();
  }, [pos]);
  return (
    <>
      <div className="scrim" onPointerDown={onClose} />
      <div className="popover" role="dialog" aria-label={label} ref={ref} tabIndex={-1} style={pos ? { left: pos.left, top: pos.top } : { visibility: 'hidden' }}>
        {children}
      </div>
    </>
  );
}
