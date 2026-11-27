/**
 * A small in-process rate window, for public endpoints that have no session to
 * hang a limit on (src/app/api/stations/[id]/tune-out/route.ts).
 *
 * Deliberately tiny: a fixed window per key, a cap on how many keys are tracked,
 * and expiry pruning so a flood of distinct keys cannot grow the map without
 * bound. It is not a distributed limiter — a panel runs one process per host, and
 * these endpoints are best-effort flood control, not billing.
 *
 * The identity in the key must come from `clientIp` (src/lib/turnstile.ts): this
 * class trusts the key, not the caller.
 */
export class RateWindow {
  private readonly seen = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly windowMs: number,
    private readonly max: number,
    private readonly maxKeys = 5_000
  ) {}

  /**
   * Count one hit. Returns true when the request is within budget. A key whose
   * window has expired starts a fresh window rather than being refused.
   */
  hit(key: string, now = Date.now()): boolean {
    const entry = this.seen.get(key);
    if (!entry || entry.resetAt <= now) {
      if (this.seen.size >= this.maxKeys) this.prune(now);
      // Still full after pruning (a genuine burst of distinct keys): drop the
      // oldest entry rather than refuse everything or grow forever.
      if (this.seen.size >= this.maxKeys) {
        const oldest = this.seen.keys().next();
        if (!oldest.done) this.seen.delete(oldest.value);
      }
      this.seen.set(key, { count: 1, resetAt: now + this.windowMs });
      return true;
    }
    entry.count += 1;
    return entry.count <= this.max;
  }

  /** How many keys are currently tracked (diagnostics and tests). */
  get size(): number {
    return this.seen.size;
  }

  prune(now = Date.now()): void {
    for (const [key, entry] of this.seen) {
      if (entry.resetAt <= now) this.seen.delete(key);
    }
  }
}
