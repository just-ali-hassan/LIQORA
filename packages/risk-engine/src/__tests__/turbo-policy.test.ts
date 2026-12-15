import { describe, expect, it } from 'vitest';
import {
  ClientOrderIdSchema,
  MIN_TURBO_SOAK_APPROVAL_TRADES,
  MIN_TURBO_SOAK_DAYS,
  type EmergencyStopState,
  type RiskAccountSnapshot,
  type RiskEngineConfig,
  type RiskMarketSnapshot,
  type RiskOrderIntent,
  type TurboActiveStrategySnapshot,
  type TurboMarketProvenance,
  type TurboPolicyConfig,
  type TurboSignalContext,
} from '@liqora/contracts';
import {
  armTurboPolicy,
  computeTurboPolicyHash,
  createInitialEmergencyStopState,
  createInitialTurboArmingState,
  deriveDeterministicTurboClientOrderId,
  disarmTurboPolicy,
  evaluateTurboPolicy,
  isTurboSoakGateSatisfied,
  recordTurboDispatch,
} from '../index.js';

const NOW_UTC = 1_765_480_000_000;
const STRATEGY_HASH = 'c'.repeat(64);
const DRIFTED_HASH = 'd'.repeat(64);
const DISARMED_ESTOP: EmergencyStopState = createInitialEmergencyStopState();

