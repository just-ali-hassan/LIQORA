import type { Clock } from '@liqora/contracts';

export type RequestPriority = 'critical' | 'background';

export interface TimerScheduler {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const DEFAULT_TIMER_SCHEDULER: TimerScheduler = {
  setTimeout(callback, delayMs) {
    const handle = globalThis.setTimeout(callback, delayMs);
    if (typeof handle === 'object' && handle !== null && 'unref' in handle) {
      (handle as { unref?: () => void }).unref?.();
    }
    return handle;
  },
  clearTimeout(handle) {
    globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

export interface BinanceWeightThrottlerOptions {
  clock?: Clock;
  scheduler?: TimerScheduler;
  weightLimit1m?: number;
  headroomRatio?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
}

export interface RateLimitState {
  readonly usedWeight1m: number;
  readonly weightLimit1m: number;
  readonly utilizationPct: number;
  readonly backgroundPaused: boolean;
  readonly retryAfterUntilUtcMs: number | null;
  readonly consecutive418Count: number;
  readonly queuedBackgroundCount: number;
}

interface QueuedTask<T> {
  readonly priority: RequestPriority;
  readonly estimatedWeight: number;
  readonly fn: () => Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: unknown) => void;
}

const ONE_MINUTE_MS = 60_000;

function readHeaderCaseInsensitive(
  headers: Headers | Record<string, string | undefined>,
  targetName: string,
): string | null {
  const lower = targetName.toLowerCase();
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    return headers.get(lower);
  }
  if (typeof (headers as { get?: unknown }).get === 'function') {
    return (headers as { get(name: string): string | null }).get(lower);
  }
  const record = headers as Record<string, string | undefined>;
  for (const [key, value] of Object.entries(record)) {
    if (key.toLowerCase() === lower && value !== undefined) {
      return value;
    }
  }
  return null;
}

/**
 * Dynamic Binance REST API weight throttler (`INTEGRATIONS.md §3.3`).
 * - Tracks `X-MBX-USED-WEIGHT-1M` against the 1-minute ceiling.
 * - Automatically pauses non-critical `background` backfills once utilization >= 75%,
 *   preserving guaranteed headroom for `critical` live WS gap recovery and clock sync.
 * - Honors `Retry-After` on HTTP 429 / 418 with exponential backoff.
 */
export class BinanceWeightThrottler {
  readonly #clock: Clock;
  readonly #scheduler: TimerScheduler;
  readonly #weightLimit1m: number;
  readonly #headroomRatio: number;
  readonly #baseBackoffMs: number;
  readonly #maxBackoffMs: number;

  #usedWeight1m = 0;
  #windowStartUtcMs: number;
  #retryAfterUntilUtcMs = 0;
  #backoffAttempt = 0;
  #consecutive418Count = 0;
  readonly #queue: Array<QueuedTask<unknown>> = [];
  #drainTimer: unknown = null;
  #closed = false;

  constructor(options: BinanceWeightThrottlerOptions = {}) {
    this.#clock = options.clock ?? { nowUtcMs: () => Date.now() };
    this.#scheduler = options.scheduler ?? DEFAULT_TIMER_SCHEDULER;
    this.#weightLimit1m = Math.max(options.weightLimit1m ?? 6000, 1);
    this.#headroomRatio = options.headroomRatio ?? 0.75;
    this.#baseBackoffMs = Math.max(options.baseBackoffMs ?? 1_000, 1);
    this.#maxBackoffMs = Math.max(options.maxBackoffMs ?? 60_000, this.#baseBackoffMs);
    this.#windowStartUtcMs = this.#clock.nowUtcMs();
  }

