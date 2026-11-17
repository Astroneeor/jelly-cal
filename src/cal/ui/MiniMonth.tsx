import { useEffect, useState } from 'react';
import { addMonths, dayNum, monthGrid, monthYear, startOfMonth, startOfWeek, weekday } from '../dates';
import { IconChevL, IconChevR } from './icons';

interface Props { date: string; today: string; weekStart: 0 | 1; view: string; onPick: (d: string) => void }

export function MiniMonth({ date, today, weekStart, view, onPick }: Props) {
  const [shown, setShown] = useState(startOfMonth(date));
  useEffect(() => { setShown(startOfMonth(date)); }, [date]);
  const grid = monthGrid(shown, weekStart);
  const names = grid[0]!.map((d) => ['S', 'M', 'T', 'W', 'T', 'F', 'S'][weekday(d)]!);
  const wkStart = startOfWeek(date, weekStart);
  const inSel = (d: string) => (view === 'week' ? d >= wkStart && d < addDaysStr(wkStart, 7) : d === date);
  return (
    <div className="mini" role="group" aria-label="Mini calendar">
      <div className="mini-head">
        <button className="mini-title" onClick={() => onPick(shown)} aria-label={`Go to ${monthYear(shown)}`}>{monthYear(shown)}</button>
        <button className="icon-btn icon-btn--sm" onClick={() => setShown(addMonths(shown, -1))} aria-label="Previous month"><IconChevL /></button>
        <button className="icon-btn icon-btn--sm" onClick={() => setShown(addMonths(shown, 1))} aria-label="Next month"><IconChevR /></button>
      </div>
      <div className="mini-grid">
        {names.map((n, i) => <span key={i} className="mini-dow">{n}</span>)}
        {grid.flat().map((d) => (
          <button
            key={d}
            className={`mini-day${d.slice(0, 7) !== shown.slice(0, 7) ? ' is-out' : ''}${d === today ? ' is-today' : ''}${view === 'week' ? (inSel(d) ? ` is-wk${weekday(d) === weekStart ? ' is-wk-first' : ''}${weekday(d) === (weekStart + 6) % 7 ? ' is-wk-last' : ''}` : '') : inSel(d) ? ' is-sel' : ''}`}
            onClick={() => onPick(d)}
            aria-label={d}
            aria-current={d === today ? 'date' : undefined}
          >{dayNum(d)}</button>
        ))}
      </div>
    </div>
  );
}

const addDaysStr = (d: string, n: number): string => {
  const [y, m, dd] = d.split('-').map(Number);
  const t = new Date(Date.UTC(y!, m! - 1, dd! + n));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`;
};
