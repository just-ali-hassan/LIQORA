import { describe, expect, it } from 'vitest';
import {
  TurboPolicyConfigSchema,
  type TurboArmingState,
  type TurboPolicyConfig,
} from '@liqora/contracts';
import {
  DEFAULT_TESTNET_ACCOUNT_ID,
  TurboRepoError,
  bootStorage,
  computeCanonicalTurboPolicyHash,
} from '../index.js';

function createVirtualClock(initial = Date.UTC(2026, 11, 1, 12, 0, 0)) {
  let now = initial;
  return {
    clock: { nowUtcMs: () => now },
    advance: (ms: number) => {
      now += ms;
    },
    set: (next: number) => {
      now = next;
    },
  };
}

function makeSamplePolicy(
  pinnedStrategyId: string,
  pinnedStrategyVersion: number,
  pinnedStrategyHash: string,
  overrides: Partial<TurboPolicyConfig> = {},
): TurboPolicyConfig {
  return TurboPolicyConfigSchema.parse({
    allowedSymbols: ['BTCUSDT'],
    allowedTimeframes: ['15m', '1h'],
    minGrade: 'A',
    pinnedStrategyId,
    pinnedStrategyVersion,
    pinnedStrategyHash,
    maxOrdersPerDay: 3,
    maxConsecutiveLosses: 2,
    cooldownMinutes: 30,
    maxRiskPerTradePct: 0.5,
    maxDailyLossPct: 2.0,
    executionTarget: 'testnet',
    armTtlMs: 14_400_000,
    soakGate: {
      soakDaysCompleted: 0,
      completedApprovalTrades: 0,
      unrecoveredUnknownOrders: 0,
      riskLimitBypasses: 0,
      auditChainFailures: 0,
      eStopInterruptionPassed: false,
      tiltAuditVerified: false,
      ownerAttestedAtUtc: null,
    },
    armingAttestation: {
      confirmationPhrase: null,
      attestedByOwner: false,
      attestedAtUtc: null,
    },
    ...overrides,
  });
}

