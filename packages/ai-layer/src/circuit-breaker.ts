import type { AiCircuitState, Clock } from '@liqora/contracts';

export const DEFAULT_CIRCUIT_FAILURE_THRESHOLD = 5;
export const DEFAULT_CIRCUIT_FAILURE_WINDOW_MS = 120_000;
export const DEFAULT_CIRCUIT_COOLDOWN_MS = 60_000;

export interface CircuitBreakerOptions {
  readonly clock: Clock;
  readonly failureThreshold?: number;
  readonly failureWindowMs?: number;
  readonly cooldownMs?: number;
}

export interface CircuitBreakerSnapshot {
  readonly state: AiCircuitState;
  readonly recentFailureCount: number;
  readonly openedAtUtcMs: number | null;
  readonly cooldownUntilUtcMs: number | null;
}

export interface RecordFailureResult {
  readonly previousState: AiCircuitState;
  readonly nextState: AiCircuitState;
  readonly transitionedToOpen: boolean;
}

/**
 * Deterministic per-provider circuit breaker (`INTEGRATIONS.md §7.3`, `ARCHITECTURE.md §9`).
 * Default policy: `5` failures within `120_000 ms` opens breaker for `60_000 ms`,
 * followed by a single `HALF_OPEN` probe.
 */
export class CircuitBreaker {
  readonly #clock: Clock;
  readonly #failureThreshold: number;
  readonly #failureWindowMs: number;
  readonly #cooldownMs: number;

  #state: AiCircuitState = 'CLOSED';
  #failureTimestamps: number[] = [];
  #openedAtUtcMs: number | null = null;
  #cooldownUntilUtcMs: number | null = null;
  #halfOpenProbeInFlight = false;

  constructor(options: CircuitBreakerOptions) {
    this.#clock = options.clock;
    this.#failureThreshold = options.failureThreshold ?? DEFAULT_CIRCUIT_FAILURE_THRESHOLD;
    this.#failureWindowMs = options.failureWindowMs ?? DEFAULT_CIRCUIT_FAILURE_WINDOW_MS;
    this.#cooldownMs = options.cooldownMs ?? DEFAULT_CIRCUIT_COOLDOWN_MS;

    if (this.#failureThreshold < 1 || !Number.isInteger(this.#failureThreshold)) {
      throw new Error('CircuitBreaker failureThreshold must be a positive integer.');
    }
    if (this.#failureWindowMs <= 0) {
      throw new Error('CircuitBreaker failureWindowMs must be positive.');
    }
    if (this.#cooldownMs <= 0) {
      throw new Error('CircuitBreaker cooldownMs must be positive.');
    }
  }

  #pruneWindow(nowUtcMs: number): void {
    const cutoff = nowUtcMs - this.#failureWindowMs;
    this.#failureTimestamps = this.#failureTimestamps.filter((ts) => ts >= cutoff);
  }

  #refreshTransition(nowUtcMs: number): void {
    if (
      this.#state === 'OPEN' &&
      this.#cooldownUntilUtcMs !== null &&
      nowUtcMs >= this.#cooldownUntilUtcMs
    ) {
      this.#state = 'HALF_OPEN';
      this.#halfOpenProbeInFlight = false;
    }
    if (this.#state === 'CLOSED') {
      this.#pruneWindow(nowUtcMs);
    }
  }

  getState(): AiCircuitState {
    const nowUtcMs = this.#clock.nowUtcMs();
    this.#refreshTransition(nowUtcMs);
    return this.#state;
  }

  getSnapshot(): CircuitBreakerSnapshot {
    const nowUtcMs = this.#clock.nowUtcMs();
    this.#refreshTransition(nowUtcMs);
    return {
      state: this.#state,
      recentFailureCount: this.#failureTimestamps.length,
      openedAtUtcMs: this.#openedAtUtcMs,
      cooldownUntilUtcMs: this.#cooldownUntilUtcMs,
    };
  }

  /**
   * Returns `true` when an attempt is allowed; enforces single-probe concurrency in `HALF_OPEN`.
   */
  canAttempt(): boolean {
    const nowUtcMs = this.#clock.nowUtcMs();
    this.#refreshTransition(nowUtcMs);

    if (this.#state === 'CLOSED') {
      return true;
    }
    if (this.#state === 'HALF_OPEN') {
      if (this.#halfOpenProbeInFlight) {
        return false;
      }
      this.#halfOpenProbeInFlight = true;
      return true;
    }
    return false;
  }

  recordSuccess(): { previousState: AiCircuitState; nextState: AiCircuitState } {
    const nowUtcMs = this.#clock.nowUtcMs();
    this.#refreshTransition(nowUtcMs);
    const previousState = this.#state;
    this.#state = 'CLOSED';
    this.#failureTimestamps = [];
    this.#openedAtUtcMs = null;
    this.#cooldownUntilUtcMs = null;
    this.#halfOpenProbeInFlight = false;
    return { previousState, nextState: this.#state };
  }

  recordFailure(): RecordFailureResult {
    const nowUtcMs = this.#clock.nowUtcMs();
    this.#refreshTransition(nowUtcMs);
    const previousState = this.#state;
    this.#halfOpenProbeInFlight = false;

    if (this.#state === 'HALF_OPEN') {
      this.#state = 'OPEN';
      this.#openedAtUtcMs = nowUtcMs;
      this.#cooldownUntilUtcMs = nowUtcMs + this.#cooldownMs;
      this.#failureTimestamps = [nowUtcMs];
      return {
        previousState,
        nextState: this.#state,
        transitionedToOpen: true,
      };
    }

    this.#pruneWindow(nowUtcMs);
    this.#failureTimestamps.push(nowUtcMs);

    if (this.#failureTimestamps.length >= this.#failureThreshold) {
      this.#state = 'OPEN';
      this.#openedAtUtcMs = nowUtcMs;
      this.#cooldownUntilUtcMs = nowUtcMs + this.#cooldownMs;
      return {
        previousState,
        nextState: this.#state,
        transitionedToOpen: previousState !== 'OPEN',
      };
    }

    return {
      previousState,
      nextState: this.#state,
      transitionedToOpen: false,
    };
  }
}
