/** Slow, low-contrast translucent blobs drifting behind the glass panels, plus a scatter of particle dots. */
import { memo } from 'react';

// Fixed pseudo-random scatter so the dots never jump between renders.
const DOTS: readonly [number, number, number][] = (() => {
  let s = 7;
  const r = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  return Array.from({ length: 46 }, () => [r() * 100, r() * 100, 0.6 + r() * 1.6] as [number, number, number]);
})();

export const Backdrop = memo(function Backdrop() {
  return (
    <div className="backdrop" aria-hidden="true">
      <div className="blob b1" />
      <div className="blob b2" />
      <div className="blob b3" />
      <div className="blob b4" />
      <svg className="particles" preserveAspectRatio="none" viewBox="0 0 100 100">
        {DOTS.map(([x, y, rr], i) => <circle key={i} cx={x} cy={y} r={rr * 0.09} fill="currentColor" />)}
      </svg>
    </div>
  );
});
