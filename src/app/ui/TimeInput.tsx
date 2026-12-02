/** Time field that shows and accepts times in the app's 12/24 hour setting instead of the browser locale, with a 15 minute list. */
import { useEffect, useId, useRef, useState } from 'react';
import { hhmmToMin, minToHhmm, parseTimeText, timeText } from '../../cal/dates';

const SLOTS = Array.from({ length: 96 }, (_, i) => i * 15);

export function TimeInput({ value, onChange, hour12, label, disabled, up }: { value: string; onChange: (hhmm: string) => void; hour12: boolean; label: string; disabled?: boolean; /** Open the list above the field, so it does not cover a field below it. */ up?: boolean }) {
  const min = hhmmToMin(value);
  const [text, setText] = useState(() => timeText(min, hour12));
  const [open, setOpen] = useState(false);
  const focused = useRef(false);
  const list = useRef<HTMLUListElement>(null);
  const id = useId();

  useEffect(() => { if (!focused.current) setText(timeText(min, hour12)); }, [min, hour12]);
  useEffect(() => {
    if (!open) return;
    const l = list.current;
    const on = l?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (l && on) l.scrollTop = on.offsetTop - l.clientHeight / 2 + on.offsetHeight / 2; // not scrollIntoView: it also scrolls the sheet sideways
  }, [open]);

  const commit = (m: number) => { onChange(minToHhmm(m)); setText(timeText(m, hour12)); };
  const nearest = SLOTS.reduce((a, b) => (Math.abs(b - min) < Math.abs(a - min) ? b : a), 0);

  return (
    <div className="timein">
      <input className="input mono"
        type="text"
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={id}
        aria-autocomplete="none"
        autoComplete="off"
        spellCheck={false}
        inputMode="text"
        value={text}
        disabled={disabled}
        onFocus={(e) => { focused.current = true; setOpen(true); e.currentTarget.select(); }}
        onBlur={() => { focused.current = false; setOpen(false); const m = parseTimeText(text); setText(timeText(m ?? min, hour12)); }}
        onChange={(e) => { setText(e.target.value); const m = parseTimeText(e.target.value); if (m !== null) onChange(minToHhmm(m)); }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); }
          else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setOpen(true); commit((min + (e.key === 'ArrowDown' ? 15 : -15) + 1440) % 1440); }
          else if (e.key === 'Enter' && open) { e.preventDefault(); const m = parseTimeText(text); if (m !== null) commit(m); setOpen(false); }
        }}
      />
      {open && !disabled && (
        <ul className={`timelist${up ? ' timelist--up' : ''}`} id={id} role="listbox" aria-label={`${label} options`} ref={list} data-timelist-open="">
          {SLOTS.map((s) => (
            <li key={s} role="option" aria-selected={s === nearest} className={s === nearest ? 'is-on' : ''} onMouseDown={(e) => { e.preventDefault(); commit(s); setOpen(false); }}>{timeText(s, hour12)}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
