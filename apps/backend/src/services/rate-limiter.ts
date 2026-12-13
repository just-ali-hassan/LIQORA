import type { Clock } from '@liqora/contracts';

export interface SlidingWindowRateLimiterOptions {
  readonly clock: Clock;
  readonly maxRequests: number;
  readonly windowMs: number;
}

export interface RateLimitCheckResult {
  readonly allowed: boolean;
  readonly remaining: number;
  readonly retryAfterSec: number;
}

/**
 * Deterministic Virtual-Clock sliding-window rate limiter (`API.md §3.2`).
 */
export class SlidingWindowRateLimiter {
  readonly #clock: Clock;
  readonly #maxRequests: number;
  readonly #windowMs: number;
  readonly #timestampsByKey = new Map<string, number[]>();

  constructor(options: SlidingWindowRateLimiterOptions) {
    this.#clock = options.clock;
    this.#maxRequests = options.maxRequests;
    this.#windowMs = options.windowMs;
  }

  consume(key = 'default'): RateLimitCheckResult {
    const nowUtcMs = this.#clock.nowUtcMs();
    const cutoff = nowUtcMs - this.#windowMs;
    const prev = this.#timestampsByKey.get(key) ?? [];
    const active = prev.filter((ts) => ts > cutoff);

    if (active.length >= this.#maxRequests) {
      this.#timestampsByKey.set(key, active);
      const oldest = active[0] ?? nowUtcMs;
      const retryAfterMs = Math.max(1_000, oldest + this.#windowMs - nowUtcMs);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: Math.ceil(retryAfterMs / 1_000),
      };
    }

    active.push(nowUtcMs);
    this.#timestampsByKey.set(key, active);
    return {
      allowed: true,
      remaining: Math.max(0, this.#maxRequests - active.length),
      retryAfterSec: 0,
    };
  }
}
