import { describe, expect, it } from 'vitest';
import {
  ArmTurboPolicyCommandSchema,
  DisarmTurboPolicyCommandSchema,
  FEATURE_FLAGS,
  MIN_TURBO_SOAK_APPROVAL_TRADES,
  MIN_TURBO_SOAK_DAYS,
  TurboArmingStateSchema,
  TurboArmingStatusSchema,
  TurboBlockReasonSchema,
  TurboDisarmReasonSchema,
  TurboEvaluationVerdictSchema,
  TurboPolicyConfigSchema,
  TurboSoakGateAttestationSchema,
} from '../index.js';

const VALID_HASH = 'b'.repeat(64);
const NOW_UTC = 1_765_480_000_000;

function makeValidPolicy() {
  return {
    allowedSymbols: ['BTCUSDT', 'ETHUSDT'],
    allowedTimeframes: ['15m', '1h'] as const,
    minGrade: 'A' as const,
    pinnedStrategyId: 'smc-ict-baseline',
    pinnedStrategyVersion: 1,
    pinnedStrategyHash: VALID_HASH,
    maxOrdersPerDay: 3,
    maxConsecutiveLosses: 2,
    cooldownMinutes: 30,
    maxRiskPerTradePct: 0.5,
    maxDailyLossPct: 2.0,
    executionTarget: 'testnet' as const,
    armTtlMs: 14_400_000,
    soakGate: {
      soakDaysCompleted: MIN_TURBO_SOAK_DAYS,
      completedApprovalTrades: MIN_TURBO_SOAK_APPROVAL_TRADES,
      unrecoveredUnknownOrders: 0,
      riskLimitBypasses: 0,
      auditChainFailures: 0,
      eStopInterruptionPassed: true,
      tiltAuditVerified: true,
      ownerAttestedAtUtc: NOW_UTC - 60_000,
    },
    armingAttestation: {
      confirmationPhrase: 'TURBO' as const,
      attestedByOwner: true,
      attestedAtUtc: NOW_UTC,
    },
  };
}

