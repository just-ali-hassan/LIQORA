import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ApprovalTicketSchema, type ApprovalTicket } from '@liqora/contracts';
import { LiveTradingRepoError, bootStorage } from '../index.js';

function makeTestTicket(overrides: {
  readonly id: string;
  readonly idempotencyKey: `lq-${string}`;
  readonly symbol?: string;
  readonly side?: 'BUY' | 'SELL';
  readonly entryPrice?: string;
  readonly stopLoss?: string;
  readonly takeProfit?: string;
  readonly nowUtcMs: number;
}): ApprovalTicket {
  const symbol = overrides.symbol ?? 'BTCUSDT';
  const side = overrides.side ?? 'BUY';
  const entryPrice = overrides.entryPrice ?? '90000.00';
  const stopLoss = overrides.stopLoss ?? '88000.00';
  const takeProfit = overrides.takeProfit ?? '95000.00';
  const quantity = '0.0500';
  const approvalHash = createHash('sha256')
    .update(
      JSON.stringify({
        idempotencyKey: overrides.idempotencyKey,
        symbol,
        side,
        entryPrice,
        stopLoss,
        takeProfit,
        quantity,
      }),
      'utf8',
    )
    .digest('hex');

  return ApprovalTicketSchema.parse({
    id: overrides.id,
    idempotencyKey: overrides.idempotencyKey,
    signalId: null,
    strategyId: 'smc-ict-baseline',
    symbol,
    side,
    orderType: 'LIMIT',
    entryPrice,
    stopLoss,
    takeProfit,
    quantity,
    riskAmount: '100.00',
    riskPercent: 1.0,
    executionTarget: 'testnet',
    status: 'PENDING',
    createdAtUtc: overrides.nowUtcMs,
    expiresAtUtc: overrides.nowUtcMs + 30_000,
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
      symbolExposurePercent: 45,
      worstCaseLossAmount: '100.00',
      notionalExposure: '4500.00',
      rrRatio: 2.5,
      feedState: 'HEALTHY',
      evaluatedAtUtc: overrides.nowUtcMs,
    },
    approvalHash,
  });
}

