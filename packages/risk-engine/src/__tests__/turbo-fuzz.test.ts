import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  MIN_TURBO_SOAK_APPROVAL_TRADES,
  MIN_TURBO_SOAK_DAYS,
  type EmergencyStopState,
  type RiskAccountSnapshot,
  type RiskEngineConfig,
  type RiskMarketSnapshot,
  type RiskOrderIntent,
  type SetupGrade,
  type Timeframe,
  type TurboActiveStrategySnapshot,
  type TurboArmingState,
  type TurboPolicyConfig,
  type TurboSignalContext,
} from '@liqora/contracts';
import {
  computeTurboPolicyHash,
  createInitialEmergencyStopState,
  createInitialTurboArmingState,
  evaluateRisk,
  evaluateTurboPolicy,
} from '../index.js';

const BASE_UTC = 1_765_480_000_000;
const PINNED_HASH = 'e'.repeat(64);

function toFixedDecimal(cents: number): string {
  return (cents / 100).toFixed(2);
}

function makeBasePolicy(overrides?: Partial<TurboPolicyConfig>): TurboPolicyConfig {
  return {
    allowedSymbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'],
    allowedTimeframes: ['15m', '1h', '4h', '1D'],
    minGrade: 'B',
    pinnedStrategyId: 'smc-ict-baseline',
    pinnedStrategyVersion: 1,
    pinnedStrategyHash: PINNED_HASH,
    maxOrdersPerDay: 5,
    maxConsecutiveLosses: 3,
    cooldownMinutes: 0,
    maxRiskPerTradePct: 1.0,
    maxDailyLossPct: 3.0,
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
      ownerAttestedAtUtc: BASE_UTC - 60_000,
    },
    armingAttestation: {
      confirmationPhrase: 'TURBO',
      attestedByOwner: true,
      attestedAtUtc: BASE_UTC - 30_000,
    },
    ...overrides,
  };
}

function makeArmedState(policy: TurboPolicyConfig): TurboArmingState {
  return {
    ...createInitialTurboArmingState(),
    status: 'ARMED',
    armedAtUtc: BASE_UTC - 10_000,
    expiresAtUtc: BASE_UTC + policy.armTtlMs,
    pinnedPolicyHash: computeTurboPolicyHash(policy),
    dailyWindowDateUtc: '2025-12-11',
    sequence: 1,
  };
}