  getState(): RateLimitState {
    this.#refreshWindowIfElapsed();
    const now = this.#clock.nowUtcMs();
    const threshold = this.#weightLimit1m * this.#headroomRatio;
    return {
      usedWeight1m: this.#usedWeight1m,
      weightLimit1m: this.#weightLimit1m,
      utilizationPct: Number(((this.#usedWeight1m / this.#weightLimit1m) * 100).toFixed(2)),
      backgroundPaused: this.#usedWeight1m >= threshold || this.#retryAfterUntilUtcMs > now,
      retryAfterUntilUtcMs: this.#retryAfterUntilUtcMs > now ? this.#retryAfterUntilUtcMs : null,
      consecutive418Count: this.#consecutive418Count,
      queuedBackgroundCount: this.#queue.filter((t) => t.priority === 'background').length,
    };
  }

  async schedule<T>(
    priority: RequestPriority,
    estimatedWeight: number,
    fn: () => Promise<T>,
  ): Promise<T> {
    if (this.#closed) {
      throw new Error('BinanceWeightThrottler is closed.');
    }

    this.#refreshWindowIfElapsed();

    if (this.#canRunNow(priority)) {
      this.#usedWeight1m += Math.max(0, estimatedWeight);
      return fn();
    }

    return new Promise<T>((resolve, reject) => {
      this.#queue.push({
        priority,
        estimatedWeight,
        fn,
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      this.#ensureDrainScheduled();
    });
  }

  recordResponseHeaders(
    headers: Headers | Record<string, string | undefined>,
    status: number,
  ): void {
    const now = this.#clock.nowUtcMs();
    this.#refreshWindowIfElapsed();

    const usedHeader = readHeaderCaseInsensitive(headers, 'x-mbx-used-weight-1m');
    if (usedHeader !== null) {
      const parsedWeight = Number.parseInt(usedHeader, 10);
      if (Number.isFinite(parsedWeight) && parsedWeight >= 0) {
        this.#usedWeight1m = parsedWeight;
      }
    }

    if (status === 429 || status === 418) {
      if (status === 418) {
        this.#consecutive418Count += 1;
      }
      const retryAfterRaw = readHeaderCaseInsensitive(headers, 'retry-after');
      const retryAfterSec = retryAfterRaw !== null ? Number.parseInt(retryAfterRaw, 10) : NaN;
      const backoffMs =
        Number.isFinite(retryAfterSec) && retryAfterSec > 0
          ? retryAfterSec * 1000
          : Math.min(this.#baseBackoffMs * 2 ** this.#backoffAttempt, this.#maxBackoffMs);
      this.#backoffAttempt += 1;
      this.#retryAfterUntilUtcMs = Math.max(this.#retryAfterUntilUtcMs, now + backoffMs);
      this.#ensureDrainScheduled();
      return;
    }

    if (status >= 200 && status < 300) {
      this.#backoffAttempt = 0;
      this.#consecutive418Count = 0;
    }

    this.flushEligible();
  }

  /**
   * Re-evaluates the 1-minute window and drains eligible queued tasks.
   * Useful both from scheduled timers and deterministic virtual-clock tests.
   */
  flushEligible(): void {
    if (this.#closed) {
      return;
    }
    this.#refreshWindowIfElapsed();

    if (this.#queue.length === 0) {
      return;
    }

    const remaining: Array<QueuedTask<unknown>> = [];
    const toRun: Array<QueuedTask<unknown>> = [];

    for (const task of this.#queue) {
      if (this.#canRunNow(task.priority)) {
        this.#usedWeight1m += Math.max(0, task.estimatedWeight);
        toRun.push(task);
      } else {
        remaining.push(task);
      }
    }

    this.#queue.length = 0;
    this.#queue.push(...remaining);

    for (const task of toRun) {
      void task.fn().then(task.resolve, task.reject);
    }

    if (this.#queue.length > 0) {
      this.#ensureDrainScheduled();
    }
  }

  close(): void {
    this.#closed = true;
    if (this.#drainTimer !== null) {
      this.#scheduler.clearTimeout(this.#drainTimer);
      this.#drainTimer = null;
    }
    while (this.#queue.length > 0) {
      const task = this.#queue.shift();
      task?.reject(new Error('BinanceWeightThrottler closed while request was queued.'));
    }
  }

  #refreshWindowIfElapsed(): void {
    const now = this.#clock.nowUtcMs();
    if (now - this.#windowStartUtcMs >= ONE_MINUTE_MS) {
      this.#usedWeight1m = 0;
      this.#windowStartUtcMs = now;
    }
  }

  #canRunNow(priority: RequestPriority): boolean {
    const now = this.#clock.nowUtcMs();
    if (this.#retryAfterUntilUtcMs > now) {
      return false;
    }
    if (this.#usedWeight1m >= this.#weightLimit1m) {
      return false;
    }
    if (priority === 'background') {
      return this.#usedWeight1m < this.#weightLimit1m * this.#headroomRatio;
    }
    return true;
  }

  #ensureDrainScheduled(): void {
    if (this.#closed || this.#drainTimer !== null) {
      return;
    }
    const now = this.#clock.nowUtcMs();
    const nextWindowResetMs = Math.max(1, this.#windowStartUtcMs + ONE_MINUTE_MS - now);
    const retryWaitMs =
      this.#retryAfterUntilUtcMs > now
        ? this.#retryAfterUntilUtcMs - now
        : Number.POSITIVE_INFINITY;
    const delayMs = Math.min(nextWindowResetMs, retryWaitMs);

    this.#drainTimer = this.#scheduler.setTimeout(() => {
      this.#drainTimer = null;
      this.flushEligible();
    }, delayMs);
  }
}
