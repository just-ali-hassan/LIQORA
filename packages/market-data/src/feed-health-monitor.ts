import type { Candle, Clock, DataProvenance, FeedState, Timeframe } from '@liqora/contracts';
import { timeframeDurationMs } from './rollup.js';
import type { SessionCalendar } from './types.js';

export type FeedStaleReason =
  | 'boot_fail_closed'
  | 'stream_disconnected'
  | 'heartbeat_timeout'
  | 'missing_candle_interval'
  | 'backfill_failed'
  | 'rate_limited_ban';

export interface FeedHealthTransition {
  readonly symbol: string;
  readonly source: string;
  readonly previousState: FeedState;
  readonly nextState: FeedState;
  readonly staleReason: FeedStaleReason | null;
  readonly provenance: DataProvenance;
  readonly transitionedAtUtcMs: number;
}

export interface FeedHealthSnapshot {
  readonly symbol: string;
  readonly provenance: DataProvenance;
  readonly connected: boolean;
  readonly backfillVerified: boolean;
  readonly hasCandleGap: boolean;
  readonly staleReason: FeedStaleReason | null;
  readonly lastActivityUtcMs: number;
  readonly lastBackfillUtcMs: number | null;
  readonly lastTransitionUtcMs: number;
}

export interface FeedHealthMonitorOptions {
  readonly clock: Clock;
  readonly staleSilenceThresholdMs?: number;
  readonly staleCandleBoundaryGraceMs?: number;
  readonly onTransition?: (transition: FeedHealthTransition) => void;
}

export interface RegisterFeedSymbolOptions {
  readonly source: string;
  readonly isMock: boolean;
  readonly calendar: SessionCalendar;
  readonly initialState?: FeedState;
  readonly connected?: boolean;
  readonly backfillVerified?: boolean;
  readonly watchedTimeframes?: readonly Timeframe[];
}

interface MonitoredSymbolEntry {
  readonly symbol: string;
  readonly source: string;
  readonly isMock: boolean;
  readonly calendar: SessionCalendar;
  feedState: FeedState;
  connected: boolean;
  backfillVerified: boolean;
  hasCandleGap: boolean;
  staleReason: FeedStaleReason | null;
  asOfUtcMs: number;
  lastActivityUtcMs: number;
  lastBackfillUtcMs: number | null;
  lastTransitionUtcMs: number;
  readonly watchedTimeframes: Set<Timeframe>;
  readonly lastClosedOpenByTf: Map<Timeframe, number>;
}

const DEFAULT_STALE_SILENCE_MS = 15_000;
const DEFAULT_CANDLE_BOUNDARY_GRACE_MS = 5_000;

/**
 * Deterministic 3-state per-symbol `FeedHealth` monitor (`ARCHITECTURE.md §7`).
 * Strictly uses injected `Clock` (`nowUtcMs()`, zero raw `Date.now()`):
 * - Boots fail-closed in `STALE` until connected + verified backfill (unless configured open).
 * - Trips to `STALE` on disconnect, >15s heartbeat/tick silence, or >5s missed closed candle boundary.
 * - Transitions to `MARKET_CLOSED` per `SessionCalendar` without false `STALE` warnings.
 * - Auto-recovers to `HEALTHY` once transport is connected and fresh ticks / gap-free backfill succeed.
 */
export class FeedHealthMonitor {
  readonly #clock: Clock;
  readonly #staleSilenceThresholdMs: number;
  readonly #staleCandleBoundaryGraceMs: number;
  readonly #onTransition: ((transition: FeedHealthTransition) => void) | undefined;
  readonly #entries = new Map<string, MonitoredSymbolEntry>();

  constructor(options: FeedHealthMonitorOptions) {
    this.#clock = options.clock;
    this.#staleSilenceThresholdMs = options.staleSilenceThresholdMs ?? DEFAULT_STALE_SILENCE_MS;
    this.#staleCandleBoundaryGraceMs =
      options.staleCandleBoundaryGraceMs ?? DEFAULT_CANDLE_BOUNDARY_GRACE_MS;
    this.#onTransition = options.onTransition;
  }

