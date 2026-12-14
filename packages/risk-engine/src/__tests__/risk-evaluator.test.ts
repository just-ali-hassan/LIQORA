import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RISK_ENGINE_CONFIG,
  type EmergencyStopState,
  type RiskAccountSnapshot,
  type RiskEngineConfig,
  type RiskMarketSnapshot,
  type RiskOrderIntent,
} from '@liqora/contracts';
import {
  canonicalizeJson,
  createInitialEmergencyStopState,
  divScaled,
  evaluateRisk,
  formatScaledBigInt,
  mulScaled,
  parseDecimalToScaledBigInt,
  quantizeScaled,
  tryParseDecimalToScaledBigInt,
} from '../index.js';

const NOW_UTC = 1_765_480_000_000;

function makeHealthyMarket(overrides?: Partial<RiskMarketSnapshot>): RiskMarketSnapshot {
  return {
    symbol: 'BTCUSDT',
    feedState: 'HEALTHY',
    lastFeedUpdateUtcMs: NOW_UTC - 1000,
    markPrice: '94000.00',
    clockDriftMs: 50,
    ...overrides,
  };
}

function makeHealthyAccount(overrides?: Partial<RiskAccountSnapshot>): RiskAccountSnapshot {
  return {
    equity: '10000.00',
    balance: '10000.00',
    freeMargin: '10000.00',
    peakEquity: '10000.00',
    openPositionsCount: 0,
    openRiskAmount: '0.00',
    openRiskPct: 0,
    symbolNotionalExposureBySymbol: {},
    dailyLossPct: 0,
    weeklyLossPct: 0,
    dailyTradeCount: 0,
    consecutiveLosses: 0,
    tiltLocked: false,
    tiltCooldownUntilUtcMs: null,
    ...overrides,
  };
}

function makeValidBuyIntent(overrides?: Partial<RiskOrderIntent>): RiskOrderIntent {
  return {
    idempotencyKey: 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0J9',
    signalId: '01JEZ9W8R0A7V5T4Q3N2M1K0JA',
    strategyId: 'smc-ict-baseline',
    symbol: 'BTCUSDT',
    side: 'BUY',
    orderType: 'LIMIT',
    entryPrice: '90000.00',
    stopLoss: '88000.00',
    takeProfit: '95000.00', // 5000 / 2000 = 2.5 R:R
    executionTarget: 'testnet',
    priceScale: 2,
    qtyScale: 4,
    moneyScale: 2,
    ...overrides,
  };
}

const DISARMED_ESTOP: EmergencyStopState = createInitialEmergencyStopState();

describe('@liqora/risk-engine BigInt decimal helpers', () => {
  it('parses, multiplies, divides, rounds, and canonicalizes deterministically', () => {
    expect(tryParseDecimalToScaledBigInt('not-a-number')).toBeNull();
    expect(() => parseDecimalToScaledBigInt('NaN')).toThrow();
    expect(formatScaledBigInt(parseDecimalToScaledBigInt('-12.345', 12), 2)).toBe('-12.35');
    expect(formatScaledBigInt(parseDecimalToScaledBigInt('42.5', 12), 0)).toBe('43');
    expect(formatScaledBigInt(parseDecimalToScaledBigInt('1.5', 12), 12)).toBe('1.500000000000');
    expect(mulScaled(0n, 100n)).toBe(0n);
    expect(divScaled(100n, 0n)).toBe(0n);
    expect(divScaled(-2_000_000_000_000n, 1_000_000_000_000n)).toBe(-2_000_000_000_000n);
    expect(quantizeScaled(-1_234_567_890_123n, 2)).toBe(-1_230_000_000_000n);
    expect(canonicalizeJson({ b: 1, a: undefined, c: [1, undefined, { y: 2, x: 1 }] })).toBe(
      '{"b":1,"c":[1,null,{"x":1,"y":2}]}',
    );
  });
});

