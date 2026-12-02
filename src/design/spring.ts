/**
 * A small damped-spring helper. Springs are simulated once into keyframes and played with the Web Animations API,
 * so wobble, ripple and drop squash run on the compositor and never compete with a drag for the main thread.
 * Continuous effects (squash while dragging) use `SpringValue`, stepped in requestAnimationFrame.
 */

export interface SpringConfig {
  readonly stiffness: number;
  readonly damping: number;
  readonly mass?: number;
}

/** Presets named by feel. */
export const SPRINGS = {
  /** jelly settling after a drop: visible overshoot, two or three wobbles */
  wobbly: { stiffness: 320, damping: 11 },
  /** blocks rippling into new gaps */
  ripple: { stiffness: 210, damping: 17 },
  /** panels and sheets */
  gentle: { stiffness: 170, damping: 24 },
  /** small UI feedback */
  snappy: { stiffness: 480, damping: 32 },
} as const satisfies Record<string, SpringConfig>;

export interface SpringState { x: number; v: number }

/** One semi-implicit Euler step towards `target`. dt in seconds. */
export function stepSpring(s: SpringState, target: number, c: SpringConfig, dt: number): SpringState {
  const m = c.mass ?? 1;
  const a = (-c.stiffness * (s.x - target) - c.damping * s.v) / m;
  const v = s.v + a * dt;
  return { x: s.x + v * dt, v };
}

/**
 * Samples a spring going from `from` to `to` (with an initial velocity in units/s) until it rests.
 * Returns values at a fixed 60 Hz and the total duration in ms. Capped at 2 s.
 */
export function simulate(from: number, to: number, c: SpringConfig, velocity = 0, precision = 0.002): { values: number[]; duration: number } {
  const dt = 1 / 120;
  let s: SpringState = { x: from, v: velocity };
  const values = [from];
  const span = Math.max(Math.abs(to - from), 1e-6);
  let t = 0;
  let rest = 0;
  while (t < 2) {
    s = stepSpring(s, to, c, dt);
    s = stepSpring(s, to, c, dt);
    t += dt * 2;
    values.push(s.x);
    const settled = Math.abs(s.x - to) / span < precision && Math.abs(s.v) / span < precision * 10;
    rest = settled ? rest + 1 : 0;
    if (rest > 3) break;
  }
  values[values.length - 1] = to;
  return { values, duration: Math.round(t * 1000) };
}

export const prefersReducedMotion = (): boolean =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Thins a sample list to at most `max` frames (WAAPI does not need 120 of them). */
function thin(values: number[], max = 40): number[] {
  if (values.length <= max) return values;
  const out: number[] = [];
  for (let i = 0; i < max; i++) out.push(values[Math.round((i / (max - 1)) * (values.length - 1))]!);
  return out;
}

/**
 * FLIP-style move: the element is already at its new place; it animates from `dy` px away back to 0, stretching a little
 * along the motion and squashing when it lands. `delay` lets neighbours ripple one after another.
 */
export function rippleIn(el: HTMLElement, dx: number, dy: number, delay = 0): Animation | null {
  if (prefersReducedMotion() || typeof el.animate !== 'function') {
    if (typeof el.animate !== 'function') return null;
    return el.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 160, delay, easing: 'ease-out' });
  }
  const { values, duration } = simulate(1, 0, SPRINGS.ripple);
  const dist = Math.hypot(dx, dy);
  const vertical = Math.abs(dy) >= Math.abs(dx);
  const frames = thin(values).map((p, i, arr) => {
    // stretch while moving fast, squash on the overshoot
    const speed = i === 0 ? 0 : Math.abs(p - arr[i - 1]!);
    const stretch = Math.min(0.12, speed * (dist / 60) * 0.9);
    const over = p < 0 ? Math.min(0.08, -p * 0.6) : 0;
    const sMain = 1 + stretch - over;
    const sCross = 1 - stretch * 0.6 + over * 0.8;
    return {
      transform: `translate(${(dx * p).toFixed(2)}px, ${(dy * p).toFixed(2)}px) scale(${(vertical ? sCross : sMain).toFixed(3)}, ${(vertical ? sMain : sCross).toFixed(3)})`,
    };
  });
  return el.animate(frames, { duration, delay, easing: 'linear', fill: 'backwards' });
}