function makeValidPolicy(overrides?: Partial<TurboPolicyConfig>): TurboPolicyConfig {
  return {
    allowedSymbols: ['BTCUSDT', 'ETHUSDT'],
    allowedTimeframes: ['15m', '1h'],
    minGrade: 'A',
    pinnedStrategyId: 'smc-ict-baseline',
    pinnedStrategyVersion: 1,
    pinnedStrategyHash: STRATEGY_HASH,
    maxOrdersPerDay: 3,
    maxConsecutiveLosses: 2,
    cooldownMinutes: 30,
    maxRiskPerTradePct: 0.5,
    maxDailyLossPct: 2.0,
    executionTarget: 'testnet',
    armTtlMs: 14_400_000,
    soakGate: {
      soakDaysCompleted: MIN_TURBO_SOAK_DAYS,
      completedApprovalTrades: MIN_TURBO_SOAK_APPROVAL_TRADES,
      unrecoveredUnknownOrders: 0,
      riskLimitBypasses: 0,
      auditChainFailures: 0,
      eStopInterruptionPassed: true,
      tiltAuditVerified: true,
      ownerAttestedAtUtc: NOW_UTC - 120_000,
    },
    armingAttestation: {
      confirmationPhrase: 'TURBO',
      attestedByOwner: true,
      attestedAtUtc: NOW_UTC - 60_000,
    },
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

function makeHealthyMarket(overrides?: Partial<RiskMarketSnapshot>): RiskMarketSnapshot {
  return {
    symbol: 'BTCUSDT',
    feedState: 'HEALTHY',
    lastFeedUpdateUtcMs: NOW_UTC - 500,
    markPrice: '90000.00',
    clockDriftMs: 40,
    ...overrides,
  };
}

function makeValidProvenance(overrides?: Partial<TurboMarketProvenance>): TurboMarketProvenance {
  return {
    source: 'binance-public-testnet',
    isMock: false,
    allowMockForTestnet: false,
    ...overrides,
  };
}

function makeActiveStrategy(
  overrides?: Partial<TurboActiveStrategySnapshot>,
): TurboActiveStrategySnapshot {
  return {
    strategyId: 'smc-ict-baseline',
    strategyVersion: 1,
    strategyHash: STRATEGY_HASH,
    isEnabled: true,
    ...overrides,
  };
}

function makeSignal(overrides?: Partial<TurboSignalContext>): TurboSignalContext {
  return {
    signalId: '01JEZ9W8R0A7V5T4Q3N2M1K0JA',
    strategyId: 'smc-ict-baseline',
    strategyVersion: 1,
    strategyHash: STRATEGY_HASH,
    symbol: 'BTCUSDT',
    timeframe: '15m',
    grade: 'A+',
    confirmedAtUtc: NOW_UTC - 1_000,
    ...overrides,
  };
}

function makeIntent(overrides?: Partial<RiskOrderIntent>): RiskOrderIntent {
  return {
    signalId: '01JEZ9W8R0A7V5T4Q3N2M1K0JA',
    strategyId: 'smc-ict-baseline',
    symbol: 'BTCUSDT',
    side: 'BUY',
    orderType: 'LIMIT',
    entryPrice: '90000.00',
    stopLoss: '88000.00',
    takeProfit: '95000.00',
    executionTarget: 'testnet',
    priceScale: 2,
    qtyScale: 4,
    moneyScale: 2,
    ...overrides,
  };
}

function armReady(
  policyOverrides?: Partial<TurboPolicyConfig>,
  riskConfig?: Partial<RiskEngineConfig>,
) {
  const initial = createInitialTurboArmingState();
  const policy = makeValidPolicy(policyOverrides);
  const res = armTurboPolicy(initial, {
    confirmationPhrase: 'TURBO',
    policy,
    emergencyStop: DISARMED_ESTOP,
    account: makeHealthyAccount(),
    activeStrategy: makeActiveStrategy(),
    ...(riskConfig !== undefined ? { riskConfig } : {}),
    nowUtcMs: NOW_UTC - 5_000,
  });
  if (!res.ok) {
    throw new Error(`Expected armReady to succeed, got ${res.errorCode}: ${res.message}`);
  }
  return { policy, armingState: res.state, policyHash: res.policyHash };
}

describe('@liqora/risk-engine Turbo Policy Core', () => {
  it('computes canonical policyHash and deterministic lq-<ULID> clientOrderId', () => {
    const p1 = makeValidPolicy({
      allowedSymbols: ['ethusdt', ' btcusdt '],
      allowedTimeframes: ['1h', '15m'],
    });
    const p2 = makeValidPolicy({
      allowedSymbols: ['BTCUSDT', 'ETHUSDT'],
      allowedTimeframes: ['15m', '1h'],
    });
    const p3 = makeValidPolicy({ maxOrdersPerDay: 4 });

    const h1 = computeTurboPolicyHash(p1);
    const h2 = computeTurboPolicyHash(p2);
    const h3 = computeTurboPolicyHash(p3);

    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);

    const id1 = deriveDeterministicTurboClientOrderId({
      policyHash: h1,
      signalId: 'sig-1',
      symbol: 'BTCUSDT',
      timeframe: '15m',
      nowUtcMs: NOW_UTC,
    });
    const id2 = deriveDeterministicTurboClientOrderId({
      policyHash: h1,
      signalId: 'sig-1',
      symbol: 'btcusdt',
      timeframe: '15m',
      nowUtcMs: NOW_UTC,
    });
    const id3 = deriveDeterministicTurboClientOrderId({
      policyHash: h1,
      signalId: 'sig-2',
      symbol: 'BTCUSDT',
      timeframe: '15m',
      nowUtcMs: NOW_UTC,
    });

    expect(ClientOrderIdSchema.safeParse(id1).success).toBe(true);
    expect(id1).toBe(id2);
    expect(id1).not.toBe(id3);
  });

  it('enforces all Phase 8 -> Phase 9 soak gate requirements', () => {
    const validSoak = makeValidPolicy().soakGate;
    expect(isTurboSoakGateSatisfied(validSoak)).toBe(true);
    expect(isTurboSoakGateSatisfied({ ...validSoak, soakDaysCompleted: 13.9 })).toBe(false);
    expect(isTurboSoakGateSatisfied({ ...validSoak, completedApprovalTrades: 19 })).toBe(false);
    expect(isTurboSoakGateSatisfied({ ...validSoak, unrecoveredUnknownOrders: 1 })).toBe(false);
    expect(isTurboSoakGateSatisfied({ ...validSoak, riskLimitBypasses: 1 })).toBe(false);
    expect(isTurboSoakGateSatisfied({ ...validSoak, auditChainFailures: 1 })).toBe(false);
    expect(isTurboSoakGateSatisfied({ ...validSoak, eStopInterruptionPassed: false })).toBe(false);
    expect(isTurboSoakGateSatisfied({ ...validSoak, tiltAuditVerified: false })).toBe(false);
    expect(isTurboSoakGateSatisfied({ ...validSoak, ownerAttestedAtUtc: null })).toBe(false);
  });

  it('enforces fail-closed arming and manual disarm transitions', () => {
    const initial = createInitialTurboArmingState();
    const policy = makeValidPolicy();

    // Missing confirmation phrase
    const badPhrase = armTurboPolicy(initial, {
      confirmationPhrase: 'ENABLE',
      policy,
      emergencyStop: DISARMED_ESTOP,
      account: makeHealthyAccount(),
      activeStrategy: makeActiveStrategy(),
      nowUtcMs: NOW_UTC,
    });
    expect(badPhrase.ok).toBe(false);
    if (!badPhrase.ok) expect(badPhrase.errorCode).toBe('CONFIRMATION_REQUIRED');

    // Invalid payload
    const badPayload = armTurboPolicy(initial, {
      confirmationPhrase: 'TURBO',
      policy,
      emergencyStop: DISARMED_ESTOP,
      account: makeHealthyAccount(),
      activeStrategy: makeActiveStrategy(),
      nowUtcMs: -1,
    });
    expect(badPayload.ok).toBe(false);
    if (!badPayload.ok) expect(badPayload.errorCode).toBe('VALIDATION_ERROR');

    // E-Stop active
    const eStop = armTurboPolicy(initial, {
      confirmationPhrase: 'TURBO',
      policy,
      emergencyStop: createInitialEmergencyStopState({ engaged: true, reason: 'Stop' }),
      account: makeHealthyAccount(),
      activeStrategy: makeActiveStrategy(),
      nowUtcMs: NOW_UTC,
    });
    expect(eStop.ok).toBe(false);
    if (!eStop.ok) expect(eStop.errorCode).toBe('E_STOP_ACTIVE');

    // Unknown order lock
    const unknownLock = armTurboPolicy(initial, {
      confirmationPhrase: 'TURBO',
      policy,
      emergencyStop: DISARMED_ESTOP,
      account: makeHealthyAccount(),
      activeStrategy: makeActiveStrategy(),
      riskConfig: { unknownOrderLockActive: true },
      nowUtcMs: NOW_UTC,
    });
    expect(unknownLock.ok).toBe(false);
    if (!unknownLock.ok) expect(unknownLock.errorCode).toBe('UNKNOWN_ORDER_LOCK');

    // Live locked
    const liveLocked = armTurboPolicy(initial, {
      confirmationPhrase: 'TURBO',
      policy: makeValidPolicy({ executionTarget: 'live' }),
      emergencyStop: DISARMED_ESTOP,
      account: makeHealthyAccount(),
      activeStrategy: makeActiveStrategy(),
      riskConfig: { liveTradingEnabled: false, autoTradingGate: true },
      nowUtcMs: NOW_UTC,
    });
    expect(liveLocked.ok).toBe(false);
    if (!liveLocked.ok) expect(liveLocked.errorCode).toBe('LIVE_LOCKED');

    // Soak gate unmet
    const soakUnmet = armTurboPolicy(initial, {
      confirmationPhrase: 'TURBO',
      policy: makeValidPolicy({
        soakGate: { ...policy.soakGate, completedApprovalTrades: 10 },
      }),
      emergencyStop: DISARMED_ESTOP,
      account: makeHealthyAccount(),
      activeStrategy: makeActiveStrategy(),
      nowUtcMs: NOW_UTC,
    });
    expect(soakUnmet.ok).toBe(false);
    if (!soakUnmet.ok) expect(soakUnmet.errorCode).toBe('SOAK_GATE_UNMET');

    // Strategy hash drift
    const stratDrift = armTurboPolicy(initial, {
      confirmationPhrase: 'TURBO',
      policy,
      emergencyStop: DISARMED_ESTOP,
      account: makeHealthyAccount(),
      activeStrategy: makeActiveStrategy({ strategyHash: DRIFTED_HASH }),
      nowUtcMs: NOW_UTC,
    });
    expect(stratDrift.ok).toBe(false);
    if (!stratDrift.ok) expect(stratDrift.errorCode).toBe('STRATEGY_HASH_DRIFT');

    // Daily loss cap already breached
    const dailyLoss = armTurboPolicy(initial, {
      confirmationPhrase: 'TURBO',
      policy,
      emergencyStop: DISARMED_ESTOP,
      account: makeHealthyAccount({ dailyLossPct: 2.0 }),
      activeStrategy: makeActiveStrategy(),
      nowUtcMs: NOW_UTC,
    });
    expect(dailyLoss.ok).toBe(false);
    if (!dailyLoss.ok) expect(dailyLoss.errorCode).toBe('DAILY_LOSS_CAP');

    // Consecutive loss breaker
    const lossBreaker = armTurboPolicy(initial, {
      confirmationPhrase: 'TURBO',
      policy,
      emergencyStop: DISARMED_ESTOP,
      account: makeHealthyAccount({ consecutiveLosses: 2 }),
      activeStrategy: makeActiveStrategy(),
      nowUtcMs: NOW_UTC,
    });
    expect(lossBreaker.ok).toBe(false);
    if (!lossBreaker.ok) expect(lossBreaker.errorCode).toBe('CONSECUTIVE_LOSS_BREAKER');

    // Daily order cap reached
    const orderCap = armTurboPolicy(initial, {
      confirmationPhrase: 'TURBO',
      policy,
      emergencyStop: DISARMED_ESTOP,
      account: makeHealthyAccount({ dailyTradeCount: 3 }),
      activeStrategy: makeActiveStrategy(),
      nowUtcMs: NOW_UTC,
    });
    expect(orderCap.ok).toBe(false);
    if (!orderCap.ok) expect(orderCap.errorCode).toBe('DAILY_ORDER_CAP');

    // Valid ARM -> DISARM
    const armed = armTurboPolicy(initial, {
      confirmationPhrase: 'TURBO',
      policy,
      emergencyStop: DISARMED_ESTOP,
      account: makeHealthyAccount(),
      activeStrategy: makeActiveStrategy(),
      nowUtcMs: NOW_UTC,
    });
    expect(armed.ok).toBe(true);
    if (armed.ok) {
      expect(armed.state.status).toBe('ARMED');
      expect(armed.state.expiresAtUtc).toBe(NOW_UTC + policy.armTtlMs);
      expect(armed.state.pinnedPolicyHash).toBe(armed.policyHash);

      const badDisarm = disarmTurboPolicy(armed.state, { nowUtcMs: -5 });
      expect(badDisarm.ok).toBe(false);

      const disarmed = disarmTurboPolicy(armed.state, {
        reason: 'Session complete',
        nowUtcMs: NOW_UTC + 10_000,
      });
      expect(disarmed.ok).toBe(true);
      if (disarmed.ok) {
        expect(disarmed.state.status).toBe('DISARMED');
        expect(disarmed.state.disarmReason).toBe('MANUAL_DISARM');
      }
    }
  });

  it('allows eligible auto-dispatch when armed and all safety/risk/policy checks pass', () => {
    const { policy, armingState, policyHash } = armReady();
    const verdict = evaluateTurboPolicy({
      armingState,
      policy,
      intent: makeIntent(),
      signal: makeSignal(),
      activeStrategy: makeActiveStrategy(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket(),
      marketProvenance: makeValidProvenance(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });

    expect(verdict.verdict).toBe('ALLOW_AUTO_DISPATCH');
    expect(verdict.autoDisarm).toBe(false);
    expect(verdict.disarmReason).toBeNull();
    expect(verdict.blockReasons).toEqual([]);
    expect(verdict.riskVetoes).toEqual([]);
    expect(verdict.policyHash).toBe(policyHash);
    expect(ClientOrderIdSchema.safeParse(verdict.clientOrderId).success).toBe(true);
    expect(verdict.riskVerdict?.verdict).toBe('ALLOWED');
    expect(verdict.riskVerdict?.riskPercent).toBeLessThanOrEqual(policy.maxRiskPerTradePct);
    expect(verdict.nextArmingState.status).toBe('ARMED');
  });

  it('auto-disarms on every critical fail-closed invariant', () => {
    const { policy, armingState } = armReady();

    // 1. E_STOP_ACTIVE
    const vEstop = evaluateTurboPolicy({
      armingState,
      policy,
      intent: makeIntent(),
      signal: makeSignal(),
      activeStrategy: makeActiveStrategy(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket(),
      marketProvenance: makeValidProvenance(),
      emergencyStop: createInitialEmergencyStopState({ engaged: true, reason: '1-tap E-Stop' }),
      nowUtcMs: NOW_UTC,
    });
    expect(vEstop.verdict).toBe('BLOCK');
    expect(vEstop.autoDisarm).toBe(true);
    expect(vEstop.disarmReason).toBe('E_STOP_ACTIVE');
    expect(vEstop.nextArmingState.status).toBe('AUTO_DISARMED');

    // 2. LIVE_LOCKED (live target when LIVE_TRADING_ENABLED=false)
    const liveReady = armReady(
      { executionTarget: 'live' },
      { liveTradingEnabled: true, autoTradingGate: true },
    );
    const vLiveLocked = evaluateTurboPolicy({
      armingState: liveReady.armingState,
      policy: liveReady.policy,
      intent: makeIntent({ executionTarget: 'live' }),
      signal: makeSignal(),
      activeStrategy: makeActiveStrategy(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket(),
      marketProvenance: makeValidProvenance(),
      riskConfig: { liveTradingEnabled: false, autoTradingGate: true },
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(vLiveLocked.verdict).toBe('BLOCK');
    expect(vLiveLocked.autoDisarm).toBe(true);
    expect(vLiveLocked.disarmReason).toBe('LIVE_LOCKED');
    expect(vLiveLocked.nextArmingState.status).toBe('AUTO_DISARMED');

    // 3. UNKNOWN_ORDER_LOCK
    const vUnknown = evaluateTurboPolicy({
      armingState,
      policy,
      intent: makeIntent(),
      signal: makeSignal(),
      activeStrategy: makeActiveStrategy(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket(),
      marketProvenance: makeValidProvenance(),
      riskConfig: { unknownOrderLockActive: true },
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(vUnknown.verdict).toBe('BLOCK');
    expect(vUnknown.autoDisarm).toBe(true);
    expect(vUnknown.disarmReason).toBe('UNKNOWN_ORDER_LOCK');

    // 4. STRATEGY_HASH_DRIFT (strategy edited or switched after arming)
    const vDrift = evaluateTurboPolicy({
      armingState,
      policy,
      intent: makeIntent(),
      signal: makeSignal(),
      activeStrategy: makeActiveStrategy({ strategyVersion: 2, strategyHash: DRIFTED_HASH }),
      account: makeHealthyAccount(),
      market: makeHealthyMarket(),
      marketProvenance: makeValidProvenance(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(vDrift.verdict).toBe('BLOCK');
    expect(vDrift.autoDisarm).toBe(true);
    expect(vDrift.disarmReason).toBe('STRATEGY_HASH_DRIFT');

    // 5. FEED_DEGRADED (STALE, MARKET_CLOSED, clock drift, or mock feed mismatch)
    const vStale = evaluateTurboPolicy({
      armingState,
      policy,
      intent: makeIntent(),
      signal: makeSignal(),
      activeStrategy: makeActiveStrategy(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket({ feedState: 'STALE' }),
      marketProvenance: makeValidProvenance(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(vStale.autoDisarm).toBe(true);
    expect(vStale.disarmReason).toBe('FEED_DEGRADED');

    const vMockOnLive = evaluateTurboPolicy({
      armingState: liveReady.armingState,
      policy: liveReady.policy,
      intent: makeIntent({ executionTarget: 'live' }),
      signal: makeSignal(),
      activeStrategy: makeActiveStrategy(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket(),
      marketProvenance: makeValidProvenance({ isMock: true, allowMockForTestnet: true }),
      riskConfig: { liveTradingEnabled: true, autoTradingGate: true },
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(vMockOnLive.autoDisarm).toBe(true);
    expect(vMockOnLive.disarmReason).toBe('FEED_DEGRADED');

    // 6. TTL_EXPIRED
    const vExpired = evaluateTurboPolicy({
      armingState,
      policy,
      intent: makeIntent(),
      signal: makeSignal(),
      activeStrategy: makeActiveStrategy(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket({ lastFeedUpdateUtcMs: armingState.expiresAtUtc! - 100 }),
      marketProvenance: makeValidProvenance(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: armingState.expiresAtUtc!,
    });
    expect(vExpired.autoDisarm).toBe(true);
    expect(vExpired.disarmReason).toBe('TTL_EXPIRED');

    // 7. DAILY_LOSS_CAP
    const vDailyLoss = evaluateTurboPolicy({
      armingState,
      policy,
      intent: makeIntent(),
      signal: makeSignal(),
      activeStrategy: makeActiveStrategy(),
      account: makeHealthyAccount({ dailyLossPct: 2.0 }),
      market: makeHealthyMarket(),
      marketProvenance: makeValidProvenance(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(vDailyLoss.autoDisarm).toBe(true);
    expect(vDailyLoss.disarmReason).toBe('DAILY_LOSS_CAP');

    // 8. CONSECUTIVE_LOSS_BREAKER
    const vBreaker = evaluateTurboPolicy({
      armingState,
      policy,
      intent: makeIntent(),
      signal: makeSignal(),
      activeStrategy: makeActiveStrategy(),
      account: makeHealthyAccount({ consecutiveLosses: 2 }),
      market: makeHealthyMarket(),
      marketProvenance: makeValidProvenance(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(vBreaker.autoDisarm).toBe(true);
    expect(vBreaker.disarmReason).toBe('CONSECUTIVE_LOSS_BREAKER');

    // 9. DAILY_ORDER_CAP
    const vOrderCap = evaluateTurboPolicy({
      armingState,
      policy,
      intent: makeIntent(),
      signal: makeSignal(),
      activeStrategy: makeActiveStrategy(),
      account: makeHealthyAccount({ dailyTradeCount: 3 }),
      market: makeHealthyMarket(),
      marketProvenance: makeValidProvenance(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(vOrderCap.autoDisarm).toBe(true);
    expect(vOrderCap.disarmReason).toBe('DAILY_ORDER_CAP');

    // 10. SOAK_GATE_UNMET (if policy modified post-arm or passed unmet)
    const vSoak = evaluateTurboPolicy({
      armingState: { ...armingState, pinnedPolicyHash: null },
      policy: makeValidPolicy({
        soakGate: { ...policy.soakGate, eStopInterruptionPassed: false },
      }),
      intent: makeIntent(),
      signal: makeSignal(),
      activeStrategy: makeActiveStrategy(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket(),
      marketProvenance: makeValidProvenance(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(vSoak.autoDisarm).toBe(true);
    expect(vSoak.disarmReason).toBe('SOAK_GATE_UNMET');
  });

  it('enforces per-symbol cooldown, daily cap rollover, grade/symbol/timeframe filters, and Phase 8 Risk Engine vetoes', () => {
    const { policy, armingState } = armReady({ cooldownMinutes: 30, maxOrdersPerDay: 2 });

    // Record 1st dispatch on BTCUSDT
    const afterFirst = recordTurboDispatch(armingState, {
      symbol: 'BTCUSDT',
      clientOrderId: 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0JB',
      nowUtcMs: NOW_UTC,
    });
    expect(afterFirst.ordersDispatchedToday).toBe(1);

    // 29m later on BTCUSDT -> blocked by cooldown (non-disarming)
    const tooSoon = evaluateTurboPolicy({
      armingState: afterFirst,
      policy,
      intent: makeIntent(),
      signal: makeSignal({ confirmedAtUtc: NOW_UTC + 28 * 60_000 }),
      activeStrategy: makeActiveStrategy(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket({ lastFeedUpdateUtcMs: NOW_UTC + 29 * 60_000 - 100 }),
      marketProvenance: makeValidProvenance(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC + 29 * 60_000,
    });
    expect(tooSoon.verdict).toBe('BLOCK');
    expect(tooSoon.autoDisarm).toBe(false);
    expect(tooSoon.blockReasons).toContain('SYMBOL_COOLDOWN_ACTIVE');
    expect(tooSoon.nextArmingState.status).toBe('ARMED');

    // Exactly 30m later on BTCUSDT -> allowed
    const afterCooldown = evaluateTurboPolicy({
      armingState: afterFirst,
      policy,
      intent: makeIntent(),
      signal: makeSignal({ confirmedAtUtc: NOW_UTC + 29 * 60_000 }),
      activeStrategy: makeActiveStrategy(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket({ lastFeedUpdateUtcMs: NOW_UTC + 30 * 60_000 - 100 }),
      marketProvenance: makeValidProvenance(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC + 30 * 60_000,
    });
    expect(afterCooldown.verdict).toBe('ALLOW_AUTO_DISPATCH');

    // Record 2nd dispatch -> hits daily cap of 2
    const afterSecond = recordTurboDispatch(afterCooldown.nextArmingState, {
      symbol: 'ETHUSDT',
      clientOrderId: 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0JC',
      nowUtcMs: NOW_UTC + 30 * 60_000,
    });
    expect(afterSecond.ordersDispatchedToday).toBe(2);

    const cappedSameDay = evaluateTurboPolicy({
      armingState: afterSecond,
      policy,
      intent: makeIntent({
        symbol: 'ETHUSDT',
        entryPrice: '3000.00',
        stopLoss: '2900.00',
        takeProfit: '3300.00',
      }),
      signal: makeSignal({ symbol: 'ETHUSDT', confirmedAtUtc: NOW_UTC + 61 * 60_000 }),
      activeStrategy: makeActiveStrategy(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket({
        symbol: 'ETHUSDT',
        markPrice: '3000.00',
        lastFeedUpdateUtcMs: NOW_UTC + 62 * 60_000 - 100,
      }),
      marketProvenance: makeValidProvenance(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC + 62 * 60_000,
    });
    expect(cappedSameDay.verdict).toBe('BLOCK');
    expect(cappedSameDay.autoDisarm).toBe(true);
    expect(cappedSameDay.disarmReason).toBe('DAILY_ORDER_CAP');

    // UTC midnight rollover resets Turbo daily count
    const nextDayUtc = NOW_UTC + 24 * 60 * 60_000;
    const afterNextDayDispatch = recordTurboDispatch(afterSecond, {
      symbol: 'ETHUSDT',
      clientOrderId: 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0JD',
      nowUtcMs: nextDayUtc,
    });
    expect(afterNextDayDispatch.ordersDispatchedToday).toBe(1);

    // Non-disarming signal filters (symbol, timeframe, grade)
    const badGradeAndSymbol = evaluateTurboPolicy({
      armingState,
      policy,
      intent: makeIntent({ symbol: 'SOLUSDT' }),
      signal: makeSignal({ symbol: 'SOLUSDT', timeframe: '4h', grade: 'B' }),
      activeStrategy: makeActiveStrategy(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket({ symbol: 'SOLUSDT', markPrice: '90000.00' }),
      marketProvenance: makeValidProvenance(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(badGradeAndSymbol.verdict).toBe('BLOCK');
    expect(badGradeAndSymbol.autoDisarm).toBe(false);
    expect(badGradeAndSymbol.blockReasons).toEqual(
      expect.arrayContaining([
        'SYMBOL_NOT_ALLOWED',
        'TIMEFRAME_NOT_ALLOWED',
        'GRADE_BELOW_MIN',
        'RISK_ENGINE_VETO',
      ]),
    );
    expect(badGradeAndSymbol.nextArmingState.status).toBe('ARMED');

    // Phase 8 MIN_RR_VIOLATION on allowed symbol -> non-disarming RISK_ENGINE_VETO
    const minRrBlocked = evaluateTurboPolicy({
      armingState,
      policy,
      intent: makeIntent({ takeProfit: '91000.00' }), // 0.5 R:R -> MIN_RR_VIOLATION
      signal: makeSignal(),
      activeStrategy: makeActiveStrategy(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket(),
      marketProvenance: makeValidProvenance(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(minRrBlocked.verdict).toBe('BLOCK');
    expect(minRrBlocked.autoDisarm).toBe(false);
    expect(minRrBlocked.blockReasons).toContain('RISK_ENGINE_VETO');
    expect(minRrBlocked.riskVetoes).toContain('MIN_RR_VIOLATION');
    expect(minRrBlocked.nextArmingState.status).toBe('ARMED');

    // Lookahead signal rejection (confirmedAtUtc > nowUtcMs)
    const lookahead = evaluateTurboPolicy({
      armingState,
      policy,
      intent: makeIntent(),
      signal: makeSignal({ confirmedAtUtc: NOW_UTC + 1 }),
      activeStrategy: makeActiveStrategy(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket(),
      marketProvenance: makeValidProvenance(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(lookahead.verdict).toBe('BLOCK');
    expect(lookahead.blockReasons).toContain('INVALID_INPUT');

    // Phase 8 Risk Engine tighter limit (riskConfig maxRiskPerTradePct=0.25 vs policy 0.5, requestedRiskPct=0.4)
    const phase8Tighter = evaluateTurboPolicy({
      armingState,
      policy,
      intent: makeIntent({ requestedRiskPct: 0.4 }),
      signal: makeSignal(),
      activeStrategy: makeActiveStrategy(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket(),
      marketProvenance: makeValidProvenance(),
      riskConfig: { maxRiskPerTradePct: 0.25 },
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(phase8Tighter.verdict).toBe('BLOCK');
    expect(phase8Tighter.blockReasons).toContain('RISK_ENGINE_VETO');
    expect(phase8Tighter.riskVetoes).toContain('MAX_RISK_PER_TRADE');
  });

  it('rejects recordTurboDispatch on non-armed or invalid inputs and blocks when DISARMED', () => {
    const disarmed = createInitialTurboArmingState();
    expect(() =>
      recordTurboDispatch(disarmed, {
        symbol: 'BTCUSDT',
        clientOrderId: 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0JB',
        nowUtcMs: NOW_UTC,
      }),
    ).toThrow();

    const { policy, armingState } = armReady();
    expect(() =>
      recordTurboDispatch(armingState, {
        symbol: '   ',
        clientOrderId: 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0JB',
        nowUtcMs: NOW_UTC,
      }),
    ).toThrow();
    expect(() =>
      recordTurboDispatch(armingState, {
        symbol: 'BTCUSDT',
        clientOrderId: 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0JB',
        nowUtcMs: -1,
      }),
    ).toThrow();

    const blockedDisarmed = evaluateTurboPolicy({
      armingState: disarmed,
      policy,
      intent: makeIntent(),
      signal: makeSignal(),
      activeStrategy: makeActiveStrategy(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket(),
      marketProvenance: makeValidProvenance(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(blockedDisarmed.verdict).toBe('BLOCK');
    expect(blockedDisarmed.autoDisarm).toBe(false);
    expect(blockedDisarmed.blockReasons).toContain('TURBO_NOT_ARMED');
  });

  it('handles fail-closed invalid inputs, base whitelist intersection, tilt cooldown, mock testnet opt-in, and idempotency keys', () => {
    const { policy, armingState } = armReady();

    // Testnet mock opt-in works when allowMockForTestnet=true
    const mockTestnetAllowed = evaluateTurboPolicy({
      armingState,
      policy,
      intent: makeIntent(),
      signal: makeSignal(),
      activeStrategy: makeActiveStrategy(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket(),
      marketProvenance: makeValidProvenance({ isMock: true, allowMockForTestnet: true }),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(mockTestnetAllowed.verdict).toBe('ALLOW_AUTO_DISPATCH');

    // Base RiskEngineConfig requireWhitelistedSymbol intersects with policy.allowedSymbols
    const baseWhitelistBlocked = evaluateTurboPolicy({
      armingState,
      policy,
      intent: makeIntent({
        symbol: 'ETHUSDT',
        entryPrice: '3000.00',
        stopLoss: '2900.00',
        takeProfit: '3300.00',
      }),
      signal: makeSignal({ symbol: 'ETHUSDT' }),
      activeStrategy: makeActiveStrategy(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket({ symbol: 'ETHUSDT', markPrice: '3000.00' }),
      marketProvenance: makeValidProvenance(),
      riskConfig: { requireWhitelistedSymbol: true, allowedSymbols: ['BTCUSDT'] },
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(baseWhitelistBlocked.verdict).toBe('BLOCK');
    expect(baseWhitelistBlocked.blockReasons).toContain('RISK_ENGINE_VETO');

    // Explicit valid idempotencyKey + knownIdempotencyKeys duplicate check
    const knownKeys = new Set(['lq-01JEZ9W8R0A7V5T4Q3N2M1K0JX']);
    const dupKeyVerdict = evaluateTurboPolicy({
      armingState,
      policy,
      intent: makeIntent({ idempotencyKey: 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0JX' }),
      signal: makeSignal(),
      activeStrategy: makeActiveStrategy(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket(),
      marketProvenance: makeValidProvenance(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
      knownIdempotencyKeys: knownKeys,
    });
    expect(dupKeyVerdict.verdict).toBe('BLOCK');
    expect(dupKeyVerdict.riskVetoes).toContain('DUPLICATE_IDEMPOTENCY_KEY');

    // Tilt cooldown active triggers CONSECUTIVE_LOSS_BREAKER
    const cooldownTilt = evaluateTurboPolicy({
      armingState,
      policy,
      intent: makeIntent(),
      signal: makeSignal(),
      activeStrategy: makeActiveStrategy(),
      account: makeHealthyAccount({ tiltCooldownUntilUtcMs: NOW_UTC + 60_000 }),
      market: makeHealthyMarket(),
      marketProvenance: makeValidProvenance(),
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(cooldownTilt.autoDisarm).toBe(true);
    expect(cooldownTilt.disarmReason).toBe('CONSECUTIVE_LOSS_BREAKER');

    // Execution target mismatch between intent and policy
    const targetMismatch = evaluateTurboPolicy({
      armingState,
      policy,
      intent: makeIntent({ executionTarget: 'live' }),
      signal: makeSignal(),
      activeStrategy: makeActiveStrategy(),
      account: makeHealthyAccount(),
      market: makeHealthyMarket(),
      marketProvenance: makeValidProvenance(),
      riskConfig: { liveTradingEnabled: true, autoTradingGate: true },
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: NOW_UTC,
    });
    expect(targetMismatch.verdict).toBe('BLOCK');
    expect(targetMismatch.blockReasons).toContain('INVALID_INPUT');

    // Malformed / invalid schemas and invalid nowUtcMs fail closed without throwing
    const malformed = evaluateTurboPolicy({
      armingState: { ...armingState, status: 'INVALID' as never },
      policy: { ...policy, allowedSymbols: [] },
      intent: { ...makeIntent(), idempotencyKey: 'bad-id' as never, symbol: '' },
      signal: { ...makeSignal(), symbol: '' },
      activeStrategy: { ...makeActiveStrategy(), strategyHash: 'bad' },
      account: { ...makeHealthyAccount(), equity: 'not-decimal' },
      market: { ...makeHealthyMarket(), markPrice: 'bad' },
      marketProvenance: { source: '', isMock: false, allowMockForTestnet: false },
      riskConfig: { maxRiskPerTradePct: -1 },
      emergencyStop: DISARMED_ESTOP,
      nowUtcMs: -10,
    });
    expect(malformed.verdict).toBe('BLOCK');
    expect(malformed.clientOrderId).toBeNull();
    expect(malformed.blockReasons).toContain('INVALID_INPUT');
    expect(malformed.blockReasons).toContain('TURBO_NOT_ARMED');
  });
});