describe('@liqora/contracts Turbo schemas', () => {
  it('keeps FEATURE_FLAGS.TURBO_EXECUTION.enabled=false during Slice 9A', () => {
    expect(FEATURE_FLAGS.TURBO_EXECUTION.phase).toBe(9);
    expect(FEATURE_FLAGS.TURBO_EXECUTION.enabled).toBe(false);
    expect(FEATURE_FLAGS.TURBO_EXECUTION.plannedLabel).toBe('Planned — Phase 9');
  });

  it('validates all TurboArmingStatus and TurboDisarmReason enum values', () => {
    expect(TurboArmingStatusSchema.options).toEqual(['DISARMED', 'ARMED', 'AUTO_DISARMED']);
    const expectedReasons = [
      'MANUAL_DISARM',
      'E_STOP_ACTIVE',
      'LIVE_LOCKED',
      'STRATEGY_HASH_DRIFT',
      'FEED_DEGRADED',
      'UNKNOWN_ORDER_LOCK',
      'DAILY_ORDER_CAP',
      'DAILY_LOSS_CAP',
      'CONSECUTIVE_LOSS_BREAKER',
      'SOAK_GATE_UNMET',
      'TTL_EXPIRED',
    ] as const;
    for (const reason of expectedReasons) {
      expect(TurboDisarmReasonSchema.parse(reason)).toBe(reason);
    }
    expect(TurboDisarmReasonSchema.options).toHaveLength(expectedReasons.length);
    expect(TurboBlockReasonSchema.safeParse('SYMBOL_COOLDOWN_ACTIVE').success).toBe(true);
    expect(TurboBlockReasonSchema.safeParse('UNKNOWN_REASON').success).toBe(false);
  });

  it('validates bounded TurboPolicyConfigSchema and rejects out-of-bounds or unknown fields', () => {
    const valid = TurboPolicyConfigSchema.parse(makeValidPolicy());
    expect(valid.executionTarget).toBe('testnet');
    expect(valid.maxOrdersPerDay).toBe(3);

    expect(
      TurboPolicyConfigSchema.safeParse({
        ...makeValidPolicy(),
        allowedSymbols: [],
      }).success,
    ).toBe(false);

    expect(
      TurboPolicyConfigSchema.safeParse({
        ...makeValidPolicy(),
        maxOrdersPerDay: 21,
      }).success,
    ).toBe(false);

    expect(
      TurboPolicyConfigSchema.safeParse({
        ...makeValidPolicy(),
        pinnedStrategyHash: 'not-a-sha256',
      }).success,
    ).toBe(false);

    expect(
      TurboPolicyConfigSchema.safeParse({
        ...makeValidPolicy(),
        minGrade: 'SKIP',
      }).success,
    ).toBe(false);

    expect(
      TurboPolicyConfigSchema.safeParse({
        ...makeValidPolicy(),
        unknownField: true,
      }).success,
    ).toBe(false);
  });

  it('enforces exact TURBO confirmation phrase on ArmTurboPolicyCommandSchema', () => {
    expect(
      ArmTurboPolicyCommandSchema.safeParse({
        action: 'ARM',
        confirmationPhrase: 'TURBO',
        policy: makeValidPolicy(),
        nowUtcMs: NOW_UTC,
      }).success,
    ).toBe(true);

    expect(
      ArmTurboPolicyCommandSchema.safeParse({
        action: 'ARM',
        confirmationPhrase: 'turbo',
        policy: makeValidPolicy(),
        nowUtcMs: NOW_UTC,
      }).success,
    ).toBe(false);

    expect(
      DisarmTurboPolicyCommandSchema.safeParse({
        action: 'DISARM',
        nowUtcMs: NOW_UTC,
      }).success,
    ).toBe(true);
  });

  it('validates TurboSoakGateAttestationSchema, TurboArmingStateSchema, and TurboEvaluationVerdictSchema', () => {
    expect(
      TurboSoakGateAttestationSchema.safeParse({
        soakDaysCompleted: 7,
        completedApprovalTrades: 5,
        unrecoveredUnknownOrders: 0,
        riskLimitBypasses: 0,
        auditChainFailures: 0,
        eStopInterruptionPassed: false,
        tiltAuditVerified: false,
        ownerAttestedAtUtc: null,
      }).success,
    ).toBe(true);

    const armingState = TurboArmingStateSchema.parse({
      status: 'ARMED',
      armedAtUtc: NOW_UTC,
      expiresAtUtc: NOW_UTC + 3_600_000,
      disarmedAtUtc: null,
      disarmReason: null,
      pinnedPolicyHash: VALID_HASH,
      dailyWindowDateUtc: '2025-12-11',
      ordersDispatchedToday: 0,
      lastOrderAtUtcBySymbol: {},
      lastDispatchedClientOrderId: null,
      sequence: 1,
    });

    const verdict = TurboEvaluationVerdictSchema.parse({
      verdict: 'BLOCK',
      autoDisarm: true,
      disarmReason: 'E_STOP_ACTIVE',
      blockReasons: ['E_STOP_ACTIVE'],
      riskVetoes: ['E_STOP_ACTIVE'],
      policyHash: VALID_HASH,
      clientOrderId: 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0J9',
      checks: [
        {
          rule: 'TURBO_E_STOP',
          passed: false,
          reasonCode: 'E_STOP_ACTIVE',
          autoDisarm: true,
          actual: 'ENGAGED',
          limit: 'DISARMED',
        },
      ],
      riskVerdict: null,
      nextArmingState: {
        ...armingState,
        status: 'AUTO_DISARMED',
        disarmedAtUtc: NOW_UTC + 1000,
        disarmReason: 'E_STOP_ACTIVE',
        sequence: 2,
      },
      evaluatedAtUtc: NOW_UTC + 1000,
    });

    expect(verdict.autoDisarm).toBe(true);
    expect(verdict.nextArmingState.status).toBe('AUTO_DISARMED');
  });
});
