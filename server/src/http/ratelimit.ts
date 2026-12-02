/** In-memory token buckets keyed by user id or client IP. One process, so memory is the right place. */

export interface Bucket { tokens: number; at: number }

export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  /** `capacity` requests burst, refilled at capacity per `windowMs`. */
  constructor(private readonly capacity: number, private readonly windowMs: number, private readonly now: () => number = Date.now) {}

  /** Returns 0 when allowed, else the seconds to wait. */
  take(key: string, cost = 1): number {
    const t = this.now();
    const rate = this.capacity / this.windowMs;
    const b = this.buckets.get(key) ?? { tokens: this.capacity, at: t };
    b.tokens = Math.min(this.capacity, b.tokens + (t - b.at) * rate);
    b.at = t;
    if (b.tokens >= cost) {
      b.tokens -= cost;
      this.buckets.set(key, b);
      if (this.buckets.size > 50_000) this.sweep();
      return 0;
    }
    this.buckets.set(key, b);
    return Math.max(1, Math.ceil((cost - b.tokens) / rate / 1000));
  }

  private sweep() {
    const t = this.now();
    for (const [k, b] of this.buckets) if (t - b.at > this.windowMs) this.buckets.delete(k);
  }
}