describe('@liqora/risk-engine evaluateRisk', () => {
  it('sizes a golden BUY trade strictly within 1% worst-case risk including spread/fee/slippage', () => {
    const verdict = evaluateRisk({
      intent: makeValidBuyIntent(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });

    expect(verdict.verdict).toBe('ALLOWED');
    expect(verdict.vetoReasons).toEqual([]);
    expect(verdict.rrRatio).toBe(2.5);
    expect(Number(verdict.recommendedQty)).toBeGreaterThan(0);
    expect(verdict.riskPercent).toBeLessThanOrEqual(DEFAULT_RISK_ENGINE_CONFIG.maxRiskPerTradePct);
    expect(verdict.worstCaseLossAmount).toBe(verdict.riskAmount);
    expect(Number(verdict.worstCaseLossAmount)).toBeLessThanOrEqual(100.0);
  });

  it('sizes a golden SELL trade strictly within risk and exposure limits', () => {
    const verdict = evaluateRisk({
      intent: makeValidBuyIntent({
        side: 'SELL',
        entryPrice: '90000.00',
        stopLoss: '92000.00',
        takeProfit: '85000.00',
      }),
      account: makeHealthyAccount(),
      market: makeHealthyMarket(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });

    expect(verdict.verdict).toBe('ALLOWED');
    expect(verdict.vetoReasons).toEqual([]);
    expect(verdict.rrRatio).toBe(2.5);
    expect(verdict.riskPercent).toBeLessThanOrEqual(1.0);
  });

  it('vetoes E_STOP_ACTIVE even when all other inputs are valid', () => {
    const engaged = createInitialEmergencyStopState({
      engaged: true,
      reason: 'Owner 1-tap kill',
      source: 'OWNER_UI',
      engagedAtUtc: NOW_UTC - 500,
    });
    const verdict = evaluateRisk({
      intent: makeValidBuyIntent(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket(),
      emergencyStop: engaged,
      nowUtcMs: NOW_UTC,
    });

    expect(verdict.verdict).toBe('VETOED');
    expect(verdict.vetoReasons).toContain('E_STOP_ACTIVE');
  });

  it('vetoes LIVE_LOCKED when executionTarget is live and liveTradingEnabled=false or gate OFF', () => {
    const v1 = evaluateRisk({
      intent: makeValidBuyIntent({ executionTarget: 'live' }),
      account: makeHealthyAccount(),
      market: makeHealthyMarket(),
      config: { liveTradingEnabled: false, autoTradingGate: true },
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(v1.verdict).toBe('VETOED');
    expect(v1.vetoReasons).toContain('LIVE_LOCKED');

    const v2 = evaluateRisk({
      intent: makeValidBuyIntent({ executionTarget: 'live' }),
      account: makeHealthyAccount(),
      market: makeHealthyMarket(),
      config: { liveTradingEnabled: true, autoTradingGate: false },
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(v2.verdict).toBe('VETOED');
    expect(v2.vetoReasons).toContain('LIVE_LOCKED');

    const v3 = evaluateRisk({
      intent: makeValidBuyIntent({ executionTarget: 'live' }),
      account: makeHealthyAccount({
        equity: '100000.00',
        balance: '100000.00',
        freeMargin: '100000.00',
        peakEquity: '100000.00',
      }),
      market: makeHealthyMarket(),
      config: { liveTradingEnabled: true, autoTradingGate: true },
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(v3.verdict).toBe('ALLOWED');
  });

  it('vetoes DAILY_LOSS_CAP on daily loss pct or daily trade count breach', () => {
    const vLoss = evaluateRisk({
      intent: makeValidBuyIntent(),
      account: makeHealthyAccount({ dailyLossPct: 3.0 }),
      market: makeHealthyMarket(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(vLoss.verdict).toBe('VETOED');
    expect(vLoss.vetoReasons).toContain('DAILY_LOSS_CAP');

    const vTrades = evaluateRisk({
      intent: makeValidBuyIntent(),
      account: makeHealthyAccount({ dailyTradeCount: 5 }),
      market: makeHealthyMarket(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(vTrades.verdict).toBe('VETOED');
    expect(vTrades.vetoReasons).toContain('DAILY_LOSS_CAP');
  });

  it('vetoes MAX_DRAWDOWN on peak-to-trough drawdown or weekly loss breach', () => {
    const vDd = evaluateRisk({
      intent: makeValidBuyIntent(),
      account: makeHealthyAccount({ peakEquity: '10000.00', equity: '8999.00' }),
      market: makeHealthyMarket(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(vDd.verdict).toBe('VETOED');
    expect(vDd.vetoReasons).toContain('MAX_DRAWDOWN');

    const vWeekly = evaluateRisk({
      intent: makeValidBuyIntent(),
      account: makeHealthyAccount({ weeklyLossPct: 6.0 }),
      market: makeHealthyMarket(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(vWeekly.verdict).toBe('VETOED');
    expect(vWeekly.vetoReasons).toContain('MAX_DRAWDOWN');
  });

  it('vetoes MAX_OPEN_POSITIONS when openPositionsCount >= maxConcurrentOpenPositions', () => {
    const verdict = evaluateRisk({
      intent: makeValidBuyIntent(),
      account: makeHealthyAccount({ openPositionsCount: 3 }),
      market: makeHealthyMarket(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(verdict.verdict).toBe('VETOED');
    expect(verdict.vetoReasons).toContain('MAX_OPEN_POSITIONS');
  });

  it('vetoes MAX_SYMBOL_EXPOSURE when projected symbol notional exceeds cap', () => {
    const verdict = evaluateRisk({
      intent: makeValidBuyIntent({ requestedQty: '0.0300' }), // ~2700 notional = 27% > 25%
      account: makeHealthyAccount({
        symbolNotionalExposureBySymbol: { BTCUSDT: '500.00' },
      }),
      market: makeHealthyMarket(),
      config: { maxSymbolExposurePct: 25 },
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(verdict.verdict).toBe('VETOED');
    expect(verdict.vetoReasons).toContain('MAX_SYMBOL_EXPOSURE');
  });

  it('vetoes MAX_RISK_PER_TRADE when requested qty/riskPct exceeds cap or equity cannot fund 1 qty step', () => {
    const vOverQty = evaluateRisk({
      intent: makeValidBuyIntent({ requestedQty: '0.1000' }), // 0.1 * 2000 = $200 > $100 (1%)
      account: makeHealthyAccount(),
      market: makeHealthyMarket(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(vOverQty.verdict).toBe('VETOED');
    expect(vOverQty.vetoReasons).toContain('MAX_RISK_PER_TRADE');

    const vOverOpenRisk = evaluateRisk({
      intent: makeValidBuyIntent(),
      account: makeHealthyAccount({ openRiskPct: 2.4 }),
      market: makeHealthyMarket(),
      config: { maxConcurrentOpenRiskPct: 2.5 },
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(vOverOpenRisk.verdict).toBe('VETOED');
    expect(vOverOpenRisk.vetoReasons).toContain('MAX_RISK_PER_TRADE');

    const vTinyAccount = evaluateRisk({
      intent: makeValidBuyIntent({ qtyScale: 0 }),
      account: makeHealthyAccount({
        equity: '100.00',
        balance: '100.00',
        freeMargin: '100.00',
        peakEquity: '100.00',
      }),
      market: makeHealthyMarket(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(vTinyAccount.verdict).toBe('VETOED');
    expect(vTinyAccount.vetoReasons).toContain('MAX_RISK_PER_TRADE');
  });

  it('vetoes MIN_RR_VIOLATION when R:R is below configured minimum', () => {
    const verdict = evaluateRisk({
      intent: makeValidBuyIntent({
        entryPrice: '90000.00',
        stopLoss: '88000.00',
        takeProfit: '93000.00', // 1.5 R:R < 2.0
      }),
      account: makeHealthyAccount(),
      market: makeHealthyMarket(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(verdict.verdict).toBe('VETOED');
    expect(verdict.vetoReasons).toContain('MIN_RR_VIOLATION');
    expect(verdict.rrRatio).toBe(1.5);
  });

  it('vetoes TILT_LOCKOUT on tilt flag, active cooldown, or consecutive losses', () => {
    const v1 = evaluateRisk({
      intent: makeValidBuyIntent(),
      account: makeHealthyAccount({ tiltLocked: true }),
      market: makeHealthyMarket(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(v1.vetoReasons).toContain('TILT_LOCKOUT');

    const v2 = evaluateRisk({
      intent: makeValidBuyIntent(),
      account: makeHealthyAccount({ tiltCooldownUntilUtcMs: NOW_UTC + 60_000 }),
      market: makeHealthyMarket(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(v2.vetoReasons).toContain('TILT_LOCKOUT');

    const v3 = evaluateRisk({
      intent: makeValidBuyIntent(),
      account: makeHealthyAccount({ consecutiveLosses: 3 }),
      market: makeHealthyMarket(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(v3.vetoReasons).toContain('TILT_LOCKOUT');
  });

  it('vetoes STALE_MARKET_DATA on stale feed, market closed, clock drift, or symbol mismatch', () => {
    const vStale = evaluateRisk({
      intent: makeValidBuyIntent(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket({ feedState: 'STALE' }),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(vStale.vetoReasons).toContain('STALE_MARKET_DATA');

    const vClosed = evaluateRisk({
      intent: makeValidBuyIntent(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket({ feedState: 'MARKET_CLOSED' }),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(vClosed.vetoReasons).toContain('STALE_MARKET_DATA');

    const vAged = evaluateRisk({
      intent: makeValidBuyIntent(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket({ lastFeedUpdateUtcMs: NOW_UTC - 20_000 }),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(vAged.vetoReasons).toContain('STALE_MARKET_DATA');

    const vDrift = evaluateRisk({
      intent: makeValidBuyIntent(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket({ clockDriftMs: 2000 }),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(vDrift.vetoReasons).toContain('STALE_MARKET_DATA');
  });

  it('vetoes INVALID_SL_TP on wrong-side SL/TP, zero/negative equity, or invalid whitelist', () => {
    const vWrongBuySl = evaluateRisk({
      intent: makeValidBuyIntent({ side: 'BUY', entryPrice: '90000.00', stopLoss: '91000.00' }),
      account: makeHealthyAccount(),
      market: makeHealthyMarket(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(vWrongBuySl.vetoReasons).toContain('INVALID_SL_TP');

    const vWrongSellTp = evaluateRisk({
      intent: makeValidBuyIntent({
        side: 'SELL',
        entryPrice: '90000.00',
        stopLoss: '92000.00',
        takeProfit: '91000.00',
      }),
      account: makeHealthyAccount(),
      market: makeHealthyMarket(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(vWrongSellTp.vetoReasons).toContain('INVALID_SL_TP');

    const vZeroEq = evaluateRisk({
      intent: makeValidBuyIntent(),
      account: makeHealthyAccount({ equity: '0.00', balance: '0.00', freeMargin: '0.00' }),
      market: makeHealthyMarket(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(vZeroEq.vetoReasons).toContain('INVALID_SL_TP');

    const vWhitelist = evaluateRisk({
      intent: makeValidBuyIntent(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket(),
      config: {
        requireWhitelistedSymbol: true,
        allowedSymbols: ['ETHUSDT'],
      } as Partial<RiskEngineConfig>,
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(vWhitelist.vetoReasons).toContain('INVALID_SL_TP');
  });

  it('vetoes DUPLICATE_IDEMPOTENCY_KEY when key already exists', () => {
    const key = 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0J9';
    const verdict = evaluateRisk({
      intent: makeValidBuyIntent({ idempotencyKey: key }),
      account: makeHealthyAccount(),
      market: makeHealthyMarket(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
      knownIdempotencyKeys: new Set([key]),
    });
    expect(verdict.verdict).toBe('VETOED');
    expect(verdict.vetoReasons).toContain('DUPLICATE_IDEMPOTENCY_KEY');
  });

  it('fails closed on invalid config, negative timestamp, symbol mismatch, unknownOrderLock, and disabled testnet', () => {
    const vBadCfg = evaluateRisk({
      intent: makeValidBuyIntent(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket(),
      config: { maxRiskPerTradePct: -1 },
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(vBadCfg.verdict).toBe('VETOED');
    expect(vBadCfg.vetoReasons).toContain('INVALID_SL_TP');

    const vBadNow = evaluateRisk({
      intent: makeValidBuyIntent(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: -5,
    });
    expect(vBadNow.vetoReasons).toContain('STALE_MARKET_DATA');

    const vSymMismatch = evaluateRisk({
      intent: makeValidBuyIntent(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket({ symbol: 'ETHUSDT' }),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(vSymMismatch.vetoReasons).toContain('STALE_MARKET_DATA');

    const vUnknownLock = evaluateRisk({
      intent: makeValidBuyIntent(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket(),
      config: { unknownOrderLockActive: true },
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(vUnknownLock.vetoReasons).toContain('LIVE_LOCKED');

    const vTestnetDisabled = evaluateRisk({
      intent: makeValidBuyIntent(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket(),
      config: { testnetTradingEnabled: false },
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(vTestnetDisabled.vetoReasons).toContain('LIVE_LOCKED');

    const vBadRequestedRisk = evaluateRisk({
      intent: makeValidBuyIntent({ requestedRiskPct: 2.5 }),
      account: makeHealthyAccount(),
      market: makeHealthyMarket(),
      config: { maxRiskPerTradePct: 1.0 },
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(vBadRequestedRisk.vetoReasons).toContain('MAX_RISK_PER_TRADE');
  });
});
