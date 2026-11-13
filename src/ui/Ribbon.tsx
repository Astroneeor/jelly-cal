/**
 * The day ribbon (ADR-0008): an ordered list in time order, every block a real button positioned
 * by CSS variables. It draws exactly what the solver returned; it decides nothing.
 */
import { useEffect, useRef } from 'react';
import type { CSSProperties, KeyboardEvent, PointerEvent } from 'react';
import type { Allocation, Anchor, FlexTask, Minutes } from '../domain/types';
import { edits, SNAP_MIN } from '../state/planner';
import type { Action, Preview, Solved } from '../state/planner';
import { clockLabel, offsetLabel } from '../time/zone';
import { duration, range, signedDuration } from './format';

export const PX_PER_MIN = 1.25;
const TALL_MIN = 60;
const ROOMY_MIN = 90;

export type Selection = { readonly kind: 'anchor' | 'task'; readonly id: string; readonly allocationId?: string } | null;

interface Props {
  readonly shown: Solved;
  readonly preview: Preview | null;
  readonly selection: Selection;
  readonly onSelect: (s: Selection) => void;
  readonly dispatch: (a: Action) => void;
}

const geo = (start: Minutes, end: Minutes, rank = 0) => ({ '--start': start, '--span': end - start, '--rank': rank }) as CSSProperties;

export function moveLabel(a: Anchor, toStart: Minutes, h: Solved['input']['horizon']): string {
  return `${a.title} ${clockLabel(h, a.startMin)} → ${clockLabel(h, toStart)}`;
}