  registerSymbol(symbol: string, options: RegisterFeedSymbolOptions): void {
    const normalized = symbol.toUpperCase();
    const nowUtcMs = this.#clock.nowUtcMs();
    const initialState: FeedState = options.initialState ?? 'STALE';
    const connected = options.connected ?? initialState === 'HEALTHY';
    const backfillVerified = options.backfillVerified ?? initialState === 'HEALTHY';

    this.#entries.set(normalized, {
      symbol: normalized,
      source: options.source,
      isMock: options.isMock,
      calendar: options.calendar,
      feedState: initialState,
      connected,
      backfillVerified,
      hasCandleGap: false,
      staleReason: initialState === 'STALE' ? 'boot_fail_closed' : null,
      asOfUtcMs: initialState === 'HEALTHY' ? nowUtcMs : 0,
      lastActivityUtcMs: initialState === 'HEALTHY' ? nowUtcMs : 0,
      lastBackfillUtcMs: null,
      lastTransitionUtcMs: nowUtcMs,
      watchedTimeframes: new Set(options.watchedTimeframes ?? ['15m']),
      lastClosedOpenByTf: new Map(),
    });
  }

  setWatchedTimeframes(symbol: string, timeframes: readonly Timeframe[]): void {
    const entry = this.#entries.get(symbol.toUpperCase());
    if (!entry) {
      return;
    }
    entry.watchedTimeframes.clear();
    for (const tf of timeframes) {
      entry.watchedTimeframes.add(tf);
    }
    if (entry.watchedTimeframes.size === 0) {
      entry.watchedTimeframes.add('15m');
    }
  }

  setConnected(symbolOrAll: string | 'ALL', connected: boolean, nowUtcMs?: number): void {
    const ts = nowUtcMs ?? this.#clock.nowUtcMs();
    const targets =
      symbolOrAll === 'ALL'
        ? Array.from(this.#entries.values())
        : [this.#entries.get(symbolOrAll.toUpperCase())].filter(
            (e): e is MonitoredSymbolEntry => e !== undefined,
          );

    for (const entry of targets) {
      entry.connected = connected;
      if (connected) {
        entry.lastActivityUtcMs = ts;
        if (
          entry.staleReason === 'stream_disconnected' ||
          entry.staleReason === 'boot_fail_closed'
        ) {
          entry.staleReason = null;
        }
      } else {
        entry.staleReason = 'stream_disconnected';
      }
      this.#recomputeEntry(entry, ts);
    }
  }

  recordHeartbeat(symbolOrAll: string | 'ALL', nowUtcMs?: number): void {
    const ts = nowUtcMs ?? this.#clock.nowUtcMs();
    const targets =
      symbolOrAll === 'ALL'
        ? Array.from(this.#entries.values())
        : [this.#entries.get(symbolOrAll.toUpperCase())].filter(
            (e): e is MonitoredSymbolEntry => e !== undefined,
          );

    for (const entry of targets) {
      entry.lastActivityUtcMs = Math.max(entry.lastActivityUtcMs, ts);
      entry.asOfUtcMs = Math.max(entry.asOfUtcMs, ts);
      if (entry.staleReason === 'heartbeat_timeout') {
        entry.staleReason = null;
      }
      this.#recomputeEntry(entry, ts);
    }
  }

  recordTick(
    symbol: string,
    tf: Timeframe,
    candle: Pick<Candle, 'openTimeUtcMs' | 'isClosed'>,
    nowUtcMs?: number,
  ): void {
    const entry = this.#entries.get(symbol.toUpperCase());
    if (!entry) {
      return;
    }
    const ts = nowUtcMs ?? this.#clock.nowUtcMs();
    entry.lastActivityUtcMs = Math.max(entry.lastActivityUtcMs, ts);
    entry.asOfUtcMs = Math.max(entry.asOfUtcMs, ts);
    entry.watchedTimeframes.add(tf);

    if (candle.isClosed) {
      const prevClosed = entry.lastClosedOpenByTf.get(tf);
      if (prevClosed === undefined || candle.openTimeUtcMs > prevClosed) {
        entry.lastClosedOpenByTf.set(tf, candle.openTimeUtcMs);
      }
      if (entry.staleReason === 'missing_candle_interval' && !entry.hasCandleGap) {
        entry.staleReason = null;
      }
    }

    if (entry.staleReason === 'heartbeat_timeout') {
      entry.staleReason = null;
    }
    this.#recomputeEntry(entry, ts);
  }

  recordClosedCandlePointer(symbol: string, tf: Timeframe, openTimeUtcMs: number): void {
    const entry = this.#entries.get(symbol.toUpperCase());
    if (!entry) {
      return;
    }
    const prevClosed = entry.lastClosedOpenByTf.get(tf);
    if (prevClosed === undefined || openTimeUtcMs > prevClosed) {
      entry.lastClosedOpenByTf.set(tf, openTimeUtcMs);
    }
  }

  getLastClosedOpenTime(symbol: string, tf: Timeframe): number | undefined {
    return this.#entries.get(symbol.toUpperCase())?.lastClosedOpenByTf.get(tf);
  }

  recordBackfillVerified(symbolOrAll: string | 'ALL', nowUtcMs?: number): void {
    const ts = nowUtcMs ?? this.#clock.nowUtcMs();
    const targets =
      symbolOrAll === 'ALL'
        ? Array.from(this.#entries.values())
        : [this.#entries.get(symbolOrAll.toUpperCase())].filter(
            (e): e is MonitoredSymbolEntry => e !== undefined,
          );

    for (const entry of targets) {
      entry.backfillVerified = true;
      entry.hasCandleGap = false;
      entry.lastBackfillUtcMs = ts;
      entry.lastActivityUtcMs = Math.max(entry.lastActivityUtcMs, ts);
      entry.asOfUtcMs = Math.max(entry.asOfUtcMs, ts);
      if (
        entry.staleReason === 'backfill_failed' ||
        entry.staleReason === 'missing_candle_interval' ||
        entry.staleReason === 'boot_fail_closed' ||
        entry.staleReason === 'rate_limited_ban'
      ) {
        entry.staleReason = null;
      }
      this.#recomputeEntry(entry, ts);
    }
  }

  markStale(
    symbolOrAll: string | 'ALL',
    reason: Exclude<FeedStaleReason, 'boot_fail_closed'>,
    nowUtcMs?: number,
  ): void {
    const ts = nowUtcMs ?? this.#clock.nowUtcMs();
    const targets =
      symbolOrAll === 'ALL'
        ? Array.from(this.#entries.values())
        : [this.#entries.get(symbolOrAll.toUpperCase())].filter(
            (e): e is MonitoredSymbolEntry => e !== undefined,
          );

    for (const entry of targets) {
      if (reason === 'missing_candle_interval') {
        entry.hasCandleGap = true;
      } else if (reason === 'backfill_failed' || reason === 'rate_limited_ban') {
        entry.backfillVerified = false;
      } else if (reason === 'stream_disconnected') {
        entry.connected = false;
      }
      entry.staleReason = reason;
      this.#recomputeEntry(entry, ts);
    }
  }

  evaluateSymbol(symbol: string, nowUtcMs?: number): DataProvenance {
    const normalized = symbol.toUpperCase();
    const entry = this.#entries.get(normalized);
    if (!entry) {
      return {
        source: 'unknown',
        isMock: false,
        feedState: 'STALE',
        asOfUtcMs: 0,
      };
    }
    const ts = nowUtcMs ?? this.#clock.nowUtcMs();
    this.#recomputeEntry(entry, ts);
    return this.#toProvenance(entry);
  }

  evaluateAll(nowUtcMs?: number): Record<string, DataProvenance> {
    const ts = nowUtcMs ?? this.#clock.nowUtcMs();
    const out: Record<string, DataProvenance> = {};
    for (const entry of this.#entries.values()) {
      this.#recomputeEntry(entry, ts);
      out[entry.symbol] = this.#toProvenance(entry);
    }
    return out;
  }

  getProvenance(symbol: string): DataProvenance {
    return this.evaluateSymbol(symbol);
  }

  getSnapshot(symbol: string): FeedHealthSnapshot | null {
    const entry = this.#entries.get(symbol.toUpperCase());
    if (!entry) {
      return null;
    }
    const ts = this.#clock.nowUtcMs();
    this.#recomputeEntry(entry, ts);
    return {
      symbol: entry.symbol,
      provenance: this.#toProvenance(entry),
      connected: entry.connected,
      backfillVerified: entry.backfillVerified,
      hasCandleGap: entry.hasCandleGap,
      staleReason: entry.staleReason,
      lastActivityUtcMs: entry.lastActivityUtcMs,
      lastBackfillUtcMs: entry.lastBackfillUtcMs,
      lastTransitionUtcMs: entry.lastTransitionUtcMs,
    };
  }

  /**
   * Returns the earliest UTC timestamp when any currently `HEALTHY` symbol would
   * trip `STALE` due to heartbeat timeout or missed candle boundary, or `null` if none.
   */
  getNextDeadlineUtcMs(): number | null {
    let earliest: number | null = null;
    for (const entry of this.#entries.values()) {
      if (entry.feedState !== 'HEALTHY' || !entry.connected) {
        continue;
      }
      if (entry.lastActivityUtcMs > 0) {
        const silenceDeadline = entry.lastActivityUtcMs + this.#staleSilenceThresholdMs + 1;
        earliest = earliest === null ? silenceDeadline : Math.min(earliest, silenceDeadline);
      }
      for (const tf of entry.watchedTimeframes) {
        const lastClosedOpen = entry.lastClosedOpenByTf.get(tf);
        if (lastClosedOpen !== undefined) {
          const stepMs = timeframeDurationMs(tf);
          const boundaryDeadline =
            lastClosedOpen + 2 * stepMs + this.#staleCandleBoundaryGraceMs + 1;
          earliest = earliest === null ? boundaryDeadline : Math.min(earliest, boundaryDeadline);
        }
      }
    }
    return earliest;
  }

  #recomputeEntry(entry: MonitoredSymbolEntry, nowUtcMs: number): void {
    const previousState = entry.feedState;
    let nextState: FeedState;
    let nextReason: FeedStaleReason | null;

    if (!entry.calendar.isMarketOpen(nowUtcMs)) {
      nextState = 'MARKET_CLOSED';
      nextReason = null;
    } else if (!entry.connected) {
      nextState = 'STALE';
      nextReason =
        entry.staleReason === 'boot_fail_closed' ? 'boot_fail_closed' : 'stream_disconnected';
    } else if (entry.hasCandleGap) {
      nextState = 'STALE';
      nextReason = 'missing_candle_interval';
    } else if (!entry.backfillVerified) {
      nextState = 'STALE';
      nextReason = entry.staleReason ?? 'backfill_failed';
    } else if (entry.staleReason === 'rate_limited_ban') {
      nextState = 'STALE';
      nextReason = 'rate_limited_ban';
    } else if (
      entry.lastActivityUtcMs > 0 &&
      nowUtcMs - entry.lastActivityUtcMs > this.#staleSilenceThresholdMs
    ) {
      nextState = 'STALE';
      nextReason = 'heartbeat_timeout';
    } else if (this.#hasMissedCandleBoundary(entry, nowUtcMs)) {
      nextState = 'STALE';
      nextReason = 'missing_candle_interval';
    } else {
      nextState = 'HEALTHY';
      nextReason = null;
    }

    entry.feedState = nextState;
    entry.staleReason = nextReason;

    if (previousState !== nextState) {
      entry.lastTransitionUtcMs = nowUtcMs;
      this.#onTransition?.({
        symbol: entry.symbol,
        source: entry.source,
        previousState,
        nextState,
        staleReason: nextReason,
        provenance: this.#toProvenance(entry),
        transitionedAtUtcMs: nowUtcMs,
      });
    }
  }

  #hasMissedCandleBoundary(entry: MonitoredSymbolEntry, nowUtcMs: number): boolean {
    for (const tf of entry.watchedTimeframes) {
      const lastClosedOpen = entry.lastClosedOpenByTf.get(tf);
      if (lastClosedOpen !== undefined) {
        const stepMs = timeframeDurationMs(tf);
        const nextExpectedClose = lastClosedOpen + 2 * stepMs;
        if (nowUtcMs > nextExpectedClose + this.#staleCandleBoundaryGraceMs) {
          return true;
        }
      }
    }
    return false;
  }

  #toProvenance(entry: MonitoredSymbolEntry): DataProvenance {
    return {
      source: entry.source,
      isMock: entry.isMock,
      feedState: entry.feedState,
      asOfUtcMs: entry.asOfUtcMs,
    };
  }
}