function makeHealthyAccount(
  equityCents: number,
  overrides?: Partial<RiskAccountSnapshot>,
): RiskAccountSnapshot {
  const eq = toFixedDecimal(equityCents);
  return {
    equity: eq,
    balance: eq,
    freeMargin: eq,
    peakEquity: eq,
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

describe('@liqora/risk-engine Turbo Policy fast-check fuzzing', () => {
  it('(a) guarantees DISARMED or AUTO_DISARMED NEVER returns ALLOW_AUTO_DISPATCH', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<'DISARMED' | 'AUTO_DISARMED'>('DISARMED', 'AUTO_DISARMED'),
        fc.constantFrom<'BTCUSDT' | 'ETHUSDT'>('BTCUSDT', 'ETHUSDT'),
        fc.constantFrom<Timeframe>('15m', '1h', '4h', '1D'),
        fc.constantFrom<SetupGrade>('A+', 'A', 'B', 'SKIP'),
        fc.integer({ min: 500_000, max: 5_000_000 }),
        fc.integer({ min: 100_00, max: 200_000_00 }),
        fc.integer({ min: 500, max: 20_000 }),
        (status, symbol, tf, grade, equityCents, entryCents, stopCents) => {
          const policy = makeBasePolicy();
          const armingState: TurboArmingState = {
            ...createInitialTurboArmingState(),
            status,
            disarmReason: status === 'AUTO_DISARMED' ? 'E_STOP_ACTIVE' : 'MANUAL_DISARM',
            disarmedAtUtc: BASE_UTC - 1_000,
            pinnedPolicyHash: computeTurboPolicyHash(policy),
            sequence: 2,
          };

          const verdict = evaluateTurboPolicy({
            armingState,
            policy,
            intent: {
              signalId: 'sig-fuzz-a',
              strategyId: policy.pinnedStrategyId,
              symbol,
              side: 'BUY',
              orderType: 'LIMIT',
              entryPrice: toFixedDecimal(entryCents),
              stopLoss: toFixedDecimal(Math.max(100, entryCents - stopCents)),
              takeProfit: toFixedDecimal(entryCents + stopCents * 3),
              executionTarget: 'testnet',
              priceScale: 2,
              qtyScale: 4,
              moneyScale: 2,
            },
            signal: {
              signalId: 'sig-fuzz-a',
              strategyId: policy.pinnedStrategyId,
              strategyVersion: 1,
              strategyHash: PINNED_HASH,
              symbol,
              timeframe: tf,
              grade,
              confirmedAtUtc: BASE_UTC - 500,
            },
            activeStrategy: {
              strategyId: policy.pinnedStrategyId,
              strategyVersion: 1,
              strategyHash: PINNED_HASH,
              isEnabled: true,
            },
            account: makeHealthyAccount(equityCents),
            market: {
              symbol,
              feedState: 'HEALTHY',
              lastFeedUpdateUtcMs: BASE_UTC - 100,
              markPrice: toFixedDecimal(entryCents),
              clockDriftMs: 0,
            },
            marketProvenance: {
              source: 'binance-testnet',
              isMock: false,
              allowMockForTestnet: false,
            },
            emergencyStop: createInitialEmergencyStopState(),
            nowUtcMs: BASE_UTC,
          });

          expect(verdict.verdict).toBe('BLOCK');
          expect(verdict.blockReasons).toContain('TURBO_NOT_ARMED');
          expect(verdict.nextArmingState.status).toBe(status);
        },
      ),
      { numRuns: 150 },
    );
  });

  it('(b) guarantees active E-Stop ALWAYS blocks and auto-disarms ARMED Turbo', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<'BUY' | 'SELL'>('BUY', 'SELL'),
        fc.constantFrom<'testnet' | 'live'>('testnet', 'live'),
        fc.boolean(),
        fc.integer({ min: 500_000, max: 5_000_000 }),
        fc.integer({ min: 100_00, max: 200_000_00 }),
        fc.integer({ min: 500, max: 20_000 }),
        (side, target, liveEnabled, equityCents, entryCents, stopCents) => {
          const policy = makeBasePolicy({ executionTarget: target });
          const armingState = makeArmedState(policy);
          const eStop: EmergencyStopState = createInitialEmergencyStopState({
            engaged: true,
            reason: 'Fuzz E-Stop',
            source: 'API_KILL_SWITCH',
            engagedAtUtc: BASE_UTC - 100,
          });

          const slCents =
            side === 'BUY' ? Math.max(100, entryCents - stopCents) : entryCents + stopCents;
          const tpCents =
            side === 'BUY' ? entryCents + stopCents * 3 : Math.max(100, entryCents - stopCents * 3);

          const verdict = evaluateTurboPolicy({
            armingState,
            policy,
            intent: {
              signalId: 'sig-fuzz-b',
              strategyId: policy.pinnedStrategyId,
              symbol: 'BTCUSDT',
              side,
              orderType: 'LIMIT',
              entryPrice: toFixedDecimal(entryCents),
              stopLoss: toFixedDecimal(slCents),
              takeProfit: toFixedDecimal(tpCents),
              executionTarget: target,
              priceScale: 2,
              qtyScale: 4,
              moneyScale: 2,
            },
            signal: {
              signalId: 'sig-fuzz-b',
              strategyId: policy.pinnedStrategyId,
              strategyVersion: 1,
              strategyHash: PINNED_HASH,
              symbol: 'BTCUSDT',
              timeframe: '15m',
              grade: 'A+',
              confirmedAtUtc: BASE_UTC - 500,
            },
            activeStrategy: {
              strategyId: policy.pinnedStrategyId,
              strategyVersion: 1,
              strategyHash: PINNED_HASH,
              isEnabled: true,
            },
            account: makeHealthyAccount(equityCents),
            market: {
              symbol: 'BTCUSDT',
              feedState: 'HEALTHY',
              lastFeedUpdateUtcMs: BASE_UTC - 50,
              markPrice: toFixedDecimal(entryCents),
              clockDriftMs: 0,
            },
            marketProvenance: { source: 'binance', isMock: false, allowMockForTestnet: false },
            riskConfig: { liveTradingEnabled: liveEnabled, autoTradingGate: liveEnabled },
            emergencyStop: eStop,
            nowUtcMs: BASE_UTC,
          });

          expect(verdict.verdict).toBe('BLOCK');
          expect(verdict.autoDisarm).toBe(true);
          expect(verdict.disarmReason).toBe('E_STOP_ACTIVE');
          expect(verdict.blockReasons).toContain('E_STOP_ACTIVE');
          expect(verdict.nextArmingState.status).toBe('AUTO_DISARMED');
        },
      ),
      { numRuns: 150 },
    );
  });

  it('(c) guarantees LIVE_TRADING_ENABLED=false NEVER permits live auto-dispatch', () => {
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.integer({ min: 500_000, max: 5_000_000 }),
        fc.integer({ min: 100_00, max: 200_000_00 }),
        fc.integer({ min: 500, max: 20_000 }),
        (autoGate, equityCents, entryCents, stopCents) => {
          const policy = makeBasePolicy({ executionTarget: 'live' });
          const armingState = makeArmedState(policy);

          const verdict = evaluateTurboPolicy({
            armingState,
            policy,
            intent: {
              signalId: 'sig-fuzz-c',
              strategyId: policy.pinnedStrategyId,
              symbol: 'ETHUSDT',
              side: 'BUY',
              orderType: 'LIMIT',
              entryPrice: toFixedDecimal(entryCents),
              stopLoss: toFixedDecimal(Math.max(100, entryCents - stopCents)),
              takeProfit: toFixedDecimal(entryCents + stopCents * 3),
              executionTarget: 'live',
              priceScale: 2,
              qtyScale: 4,
              moneyScale: 2,
            },
            signal: {
              signalId: 'sig-fuzz-c',
              strategyId: policy.pinnedStrategyId,
              strategyVersion: 1,
              strategyHash: PINNED_HASH,
              symbol: 'ETHUSDT',
              timeframe: '1h',
              grade: 'A+',
              confirmedAtUtc: BASE_UTC - 500,
            },
            activeStrategy: {
              strategyId: policy.pinnedStrategyId,
              strategyVersion: 1,
              strategyHash: PINNED_HASH,
              isEnabled: true,
            },
            account: makeHealthyAccount(equityCents),
            market: {
              symbol: 'ETHUSDT',
              feedState: 'HEALTHY',
              lastFeedUpdateUtcMs: BASE_UTC - 50,
              markPrice: toFixedDecimal(entryCents),
              clockDriftMs: 0,
            },
            marketProvenance: { source: 'binance-live', isMock: false, allowMockForTestnet: false },
            riskConfig: { liveTradingEnabled: false, autoTradingGate: autoGate },
            emergencyStop: createInitialEmergencyStopState(),
            nowUtcMs: BASE_UTC,
          });

          expect(verdict.verdict).toBe('BLOCK');
          expect(verdict.autoDisarm).toBe(true);
          expect(verdict.disarmReason).toBe('LIVE_LOCKED');
          expect(verdict.blockReasons).toContain('LIVE_LOCKED');
          expect(verdict.nextArmingState.status).toBe('AUTO_DISARMED');
        },
      ),
      { numRuns: 150 },
    );
  });

  it('(d) guarantees strategy hash mismatch ALWAYS blocks and auto-disarms', () => {
    const hexCharArb = fc.constantFrom(
      '0',
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
      '7',
      '8',
      '9',
      'a',
      'b',
      'c',
      'd',
      'e',
      'f',
    );
    const shaHexArb = fc
      .array(hexCharArb, { minLength: 64, maxLength: 64 })
      .map((chars) => chars.join(''))
      .filter((h) => h !== PINNED_HASH);

    fc.assert(
      fc.property(
        shaHexArb,
        fc.boolean(),
        fc.integer({ min: 1, max: 10 }),
        (mismatchedHash, mutateActiveInsteadOfSignal, versionOffset) => {
          const policy = makeBasePolicy();
          const armingState = makeArmedState(policy);

          const activeStrategy: TurboActiveStrategySnapshot = {
            strategyId: policy.pinnedStrategyId,
            strategyVersion: mutateActiveInsteadOfSignal ? 1 + versionOffset : 1,
            strategyHash: mutateActiveInsteadOfSignal ? mismatchedHash : PINNED_HASH,
            isEnabled: true,
          };

          const signal: TurboSignalContext = {
            signalId: 'sig-fuzz-d',
            strategyId: policy.pinnedStrategyId,
            strategyVersion: 1,
            strategyHash: mutateActiveInsteadOfSignal ? PINNED_HASH : mismatchedHash,
            symbol: 'BTCUSDT',
            timeframe: '15m',
            grade: 'A+',
            confirmedAtUtc: BASE_UTC - 500,
          };

          const verdict = evaluateTurboPolicy({
            armingState,
            policy,
            intent: {
              signalId: 'sig-fuzz-d',
              strategyId: policy.pinnedStrategyId,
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
            },
            signal,
            activeStrategy,
            account: makeHealthyAccount(1_000_000),
            market: {
              symbol: 'BTCUSDT',
              feedState: 'HEALTHY',
              lastFeedUpdateUtcMs: BASE_UTC - 50,
              markPrice: '90000.00',
              clockDriftMs: 0,
            },
            marketProvenance: {
              source: 'binance-testnet',
              isMock: false,
              allowMockForTestnet: false,
            },
            emergencyStop: createInitialEmergencyStopState(),
            nowUtcMs: BASE_UTC,
          });

          expect(verdict.verdict).toBe('BLOCK');
          expect(verdict.autoDisarm).toBe(true);
          expect(verdict.disarmReason).toBe('STRATEGY_HASH_DRIFT');
          expect(verdict.blockReasons).toContain('STRATEGY_HASH_DRIFT');
          expect(verdict.nextArmingState.status).toBe('AUTO_DISARMED');
        },
      ),
      { numRuns: 150 },
    );
  });

  it('(e) guarantees any Phase 8 Risk Engine veto ALWAYS blocks Turbo dispatch', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 10_000, max: 5_000_000 }),
        fc.integer({ min: 50_000, max: 200_000_00 }),
        fc.integer({ min: 100, max: 30_000 }),
        fc.double({ min: 0.5, max: 4.0, noNaN: true }),
        fc.integer({ min: 0, max: 5 }),
        fc.integer({ min: 0, max: 6 }),
        fc.double({ min: 0, max: 6.0, noNaN: true }),
        fc.constantFrom<'HEALTHY' | 'STALE' | 'MARKET_CLOSED'>('HEALTHY', 'STALE', 'MARKET_CLOSED'),
        (
          equityCents,
          entryCents,
          stopCents,
          rrMult,
          openPositions,
          dailyTrades,
          dailyLossPct,
          feedState,
        ) => {
          const policy = makeBasePolicy({
            maxOrdersPerDay: 10,
            maxConsecutiveLosses: 5,
            maxRiskPerTradePct: 2.0,
            maxDailyLossPct: 5.0,
          });
          const armingState = makeArmedState(policy);

          const intent: RiskOrderIntent = {
            idempotencyKey: 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0J9',
            signalId: 'sig-fuzz-e',
            strategyId: policy.pinnedStrategyId,
            symbol: 'BTCUSDT',
            side: 'BUY',
            orderType: 'LIMIT',
            entryPrice: toFixedDecimal(entryCents),
            stopLoss: toFixedDecimal(Math.max(100, entryCents - stopCents)),
            takeProfit: toFixedDecimal(entryCents + Math.max(100, Math.round(stopCents * rrMult))),
            executionTarget: 'testnet',
            priceScale: 2,
            qtyScale: 4,
            moneyScale: 2,
          };

          const account = makeHealthyAccount(equityCents, {
            openPositionsCount: openPositions,
            dailyTradeCount: dailyTrades,
            dailyLossPct,
          });

          const market: RiskMarketSnapshot = {
            symbol: 'BTCUSDT',
            feedState,
            lastFeedUpdateUtcMs: BASE_UTC - 100,
            markPrice: toFixedDecimal(entryCents),
            clockDriftMs: 0,
          };

          const baseRiskConfig: Partial<RiskEngineConfig> = {
            maxRiskPerTradePct: 1.0,
            maxDailyLossPct: 3.0,
            maxDailyTrades: 5,
            maxConcurrentOpenPositions: 3,
            minRiskRewardRatio: 2.0,
          };

          const eStop = createInitialEmergencyStopState();

          const phase8Verdict = evaluateRisk({
            intent,
            account,
            market,
            config: baseRiskConfig,
            emergencyStop: eStop,
            nowUtcMs: BASE_UTC,
          });

          const turboVerdict = evaluateTurboPolicy({
            armingState,
            policy,
            intent,
            signal: {
              signalId: 'sig-fuzz-e',
              strategyId: policy.pinnedStrategyId,
              strategyVersion: 1,
              strategyHash: PINNED_HASH,
              symbol: 'BTCUSDT',
              timeframe: '15m',
              grade: 'A+',
              confirmedAtUtc: BASE_UTC - 500,
            },
            activeStrategy: {
              strategyId: policy.pinnedStrategyId,
              strategyVersion: 1,
              strategyHash: PINNED_HASH,
              isEnabled: true,
            },
            account,
            market,
            marketProvenance: {
              source: 'binance-testnet',
              isMock: false,
              allowMockForTestnet: false,
            },
            riskConfig: baseRiskConfig,
            emergencyStop: eStop,
            nowUtcMs: BASE_UTC,
          });

          if (phase8Verdict.verdict === 'VETOED') {
            expect(turboVerdict.verdict).toBe('BLOCK');
            expect(turboVerdict.blockReasons).toContain('RISK_ENGINE_VETO');
            for (const veto of phase8Verdict.vetoReasons) {
              expect(turboVerdict.riskVetoes).toContain(veto);
            }
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