/** The jelly "boing" after a drop or a press: a vertical squash that wobbles back to rest. */
export function squash(el: HTMLElement, amount = 0.16, origin: 'bottom' | 'center' = 'center'): Animation | null {
  if (typeof el.animate !== 'function') return null;
  if (prefersReducedMotion()) return el.animate([{ opacity: 0.6 }, { opacity: 1 }], { duration: 140, easing: 'ease-out' });
  const { values, duration } = simulate(-amount, 0, SPRINGS.wobbly);
  const frames = thin(values, 48).map((d) => ({
    transform: `scale(${(1 - d * 0.7).toFixed(3)}, ${(1 + d).toFixed(3)})`,
    transformOrigin: origin === 'bottom' ? '50% 100%' : '50% 50%',
  }));
  return el.animate(frames, { duration, easing: 'linear' });
}

/** A value that follows a target with spring physics, written to the DOM on every frame by `onFrame`. */
export class SpringValue {
  private s: SpringState;
  private target: number;
  private raf = 0;
  private last = 0;
  constructor(initial: number, private readonly config: SpringConfig, private readonly onFrame: (x: number) => void) {
    this.s = { x: initial, v: 0 };
    this.target = initial;
  }
  set(target: number, velocity?: number): void {
    this.target = target;
    if (velocity !== undefined) this.s = { x: this.s.x, v: velocity };
    if (prefersReducedMotion()) { this.s = { x: target, v: 0 }; this.onFrame(target); return; }
    if (!this.raf) { this.last = performance.now(); this.raf = requestAnimationFrame(this.tick); }
  }
  kick(velocity: number): void { this.set(this.target, this.s.v + velocity); }
  get value(): number { return this.s.x; }
  stop(): void { if (this.raf) cancelAnimationFrame(this.raf); this.raf = 0; }
  private tick = (now: number): void => {
    const dt = Math.min(0.032, (now - this.last) / 1000);
    this.last = now;
    const steps = 2;
    for (let i = 0; i < steps; i++) this.s = stepSpring(this.s, this.target, this.config, dt / steps);
    this.onFrame(this.s.x);
    if (Math.abs(this.s.x - this.target) < 0.0005 && Math.abs(this.s.v) < 0.005) {
      this.s = { x: this.target, v: 0 };
      this.onFrame(this.target);
      this.raf = 0;
      return;
    }
    this.raf = requestAnimationFrame(this.tick);
  };
}

/**
 * Squash and stretch for a dragged element: feed it pointer velocity (px/ms) and it writes `--sx`/`--sy` on the element.
 * The element's CSS composes them into its transform. Dropping kicks a wobble.
 */
export class DragSquash {
  private sx: SpringValue;
  private sy: SpringValue;
  constructor(private readonly el: HTMLElement) {
    this.sx = new SpringValue(1, SPRINGS.wobbly, (x) => el.style.setProperty('--sx', x.toFixed(3)));
    this.sy = new SpringValue(1, SPRINGS.wobbly, (y) => el.style.setProperty('--sy', y.toFixed(3)));
  }
  move(vx: number, vy: number): void {
    const k = 0.09;
    const ax = Math.min(0.14, Math.abs(vx) * k);
    const ay = Math.min(0.14, Math.abs(vy) * k);
    this.sx.set(1 + ax - ay * 0.6);
    this.sy.set(1 + ay - ax * 0.6);
  }
  drop(): void {
    this.sx.set(1, 2.2);
    this.sy.set(1, -3.2);
  }
  stop(): void {
    this.sx.stop();
    this.sy.stop();
    this.el.style.removeProperty('--sx');
    this.el.style.removeProperty('--sy');
  }
}