describe('packages/storage Phase 9 TurboRepo & soak-gate persistence', () => {
  it('boots with Phase 9 migration, persists Turbo state/policy, and verifies hash-chained audit_events', async () => {
    const vc = createVirtualClock();
    const runtime = await bootStorage({
      dbPath: ':memory:',
      clock: vc.clock,
      seedPhase1: true,
    });

    try {
      expect(runtime.bootStatus.quickCheck).toBe('ok');
      expect(runtime.bootStatus.auditVerification.valid).toBe(true);

      const initial = runtime.repos.turbo.getPersistedState();
      expect(initial.state.status).toBe('DISARMED');
      expect(initial.policy.executionTarget).toBe('testnet');

      const strat = runtime.repos.strategies.getActiveStrategy();
      expect(strat).not.toBeNull();
      const policy = makeSamplePolicy(
        strat!.id,
        strat!.activeVersion!.versionNumber,
        'a'.repeat(64),
      );
      const policyHash = computeCanonicalTurboPolicyHash(policy);

      const updated = runtime.repos.turbo.updatePolicy({
        policy,
        policyHash,
        audit: { source: 'test:turbo-repo' },
      });
      expect(updated.disarmedOnEdit).toBe(false);
      expect(updated.snapshot.policyHash).toBe(policyHash);

      const armedState: TurboArmingState = {
        status: 'ARMED',
        armedAtUtc: vc.clock.nowUtcMs(),
        expiresAtUtc: vc.clock.nowUtcMs() + policy.armTtlMs,
        disarmedAtUtc: null,
        disarmReason: null,
        pinnedPolicyHash: policyHash,
        dailyWindowDateUtc: '2026-12-01',
        ordersDispatchedToday: 0,
        lastOrderAtUtcBySymbol: {},
        lastDispatchedClientOrderId: null,
        sequence: 1,
      };
      const armed = runtime.repos.turbo.commitArmSuccess({
        nextState: armedState,
        policy,
        policyHash,
        ownerAttestedAtUtc: vc.clock.nowUtcMs(),
        audit: { source: 'test:turbo-repo' },
      });
      expect(armed.state.status).toBe('ARMED');

      // Editing policy while armed must automatically disarm so edits never take effect silently
      vc.advance(1000);
      const editedPolicy = makeSamplePolicy(
        strat!.id,
        strat!.activeVersion!.versionNumber,
        'a'.repeat(64),
        { maxOrdersPerDay: 2 },
      );
      const editedHash = computeCanonicalTurboPolicyHash(editedPolicy);
      const afterEdit = runtime.repos.turbo.updatePolicy({
        policy: editedPolicy,
        policyHash: editedHash,
        audit: { source: 'test:turbo-repo' },
      });
      expect(afterEdit.disarmedOnEdit).toBe(true);
      expect(afterEdit.snapshot.state.status).toBe('DISARMED');
      expect(afterEdit.snapshot.state.disarmReason).toBe('MANUAL_DISARM');

      // Auto-disarm transitions ARMED -> AUTO_DISARMED with exact reason
      vc.advance(1000);
      runtime.repos.turbo.commitArmSuccess({
        nextState: {
          ...armedState,
          armedAtUtc: vc.clock.nowUtcMs(),
          expiresAtUtc: vc.clock.nowUtcMs() + editedPolicy.armTtlMs,
          pinnedPolicyHash: editedHash,
          sequence: afterEdit.snapshot.state.sequence + 1,
        },
        policy: editedPolicy,
        policyHash: editedHash,
        ownerAttestedAtUtc: vc.clock.nowUtcMs(),
        audit: { source: 'test:turbo-repo' },
      });
      vc.advance(1000);
      const autoDisarmRes = runtime.repos.turbo.commitAutoDisarm({
        disarmReason: 'E_STOP_ACTIVE',
        detail: 'Emergency Stop engaged during test',
        audit: { source: 'test:turbo-repo' },
      });
      expect(autoDisarmRes.transitioned).toBe(true);
      expect(autoDisarmRes.snapshot.state.status).toBe('AUTO_DISARMED');
      expect(autoDisarmRes.snapshot.state.disarmReason).toBe('E_STOP_ACTIVE');

      const auditCheck = runtime.repos.audit.verifyHashChain();
      expect(auditCheck.valid).toBe(true);
    } finally {
      runtime.close();
    }
  });

  it('enforces unique lq-<ULID> idempotencyKey and deterministic candle deduplication constraints', async () => {
    const vc = createVirtualClock();
    const runtime = await bootStorage({
      dbPath: ':memory:',
      clock: vc.clock,
      seedPhase1: true,
    });

    try {
      const stateSnap = runtime.repos.turbo.getPersistedState();
      const now = vc.clock.nowUtcMs();
      const strategyHash = stateSnap.policy.pinnedStrategyHash;

      const firstKey = 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0Z1' as const;
      const secondKey = 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0Z2' as const;
      const candleClose = now - 60_000;

      const commit1 = runtime.repos.turbo.commitTurboWriteAheadDispatch({
        evaluationId: '01JEZ9W8R0A7V5T4Q3N2M1K0E1',
        orderId: '01JEZ9W8R0A7V5T4Q3N2M1K0A1',
        accountId: DEFAULT_TESTNET_ACCOUNT_ID,
        provider: 'binance-spot-testnet',
        idempotencyKey: firstKey,
        signalId: 'sig-1',
        symbol: 'BTCUSDT',
        timeframe: '15m',
        candleCloseTimeUtc: candleClose,
        strategyId: stateSnap.policy.pinnedStrategyId,
        strategyVersion: stateSnap.policy.pinnedStrategyVersion,
        strategyHash,
        policyHash: stateSnap.policyHash,
        executionTarget: 'testnet',
        side: 'BUY',
        orderType: 'LIMIT',
        qty: '0.0100',
        entryPrice: '90000.00',
        stopLoss: '88000.00',
        takeProfit: '94000.00',
        nextArmingState: {
          ...stateSnap.state,
          status: 'ARMED',
          armedAtUtc: now,
          expiresAtUtc: now + 60_000,
          pinnedPolicyHash: stateSnap.policyHash,
          dailyWindowDateUtc: '2026-12-01',
          ordersDispatchedToday: 1,
          lastOrderAtUtcBySymbol: { BTCUSDT: now },
          lastDispatchedClientOrderId: firstKey,
          sequence: 1,
        },
        evaluatedAtUtc: now,
        audit: { source: 'test:turbo-dedup' },
      });

      expect(commit1.evaluation.idempotencyKey).toBe(firstKey);
      expect(commit1.evaluation.outcome).toBe('DISPATCHED');

      // Duplicate candle (same symbol, timeframe, candleCloseTimeUtc, strategyHash) with different idempotencyKey MUST fail
      expect(() =>
        runtime.repos.turbo.commitTurboWriteAheadDispatch({
          evaluationId: '01JEZ9W8R0A7V5T4Q3N2M1K0E2',
          orderId: '01JEZ9W8R0A7V5T4Q3N2M1K0A2',
          accountId: DEFAULT_TESTNET_ACCOUNT_ID,
          provider: 'binance-spot-testnet',
          idempotencyKey: secondKey,
          signalId: 'sig-1',
          symbol: 'BTCUSDT',
          timeframe: '15m',
          candleCloseTimeUtc: candleClose,
          strategyId: stateSnap.policy.pinnedStrategyId,
          strategyVersion: stateSnap.policy.pinnedStrategyVersion,
          strategyHash,
          policyHash: stateSnap.policyHash,
          executionTarget: 'testnet',
          side: 'BUY',
          orderType: 'LIMIT',
          qty: '0.0100',
          entryPrice: '90000.00',
          stopLoss: '88000.00',
          takeProfit: '94000.00',
          nextArmingState: commit1.snapshot.state,
          evaluatedAtUtc: now + 1000,
          audit: { source: 'test:turbo-dedup' },
        }),
      ).toThrowError(TurboRepoError);

      // Duplicate idempotencyKey on a different candle MUST also fail
      expect(() =>
        runtime.repos.turbo.commitTurboWriteAheadDispatch({
          evaluationId: '01JEZ9W8R0A7V5T4Q3N2M1K0E3',
          orderId: '01JEZ9W8R0A7V5T4Q3N2M1K0A3',
          accountId: DEFAULT_TESTNET_ACCOUNT_ID,
          provider: 'binance-spot-testnet',
          idempotencyKey: firstKey,
          signalId: 'sig-2',
          symbol: 'BTCUSDT',
          timeframe: '15m',
          candleCloseTimeUtc: candleClose + 900_000,
          strategyId: stateSnap.policy.pinnedStrategyId,
          strategyVersion: stateSnap.policy.pinnedStrategyVersion,
          strategyHash,
          policyHash: stateSnap.policyHash,
          executionTarget: 'testnet',
          side: 'BUY',
          orderType: 'LIMIT',
          qty: '0.0100',
          entryPrice: '90000.00',
          stopLoss: '88000.00',
          takeProfit: '94000.00',
          nextArmingState: commit1.snapshot.state,
          evaluatedAtUtc: now + 2000,
          audit: { source: 'test:turbo-dedup' },
        }),
      ).toThrowError(TurboRepoError);

      expect(runtime.repos.audit.verifyHashChain().valid).toBe(true);
    } finally {
      runtime.close();
    }
  });

  it('computes deterministic Phase 8 -> Phase 9 soak-gate progress strictly from SQLite history', async () => {
    const startNow = Date.UTC(2026, 11, 1, 0, 0, 0);
    const vc = createVirtualClock(startNow);
    const runtime = await bootStorage({
      dbPath: ':memory:',
      clock: vc.clock,
      seedPhase1: true,
    });

    try {
      const initialSoak = runtime.repos.turbo.computeSoakGateProgress(vc.clock.nowUtcMs());
      expect(initialSoak.eligible).toBe(false);
      expect(initialSoak.completedApprovalTrades).toBe(0);
      expect(initialSoak.soakDaysCompleted).toBe(0);
      expect(initialSoak.eStopInterruptionPassed).toBe(false);
      expect(initialSoak.tiltAuditVerified).toBe(false);

      // Seed 20 filled APPROVAL orders via LiveTradingRepo
      for (let i = 0; i < 20; i += 1) {
        const suffix = String(i).padStart(2, '0');
        const ticketId = `01JEZ9W8R0A7V5T4Q3N2M1K1${suffix}`;
        const orderId = `01JEZ9W8R0A7V5T4Q3N2M1K2${suffix}`;
        const clientOrderId = `lq-01JEZ9W8R0A7V5T4Q3N2M1K3${suffix}` as const;

        const ticket = runtime.repos.live.createApprovalTicket({
          ticket: {
            id: ticketId,
            idempotencyKey: clientOrderId,
            signalId: null,
            strategyId: 'smc-ict-baseline',
            symbol: 'BTCUSDT',
            side: 'BUY',
            orderType: 'LIMIT',
            entryPrice: '90000.00',
            stopLoss: '88000.00',
            takeProfit: '94000.00',
            quantity: '0.0100',
            riskAmount: '20.00',
            riskPercent: 0.5,
            executionTarget: 'testnet',
            status: 'PENDING',
            createdAtUtc: vc.clock.nowUtcMs(),
            expiresAtUtc: vc.clock.nowUtcMs() + 30_000,
            approvedAtUtc: null,
            dispatchedAtUtc: null,
            terminalAtUtc: null,
            decisionReason: null,
            filledQuantity: '0',
            brokerOrderId: null,
            riskSnapshot: {
              equity: '10000.00',
              openRiskPercent: 0,
              dailyLossPercent: 0,
              drawdownPercent: 0,
              openPositionsCount: 0,
              symbolExposurePercent: 9,
              worstCaseLossAmount: '20.00',
              notionalExposure: '900.00',
              rrRatio: 2.0,
              feedState: 'HEALTHY',
              evaluatedAtUtc: vc.clock.nowUtcMs(),
            },
            approvalHash: 'b'.repeat(64),
          },
          provider: 'binance-spot-testnet',
          riskVerdictSummary: {
            verdict: 'ALLOWED',
            vetoReasons: [],
            rrRatio: 2.0,
            riskPercent: 0.5,
          },
          audit: { source: 'test:soak-seed' },
        });

        runtime.repos.live.commitApprovalWriteAheadOrder({
          approvedTicket: {
            ...ticket,
            status: 'APPROVED',
            approvedAtUtc: vc.clock.nowUtcMs(),
          },
          orderId,
          accountId: DEFAULT_TESTNET_ACCOUNT_ID,
          provider: 'binance-spot-testnet',
          mode: 'APPROVAL',
          audit: { source: 'test:soak-seed' },
        });

        runtime.repos.live.recordBrokerOutcome({
          orderId,
          approvalRequestId: ticketId,
          brokerOrderId: `brk-${i}`,
          orderStatus: 'FILLED',
          ticketStatus: 'FILLED',
          filledQty: '0.0100',
          avgFillPrice: '90000.00',
          audit: { source: 'test:soak-seed' },
        });
        vc.advance(60_000);
      }

      // Record E-Stop drill and Tilt audit verification
      runtime.repos.audit.append({
        eventType: 'EmergencyStopEngaged',
        occurredUtcMs: vc.clock.nowUtcMs(),
        source: 'test:soak-drill',
        correlationId: null,
        payload: { reason: 'Phase 8 E-Stop interruption verification' },
      });
      runtime.repos.live.overrideLiveTilt({
        reason: 'Phase 8 Tilt audit verification drill',
        audit: { source: 'test:soak-drill' },
      });

      // Still < 14 days -> NOT eligible yet
      const day1Soak = runtime.repos.turbo.computeSoakGateProgress(vc.clock.nowUtcMs());
      expect(day1Soak.completedApprovalTrades).toBe(20);
      expect(day1Soak.soakDaysCompleted).toBeLessThan(14);
      expect(day1Soak.eligible).toBe(false);

      // Advance clock past 14 days -> eligible!
      vc.set(startNow + 14 * 86_400_000 + 60_000);
      const day14Soak = runtime.repos.turbo.computeSoakGateProgress(vc.clock.nowUtcMs());
      expect(day14Soak.completedApprovalTrades).toBe(20);
      expect(day14Soak.soakDaysCompleted).toBeGreaterThanOrEqual(14);
      expect(day14Soak.eStopInterruptionPassed).toBe(true);
      expect(day14Soak.tiltAuditVerified).toBe(true);
      expect(day14Soak.unrecoveredUnknownOrders).toBe(0);
      expect(day14Soak.auditChainFailures).toBe(0);
      expect(day14Soak.eligible).toBe(true);
      expect(day14Soak.unmetReasons).toEqual([]);
    } finally {
      runtime.close();
    }
  });
});
