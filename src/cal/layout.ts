/** Side-by-side layout for overlapping events in one day column. */

export interface Span { readonly id: string; readonly start: number; readonly end: number }
export interface Placed { readonly id: string; readonly col: number; readonly cols: number; readonly span: number }

/** Events shorter than this are laid out (and drawn) as if they were this long, so they stay clickable. */
export const MIN_LAYOUT_MIN = 20;

export function layoutColumns(items: readonly Span[]): Placed[] {
  const eff = items
    .map((i) => ({ id: i.id, start: i.start, end: Math.max(i.end, i.start + MIN_LAYOUT_MIN) }))
    .sort((a, b) => a.start - b.start || b.end - a.end || (a.id < b.id ? -1 : 1));
  const out: Placed[] = [];
  let cluster: { id: string; start: number; end: number; col: number }[] = [];
  let colEnds: number[] = [];
  let clusterEnd = -Infinity;

  const flush = () => {
    const cols = colEnds.length;
    for (const it of cluster) {
      // Grow to the right while no other event in the cluster occupies the next column during this one.
      let span = 1;
      while (it.col + span < cols && !cluster.some((o) => o.col === it.col + span && o.start < it.end && o.end > it.start)) span += 1;
      out.push({ id: it.id, col: it.col, cols, span });
    }
    cluster = [];
    colEnds = [];
  };

  for (const it of eff) {
    if (it.start >= clusterEnd && cluster.length) flush();
    let col = colEnds.findIndex((end) => end <= it.start);
    if (col < 0) { col = colEnds.length; colEnds.push(it.end); } else colEnds[col] = it.end;
    cluster.push({ ...it, col });
    clusterEnd = Math.max(clusterEnd === -Infinity ? it.end : clusterEnd, it.end);
  }
  if (cluster.length) flush();
  return out;
}
