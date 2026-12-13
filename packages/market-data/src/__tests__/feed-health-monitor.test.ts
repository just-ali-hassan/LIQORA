import { describe, expect, it } from 'vitest';
import type { Clock } from '@liqora/contracts';
import {
  FeedHealthMonitor,
  timeframeDurationMs,
  type FeedHealthTransition,
  type SessionCalendar,
} from '../index.js';

class VirtualClock implements Clock {
  #nowUtcMs: number;
  constructor(initialUtcMs: number) {
    this.#nowUtcMs = initialUtcMs;
  }
  nowUtcMs(): number {
    return this.#nowUtcMs;
  }
  advanceBy(ms: number): void {
    this.#nowUtcMs += ms;
  }
}

describe('@liqora/market-data FeedHealthMonitor', () => {
  const step15m = timeframeDurationMs('15m');
  const baseOpenUtcMs = Date.UTC(2026, 11, 13, 10, 0, 0);

  it('starts fail-closed STALE, transitions to HEALTHY after connect+backfill, trips STALE on disconnect/silence/missed-candle, and auto-recovers', () => {
    const clock = new VirtualClock(baseOpenUtcMs + step15m + 1_000);
    const transitions: FeedHealthTransition[] = [];
    const calendar: SessionCalendar = {
      symbol: 'BTCUSDT',
      sessionProfile: 'CRYPTO_24_7',
      hasScheduledClosures: false,
      isMarketOpen: () => true,
      nextOpenUtcMs: () => null,
    };

    const monitor = new FeedHealthMonitor({
      clock,
      staleSilenceThresholdMs: 15_000,
      staleCandleBoundaryGraceMs: 5_000,
      onTransition: (t) => transitions.push(t),
    });

    monitor.registerSymbol('BTCUSDT', {
      source: 'binance-public',
      isMock: false,
      calendar,
      initialState: 'STALE',
      connected: false,
      backfillVerified: false,
      watchedTimeframes: ['15m'],
    });

    // 1. Fail-closed at boot
    expect(monitor.getProvenance('BTCUSDT').feedState).toBe('STALE');
    expect(monitor.getSnapshot('BTCUSDT')?.staleReason).toBe('boot_fail_closed');

    // 2. Connect + backfill -> HEALTHY
    monitor.setConnected('BTCUSDT', true);
    monitor.recordClosedCandlePointer('BTCUSDT', '15m', baseOpenUtcMs);
    monitor.recordBackfillVerified('BTCUSDT');
    expect(monitor.getProvenance('BTCUSDT').feedState).toBe('HEALTHY');
    expect(transitions.at(-1)?.nextState).toBe('HEALTHY');

    // 3. Heartbeat timeout (>15s silence) -> STALE, then fresh tick -> auto-recover HEALTHY
    clock.advanceBy(15_001);
    expect(monitor.evaluateSymbol('BTCUSDT').feedState).toBe('STALE');
    expect(monitor.getSnapshot('BTCUSDT')?.staleReason).toBe('heartbeat_timeout');

    monitor.recordTick('BTCUSDT', '15m', {
      openTimeUtcMs: baseOpenUtcMs + step15m,
      isClosed: false,
    });
    expect(monitor.getProvenance('BTCUSDT').feedState).toBe('HEALTHY');

    // 4. Stream disconnect -> STALE, then reconnect + backfill -> HEALTHY
    monitor.setConnected('BTCUSDT', false);
    expect(monitor.getProvenance('BTCUSDT').feedState).toBe('STALE');
    expect(monitor.getSnapshot('BTCUSDT')?.staleReason).toBe('stream_disconnected');

    clock.advanceBy(5_000);
    monitor.setConnected('BTCUSDT', true);
    monitor.recordBackfillVerified('BTCUSDT');
    expect(monitor.getProvenance('BTCUSDT').feedState).toBe('HEALTHY');

    // 5. Missing closed candle boundary (>5s past expected close) -> STALE, then closed candle -> HEALTHY
    const expectedClose = baseOpenUtcMs + 2 * step15m;
    clock.advanceBy(expectedClose + 5_001 - clock.nowUtcMs());
    // Keep heartbeat fresh so we isolate the missing candle boundary rule
    monitor.recordHeartbeat('BTCUSDT');
    expect(monitor.getProvenance('BTCUSDT').feedState).toBe('STALE');
    expect(monitor.getSnapshot('BTCUSDT')?.staleReason).toBe('missing_candle_interval');

    monitor.recordTick('BTCUSDT', '15m', {
      openTimeUtcMs: baseOpenUtcMs + step15m,
      isClosed: true,
    });
    expect(monitor.getProvenance('BTCUSDT').feedState).toBe('HEALTHY');
  });

  it('transitions cleanly to MARKET_CLOSED per SessionCalendar without false STALE alarms', () => {
    const clock = new VirtualClock(baseOpenUtcMs);
    let marketOpen = true;
    const calendar: SessionCalendar = {
      symbol: 'XAUUSD',
      sessionProfile: 'FX_NY_5PM',
      hasScheduledClosures: true,
      isMarketOpen: () => marketOpen,
      nextOpenUtcMs: () => baseOpenUtcMs + 60_000,
    };

    const monitor = new FeedHealthMonitor({ clock });
    monitor.registerSymbol('XAUUSD', {
      source: 'exness-mt5',
      isMock: false,
      calendar,
      initialState: 'HEALTHY',
      connected: true,
      backfillVerified: true,
    });

    expect(monitor.getProvenance('XAUUSD').feedState).toBe('HEALTHY');

    // Scheduled closure overrides silence -> MARKET_CLOSED (never false STALE)
    marketOpen = false;
    clock.advanceBy(45_000);
    expect(monitor.getProvenance('XAUUSD').feedState).toBe('MARKET_CLOSED');

    // Reopen with fresh heartbeat -> HEALTHY
    marketOpen = true;
    monitor.recordHeartbeat('XAUUSD');
    expect(monitor.getProvenance('XAUUSD').feedState).toBe('HEALTHY');
  });
});