export function Ribbon({ shown, preview, selection, onSelect, dispatch }: Props) {
  const { input, result } = shown;
  const h = input.horizon;
  const now = h.nowMin;
  const drag = useRef<{ id: string; originY: number; originStart: Minutes; moved: boolean } | null>(null);
  const justDragged = useRef(false);
  const committedAnchors = preview ? preview.before.input.anchors : input.anchors;
  const taskById = new Map<string, FlexTask>(input.tasks.map((t) => [t.id, t]));
  const deficitOf = new Map(result.deficits.map((d) => [d.taskId, d.shortByMin]));
  // Colliding anchors are drawn side by side, each naming the other, so neither hides the other.
  const clashing = new Map<string, { side: 'a' | 'b'; text: string }>();
  for (const c of result.collisions) {
    const [x, y] = c.anchorIds.map((id) => input.anchors.find((a) => a.id === id)!).sort((p, q) => p.startMin - q.startMin || (p.id < q.id ? -1 : 1));
    if (!clashing.has(x!.id)) clashing.set(x!.id, { side: 'a', text: `overlaps ${y!.title} by ${duration(c.overlapMin)}` });
    if (!clashing.has(y!.id)) clashing.set(y!.id, { side: 'b', text: `overlaps ${x!.title} by ${duration(c.overlapMin)}` });
  }

  // Hour lines follow elapsed time, labelled in the day's zone; on a 25-hour day 01:00 appears twice.
  const hours: { at: Minutes; label: string; offset: string | null }[] = [];
  const firstOffset = offsetLabel(h, 0);
  for (let m = 0; m <= h.lengthMin; m += 60) {
    const off = offsetLabel(h, m);
    hours.push({ at: m, label: clockLabel(h, m), offset: off !== firstOffset || (m > 0 && offsetLabel(h, m - 60) !== off) ? off : null });
  }

  const propose = (a: Anchor, toStart: Minutes) => {
    const origin = committedAnchors.find((x) => x.id === a.id) ?? a;
    dispatch({ type: 'propose', hold: true, subjectId: a.id, label: moveLabel(origin, Math.max(0, Math.min(h.lengthMin - (a.endMin - a.startMin), Math.round(toStart / SNAP_MIN) * SNAP_MIN)), h), edit: edits.moveAnchor(a.id, toStart) });
  };
  const select = (s: Selection) => {
    // The click that ends a drag is not a selection (it would open the drawer over the ribbon on a phone).
    if (justDragged.current) { justDragged.current = false; return; }
    onSelect(s);
  };
  const onAnchorKey = (a: Anchor) => (e: KeyboardEvent) => {
    const step = e.shiftKey ? 15 : SNAP_MIN;
    if (e.key === 'ArrowUp') { e.preventDefault(); propose(a, a.startMin - step); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); propose(a, a.startMin + step); }
    else if (e.key === 'Enter' && preview) { e.preventDefault(); dispatch({ type: 'keep' }); }
  };
  // Pointer drags are tracked on the window, not on the grip. The ribbon is kept in time order, so a
  // dragged anchor's list item is re-inserted among its neighbours as it passes them, and moving a
  // node out of the document releases any pointer capture on it; window listeners survive that.
  const latest = useRef({ propose, anchors: input.anchors });
  latest.current = { propose, anchors: input.anchors };
  const stopDrag = useRef<() => void>(() => {});
  useEffect(() => () => stopDrag.current(), []);
  const onGripDown = (a: Anchor) => (e: PointerEvent<HTMLSpanElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    stopDrag.current();
    drag.current = { id: a.id, originY: e.clientY, originStart: a.startMin, moved: false };
    const pointerId = e.pointerId;
    const onMove = (ev: globalThis.PointerEvent) => {
      const d = drag.current;
      if (!d || ev.pointerId !== pointerId) return;
      if (Math.abs(ev.clientY - d.originY) > 3) { d.moved = true; justDragged.current = true; }
      const current = latest.current.anchors.find((x) => x.id === d.id);
      if (d.moved && current) latest.current.propose(current, d.originStart + (ev.clientY - d.originY) / PX_PER_MIN);
    };
    const onUp = (ev: globalThis.PointerEvent) => { if (ev.pointerId === pointerId) stopDrag.current(); };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    stopDrag.current = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      drag.current = null;
      stopDrag.current = () => {};
      // The click that ends a drag is swallowed by select(); if the pointer was released elsewhere no
      // click comes, so the flag must not linger and eat the next real selection.
      window.setTimeout(() => { justDragged.current = false; }, 0);
    };
  };

  const oldAllocation = new Map((preview?.before.result.allocations ?? []).map((a) => [a.id, a]));
  const anchorDelta = new Map((preview?.delta.changed ?? []).filter((c) => c.kind === 'anchor').map((c) => [c.subjectId, c]));

  const renderAnchor = (a: Anchor) => {
    const d = anchorDelta.get(a.id);
    const clash = clashing.get(a.id);
    const dragging = drag.current?.id === a.id && drag.current.moved;
    return (
      <li key={a.id} className={`block block--anchor${dragging ? ' is-dragging' : ''}${clash ? ` block--clash block--clash-${clash.side}` : ''}`} style={geo(a.startMin, a.endMin)} data-testid={`block-${a.id}`}>
        <button type="button" className="block-hit" aria-pressed={selection?.id === a.id} onClick={() => select({ kind: 'anchor', id: a.id })} onKeyDown={onAnchorKey(a)} aria-describedby="move-hint">
          <span className="block-title">{a.title}</span>
          <span className="block-time">{range(h, a.startMin, a.endMin)}</span>
          {!clash && <span className="block-kind">fixed</span>}
          {clash && <span className="chip chip--delta"><span className="clash-long">{clash.text}</span><span className="clash-short" aria-hidden="true">overlaps</span></span>}
          {d && d.startDeltaMin !== 0 && <span className="chip chip--delta">{signedDuration(d.startDeltaMin)} start</span>}
          {d && d.durationDeltaMin !== 0 && <span className="chip chip--delta">{signedDuration(d.durationDeltaMin)}</span>}
          <span className="grip" aria-hidden="true" onPointerDown={onGripDown(a)} onClick={(e) => e.stopPropagation()}>
            <span /><span /><span />
          </span>
        </button>
      </li>
    );
  };

  const renderAllocation = (al: Allocation, index: number) => {
    const t = taskById.get(al.taskId);
    if (!t) return null;
    const parts = result.allocations.filter((x) => x.taskId === al.taskId);
    const part = parts.length > 1 ? `part ${parts.indexOf(al) + 1} of ${parts.length}` : null;
    const span = al.endMin - al.startMin;
    const sum = parts.reduce((n, x) => n + x.endMin - x.startMin, 0);
    const past = al.state !== 'planned';
    const short = deficitOf.get(t.id);
    const old = oldAllocation.get(al.id);
    const grew = preview && old ? span - (old.endMin - old.startMin) : 0;
    const shifted = preview && old ? al.startMin - old.startMin : 0;
    const isNew = preview && !old && al.state === 'planned';
    const stretch = t.maxMin - t.minMin;
    const pct = (v: number) => `${stretch > 0 ? Math.round(((Math.min(Math.max(v, t.minMin), t.maxMin) - t.minMin) / stretch) * 100) : 100}%`;
    const limit = past || short ? null : sum >= t.maxMin ? 'at max' : sum <= t.minMin ? 'at min' : null;
    const cls = ['block', 'block--flex', past && 'block--done', short && !past && 'block--deficit', span >= TALL_MIN && 'block--tall', span >= ROOMY_MIN && 'block--roomy'].filter(Boolean).join(' ');
    return (
      <li key={al.id} className={cls} style={geo(al.startMin, al.endMin, Math.min(index, 6))} data-testid={`block-${al.id}`} data-task={t.id} data-state={al.state}>
        <button type="button" className="block-hit" aria-pressed={selection?.id === t.id} onClick={() => select({ kind: 'task', id: t.id, allocationId: al.id })}>
          <span className="block-title">{t.title}</span>
          <span className="block-time">{range(h, al.startMin, al.endMin)}</span>
          {al.state === 'completed' && <span className="block-kind">done</span>}
          {al.state === 'frozen' && <span className="block-kind">{now !== null && al.endMin > now ? 'under way' : 'kept'}</span>}
          {!past && <span className="sr-only">flexible</span>}
          {part && <span className="block-kind">{part}</span>}
          {limit && <span className="block-kind">{limit}</span>}
          {short !== undefined && !past && <span className="chip chip--delta">{duration(short)} short of its {duration(t.minMin)} minimum</span>}
          {grew !== 0 && <span className="chip chip--delta">{signedDuration(grew)}</span>}
          {grew === 0 && shifted !== 0 && <span className="chip chip--delta">{signedDuration(shifted)} start</span>}
          {isNew && <span className="chip chip--delta">new here</span>}
          {!past && (
            <span className="block-meta">
              <span className="gauge" aria-hidden="true">
                <span className="gauge-target" style={{ left: pct(t.targetMin) }} />
                <span className="gauge-now" style={{ left: pct(sum) }} />
              </span>
              <span>{duration(sum)}{part ? ' in all' : ''} · can be {duration(t.minMin)} to {duration(t.maxMin)}</span>
            </span>
          )}
        </button>
      </li>
    );
  };

  const ghosts = preview
    ? [
        ...preview.before.input.anchors.filter((o) => !input.anchors.some((n) => n.id === o.id && n.startMin === o.startMin && n.endMin === o.endMin))
          .map((o) => <li key={`ghost-${o.id}`} className="ghost ghost--anchor" style={geo(o.startMin, o.endMin)} aria-hidden="true" data-testid={`ghost-${o.id}`} />),
        ...preview.before.result.allocations.filter((o) => o.state === 'planned' && !result.allocations.some((n) => n.id === o.id && n.startMin === o.startMin && n.endMin === o.endMin))
          .map((o) => <li key={`ghost-${o.id}`} className="ghost" style={geo(o.startMin, o.endMin)} aria-hidden="true" data-testid={`ghost-${o.id}`} />),
      ]
    : [];

  const title = (id: string) => input.anchors.find((a) => a.id === id)?.title ?? id;
  const items = [
    ...input.anchors.map((a) => ({ at: a.startMin, node: renderAnchor(a) })),
    ...result.allocations.map((al, i) => ({ at: al.startMin + 0.1, node: renderAllocation(al, i) })),
    ...result.free.map((f) => ({
      at: f.startMin + 0.1,
      node: f.kind === 'break' ? (
        <li key={`break-${f.startMin}`} className={`block block--break${f.endMin - f.startMin < 8 ? ' block--break-thin' : ''}`} style={geo(f.startMin, f.endMin, 1)} data-testid="block-break">
          <span className="block-time">break · {duration(f.endMin - f.startMin)}</span>
        </li>
      ) : (
        <li key={`free-${f.startMin}`} className={`block block--free${f.endMin - f.startMin < 24 ? ' block--sliver' : ''}`} style={geo(f.startMin, f.endMin)} data-testid="block-free">
          <span className="block-time">Free · {duration(f.endMin - f.startMin)}{f.endMin - f.startMin >= 45 ? ` · ${range(h, f.startMin, f.endMin)}` : ''}</span>
        </li>
      ),
    })),
    ...result.collisions.map((c) => {
      const [x, y] = c.anchorIds.map((id) => input.anchors.find((a) => a.id === id)!);
      const s = Math.max(x!.startMin, y!.startMin);
      return {
        at: s + 0.2,
        node: (
          <li key={`clash-${c.anchorIds.join('-')}`} className="collision" style={geo(s, s + c.overlapMin)} data-testid="collision" role="alert">
            <span className="sr-only">{title(c.anchorIds[0])} overlaps {title(c.anchorIds[1])} by {duration(c.overlapMin)}. Nothing was moved or removed.</span>
          </li>
        ),
      };
    }),
    ...(now !== null && now < h.lengthMin ? [{ at: now - 0.5, node: <li key="now" className={`now${now < 20 ? ' now--low' : ''}`} style={{ '--start': now } as CSSProperties}><span>now {clockLabel(h, now)}</span></li> }] : []),
  ].sort((a, b) => a.at - b.at);

  return (
    <ol className="ribbon" style={{ '--len': h.lengthMin, '--ppm': `${PX_PER_MIN}px` } as CSSProperties} data-testid="ribbon">
      {now !== null && now > 0 && (
        <li className="past" style={geo(0, now)} aria-hidden="true">{(now >= 40 || now >= h.lengthMin) && <span>{now >= h.lengthMin ? 'this day is over, kept as it happened' : 'earlier today, kept as it happened'}</span>}</li>
      )}
      {hours.map((x) => (
        <li key={x.at} className={`hour${now !== null && x.at < now ? ' hour--past' : ''}`} style={{ '--start': x.at } as CSSProperties} aria-hidden="true"><span>{x.label}{x.offset && <em>{x.offset}</em>}</span></li>
      ))}
      {ghosts}
      {items.map((x) => x.node)}
    </ol>
  );
}