describe('packages/storage Phase 8 LiveTradingRepo & risk_state persistence', () => {
  const baseNow = Date.UTC(2026, 11, 14, 15, 0, 0);

  function createVirtualClock(initial = baseNow) {
    let now = initial;
    return {
      clock: { nowUtcMs: () => now },
      advance: (ms: number) => {
        now += ms;
      },
    };
  }

  it('boots with Phase 8 migration, enforces unique idempotencyKey, and verifies hash-chained audit_events', async () => {
    const vc = createVirtualClock();
    const runtime = await bootStorage({
      dbPath: ':memory:',
      clock: vc.clock,
      seedPhase1: true,
    });

    try {
      expect(runtime.bootStatus.quickCheck).toBe('ok');
      expect(runtime.bootStatus.auditVerification.valid).toBe(true);

      const account = runtime.repos.live.ensureAccount('testnet', 'binance-spot-testnet');
      expect(account.executionTarget).toBe('testnet');
      expect(account.lastSyncedBalance).toBe('10000.00');

      const ticket = makeTestTicket({
        id: '01JEZ9W8R0A7V5T4Q3N2M1K0P1',
        idempotencyKey: 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0P2',
        nowUtcMs: vc.clock.nowUtcMs(),
      });

      const persistedTicket = runtime.repos.live.createApprovalTicket({
        ticket,
        provider: 'binance-spot-testnet',
        riskVerdictSummary: {
          verdict: 'ALLOWED',
          vetoReasons: [],
          rrRatio: 2.5,
          riskPercent: 1.0,
        },
        audit: { source: 'test:storage' },
      });

      expect(persistedTicket.status).toBe('PENDING');
      expect(persistedTicket.idempotencyKey).toBe('lq-01JEZ9W8R0A7V5T4Q3N2M1K0P2');

      // Duplicate idempotencyKey throws CONFLICT
      expect(() =>
        runtime.repos.live.createApprovalTicket({
          ticket: { ...ticket, id: '01JEZ9W8R0A7V5T4Q3N2M1K0P9' },
          provider: 'binance-spot-testnet',
          riskVerdictSummary: {
            verdict: 'ALLOWED',
            vetoReasons: [],
            rrRatio: 2.5,
            riskPercent: 1.0,
          },
          audit: { source: 'test:storage' },
        }),
      ).toThrowError(LiveTradingRepoError);

      // Approve -> write-ahead order -> fill -> open position -> RiskAccountSnapshot
      vc.advance(2_000);
      const committed = runtime.repos.live.commitApprovalWriteAheadOrder({
        approvedTicket: {
          ...persistedTicket,
          status: 'APPROVED',
          approvedAtUtc: vc.clock.nowUtcMs(),
        },
        orderId: '01JEZ9W8R0A7V5T4Q3N2M1K0P3',
        accountId: account.id,
        provider: 'binance-spot-testnet',
        mode: 'APPROVAL',
        audit: { source: 'test:storage' },
      });
      expect(committed.ticket.status).toBe('APPROVED');
      expect(committed.order.status).toBe('SUBMITTING');

      const filledOutcome = runtime.repos.live.recordBrokerOutcome({
        orderId: committed.order.id,
        approvalRequestId: committed.ticket.id,
        brokerOrderId: '987654321',
        orderStatus: 'FILLED',
        ticketStatus: 'FILLED',
        filledQty: committed.ticket.quantity,
        avgFillPrice: '90000.00',
        fills: [
          {
            brokerFillId: 'fill-987654321-1',
            price: '90000.00',
            qty: committed.ticket.quantity,
            fee: '0.50',
            feeAsset: 'USDT',
            filledUtcMs: vc.clock.nowUtcMs(),
          },
        ],
        openPositionRiskAmount: committed.ticket.riskAmount,
        openPositionRiskPct: committed.ticket.riskPercent,
        audit: { source: 'test:storage' },
      });

      expect(filledOutcome.order.status).toBe('FILLED');
      expect(filledOutcome.ticket?.status).toBe('FILLED');
      expect(filledOutcome.fills).toHaveLength(1);

      const snapshotAfterFill = runtime.repos.live.buildRiskAccountSnapshot(
        'testnet',
        'binance-spot-testnet',
        vc.clock.nowUtcMs(),
      );
      expect(snapshotAfterFill.openPositionsCount).toBe(1);
      expect(snapshotAfterFill.openRiskAmount).toBe('100.00');
      expect(snapshotAfterFill.symbolNotionalExposureBySymbol['BTCUSDT']).toBe('4500.00');

      const positions = runtime.repos.live.listPositions({
        executionTarget: 'testnet',
        status: 'OPEN',
      });
      expect(positions).toHaveLength(1);
      const openPos = positions[0]!;

      // Close 1 losing position via closePositionRecord (emits PositionClosed) + 2 more losses -> trips LIVE tilt lock
      vc.advance(1_000);
      const closedPos = runtime.repos.live.closePositionRecord(
        openPos.id,
        '-50.00',
        '10000.00',
        { source: 'test:storage' },
        { tiltConsecutiveLosses: 3 },
      );
      expect(closedPos.status).toBe('CLOSED');

      for (let i = 0; i < 2; i += 1) {
        vc.advance(1_000);
        runtime.repos.riskState.recordClosedTradeOutcome('LIVE', {
          realizedPnl: '-50.00',
          accountEquity: '10000.00',
          tiltConsecutiveLosses: 3,
        });
      }

      const liveRisk = runtime.repos.riskState.get('LIVE');
      const paperRisk = runtime.repos.riskState.get('PAPER');
      expect(liveRisk.consecutiveLosses).toBe(3);
      expect(liveRisk.dailyRealizedPnl).toBe('-150.00');
      expect(liveRisk.dailyLossPct).toBe(1.5);
      expect(liveRisk.tiltLocked).toBe(true);
      expect(liveRisk.tiltLockReason).toBe('3_CONSECUTIVE_LOSSES');
      expect(paperRisk.tiltLocked).toBe(false);
      expect(paperRisk.consecutiveLosses).toBe(0);

      runtime.repos.live.overrideLiveTilt({
        reason: 'Reviewed losses cleanly',
        audit: { source: 'test:storage' },
      });
      expect(runtime.repos.riskState.get('LIVE').tiltLocked).toBe(false);

      // Audit chain integrity remains 100% valid
      const verified = runtime.repos.audit.verifyHashChain();
      expect(verified.valid).toBe(true);
      expect(verified.checkedRows).toBeGreaterThanOrEqual(8);
    } finally {
      runtime.close();
    }
  });

  it('cancels pending approvals on E-Stop and rolls over daily risk window at UTC midnight', async () => {
    const vc = createVirtualClock(Date.UTC(2026, 11, 14, 23, 55, 0));
    const runtime = await bootStorage({
      dbPath: ':memory:',
      clock: vc.clock,
      seedPhase1: true,
    });

    try {
      const ticket = makeTestTicket({
        id: '01JEZ9W8R0A7V5T4Q3N2M1K0Q1',
        idempotencyKey: 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0Q2',
        symbol: 'ETHUSDT',
        side: 'SELL',
        entryPrice: '3200.00',
        stopLoss: '3280.00',
        takeProfit: '3000.00',
        nowUtcMs: vc.clock.nowUtcMs(),
      });

      runtime.repos.live.createApprovalTicket({
        ticket,
        provider: 'binance-spot-testnet',
        riskVerdictSummary: {
          verdict: 'ALLOWED',
          vetoReasons: [],
          rrRatio: 2.5,
          riskPercent: 1.0,
        },
        audit: { source: 'test:estop' },
      });

      runtime.repos.riskState.engageEmergencyStop('LIVE', 'Test E-Stop');
      const cancelled = runtime.repos.live.cancelPendingApprovalsOnEStop('Test E-Stop', {
        source: 'test:estop',
      });
      expect(cancelled).toHaveLength(1);
      expect(cancelled[0]?.status).toBe('CANCELLED');
      expect(runtime.repos.live.countPendingApprovals()).toBe(0);

      // Advance past UTC midnight -> daily counters roll over cleanly, E-Stop stays ENGAGED
      runtime.repos.riskState.incrementDailyTradeCount('LIVE');
      expect(runtime.repos.riskState.get('LIVE').dailyTradeCount).toBe(1);

      vc.advance(10 * 60_000); // 2026-12-15 00:05 UTC
      const rolled = runtime.repos.riskState.rolloverWindowsIfNeeded('LIVE');
      expect(rolled.dailyTradeCount).toBe(0);
      expect(rolled.dailyWindowDateUtc).toBe('2026-12-15');
      expect(rolled.emergencyStopEngaged).toBe(true);

      expect(runtime.repos.audit.verifyHashChain().valid).toBe(true);
    } finally {
      runtime.close();
    }
  });
});
