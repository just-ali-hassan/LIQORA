import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  DisarmEmergencyStopRequestSchema,
  ERROR_HTTP_STATUS,
  ErrorCodeSchema,
  FEATURE_FLAGS,
  InstrumentSchema,
  MarketCandlesResponseSchema,
  RiskStateSchema,
  SystemStatusSchema,
  WsClientFrameSchema,
  WsServerFrameSchema,
} from '../index.js';

describe('@liqora/contracts', () => {
  it('validates mandatory provenance block in market candles response', () => {
    const parsed = MarketCandlesResponseSchema.safeParse({
      symbol: 'BTCUSDT',
      tf: '15m',
      provenance: {
        source: 'mock-seeded',
        isMock: true,
        feedState: 'HEALTHY',
        asOfUtcMs: 1765479900000,
      },
      candles: [
        {
          openTimeUtcMs: 1765479000000,
          closeTimeUtcMs: 1765479900000,
          open: '94210.50',
          high: '94380.00',
          low: '94150.25',
          close: '94312.75',
          volume: '142.8391',
          isClosed: true,
        },
      ],
    });
    expect(parsed.success).toBe(true);
  });

  it('rejects mock provider in persisted InstrumentSchema', () => {
    const parsed = InstrumentSchema.safeParse({
      provider: 'mock',
      symbol: 'BTCUSDT',
      assetClass: 'CRYPTO',
      priceScale: 2,
      qtyScale: 4,
      tickSize: '0.01',
      stepSize: '0.0001',
      sessionProfile: 'CRYPTO_24_7',
      isWatchlist: true,
      isEnabled: true,
      updatedUtcMs: 1765480000000,
    });
    expect(parsed.success).toBe(false);
  });

  it('enforces exact DISARM phrase on DisarmEmergencyStopRequestSchema', () => {
    expect(
      DisarmEmergencyStopRequestSchema.safeParse({
        confirmationPhrase: 'DISARM',
        reason: 'Verified feed recovery',
      }).success,
    ).toBe(true);

    expect(
      DisarmEmergencyStopRequestSchema.safeParse({
        confirmationPhrase: 'disarm',
        reason: 'Verified feed recovery',
      }).success,
    ).toBe(false);
  });

  it('validates SystemStatusSchema and RiskStateSchema defaults', () => {
    expect(
      SystemStatusSchema.safeParse({
        mode: 'SIGNAL',
        liveTradingEnabled: false,
        autoTradingGate: false,
        emergencyStop: {
          engaged: false,
          closeOpenPositionsOnStop: false,
        },
        watchdog: {
          status: 'OK',
          storageIntegrity: 'OK',
          aiStatus: 'DETERMINISTIC_ONLY',
        },
        feeds: {
          BTCUSDT: {
            source: 'mock-seeded',
            isMock: true,
            feedState: 'HEALTHY',
            asOfUtcMs: 1765480000000,
          },
        },
        lanModeEnabled: false,
      }).success,
    ).toBe(true);

    expect(
      RiskStateSchema.safeParse({
        scope: 'PAPER',
        emergencyStopEngaged: false,
        emergencyStopReason: null,
        emergencyStopAtUtcMs: null,
        closeOpenPositionsOnStop: false,
        dailyRealizedPnl: '0',
        dailyLossPct: 0,
        dailyTradeCount: 0,
        dailyWindowDateUtc: '2026-12-11',
        weeklyRealizedPnl: '0',
        weeklyLossPct: 0,
        weeklyWindowStartUtc: '2026-12-07',
        consecutiveLosses: 0,
        tiltLocked: false,
        tiltLockReason: null,
        tiltCooldownUntilUtcMs: null,
        updatedUtcMs: 1765480000000,
      }).success,
    ).toBe(true);
  });

  it('validates /ws client and server frames', () => {
    expect(
      WsClientFrameSchema.safeParse({
        v: 1,
        op: 'subscribe',
        topics: ['market:BTCUSDT:15m', 'overlays:BTCUSDT:15m', 'risk_state'],
      }).success,
    ).toBe(true);

    expect(
      WsServerFrameSchema.safeParse({
        v: 1,
        kind: 'error',
        topic: 'market:BTCUSDT:15m',
        code: 'RESYNC_REQUIRED',
        message: 'Pull snapshot',
        expectedSeq: 48,
      }).success,
    ).toBe(true);
  });

  it('maps every error code to an HTTP status and exposes Phase 2 feature flags', () => {
    for (const code of ErrorCodeSchema.options) {
      expect(ERROR_HTTP_STATUS[code]).toBeGreaterThanOrEqual(400);
    }
    expect(FEATURE_FLAGS.LIVE_CHART_MOCK.enabled).toBe(true);
    expect(FEATURE_FLAGS.VERIFIED_MARKET_DATA.enabled).toBe(true);
    expect(FEATURE_FLAGS.DETERMINISTIC_SMC_ENGINE.enabled).toBe(false);
    expect(FEATURE_FLAGS.APPROVAL_EXECUTION.plannedLabel).toBe('Planned — Phase 8');
    expect(DEFAULT_SETTINGS.risk_limits.minRiskRewardRatio).toBe(2.0);
  });
});
