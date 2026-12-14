import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type {
  ApprovalTicket,
  EmergencyStopState,
  RiskAccountSnapshot,
  RiskMarketSnapshot,
  RiskOrderIntent,
} from '@liqora/contracts';
import {
  createApprovalTicket,
  createInitialEmergencyStopState,
  evaluateRisk,
  transitionApprovalTicket,
} from '../index.js';

const BASE_UTC = 1_765_480_000_000;
const BASE_ID = '01JEZ9W8R0A7V5T4Q3N2M1K0J0';
const BASE_KEY = 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0J1';

function toFixedDecimal(cents: number): string {
  return (cents / 100).toFixed(2);
}

describe('@liqora/risk-engine fast-check property fuzzing', () => {
  it('guarantees E-Stop active NEVER returns ALLOWED', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 100_00, max: 1_000_000_00 }),
        fc.integer({ min: 100_00, max: 200_000_00 }),
        fc.integer({ min: 100, max: 5_000_00 }),
        fc.constantFrom<'BUY' | 'SELL'>('BUY', 'SELL'),
        fc.constantFrom<'testnet' | 'live'>('testnet', 'live'),
        fc.boolean(),
        (equityCents, entryCents, stopCents, side, target, liveEnabled) => {
          const slCents =
            side === 'BUY' ? Math.max(100, entryCents - stopCents) : entryCents + stopCents;
          const tpCents =
            side === 'BUY' ? entryCents + stopCents * 3 : Math.max(100, entryCents - stopCents * 3);

          const eStop: EmergencyStopState = createInitialEmergencyStopState({
            engaged: true,
            reason: 'Fuzz E-Stop',
            source: 'API_KILL_SWITCH',
            engagedAtUtc: BASE_UTC - 100,
          });

          const verdict = evaluateRisk({
            intent: {
              idempotencyKey: BASE_KEY,
              signalId: null,
              strategyId: 'fuzz-strategy',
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
            account: {
              equity: toFixedDecimal(equityCents),
              balance: toFixedDecimal(equityCents),
              freeMargin: toFixedDecimal(equityCents),
              peakEquity: toFixedDecimal(equityCents),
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
            },
            market: {
              symbol: 'BTCUSDT',
              feedState: 'HEALTHY',
              lastFeedUpdateUtcMs: BASE_UTC - 100,
              markPrice: toFixedDecimal(entryCents),
              clockDriftMs: 0,
            },
            config: {
              liveTradingEnabled: liveEnabled,
              autoTradingGate: liveEnabled,
            },
            emergencyStop: eStop,
            nowUtcMs: BASE_UTC,
          });

          expect(verdict.verdict).toBe('VETOED');
          expect(verdict.vetoReasons).toContain('E_STOP_ACTIVE');
        },
      ),
      { numRuns: 150 },
    );
  });

  it('guarantees LIVE_TRADING_ENABLED=false NEVER permits live evaluation or dispatch', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 100_000, max: 10_000_000 }),
        fc.integer({ min: 50_000, max: 100_000_00 }),
        fc.integer({ min: 500, max: 50_000 }),
        fc.boolean(),
        (equityCents, entryCents, stopCents, autoGate) => {
          const verdict = evaluateRisk({
            intent: {
              idempotencyKey: BASE_KEY,
              signalId: null,
              strategyId: 'fuzz-live-lock',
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
            account: {
              equity: toFixedDecimal(equityCents),
              balance: toFixedDecimal(equityCents),
              freeMargin: toFixedDecimal(equityCents),
              peakEquity: toFixedDecimal(equityCents),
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
            },
            market: {
              symbol: 'ETHUSDT',
              feedState: 'HEALTHY',
              lastFeedUpdateUtcMs: BASE_UTC - 50,
              markPrice: toFixedDecimal(entryCents),
              clockDriftMs: 0,
            },
            config: {
              liveTradingEnabled: false,
              autoTradingGate: autoGate,
            },
            emergencyStop: createInitialEmergencyStopState(),
            nowUtcMs: BASE_UTC,
          });

          expect(verdict.verdict).toBe('VETOED');
          expect(verdict.vetoReasons).toContain('LIVE_LOCKED');
        },
      ),
      { numRuns: 150 },
    );
  });

  it('guarantees computed riskPercent NEVER exceeds configured maxRiskPerTradePct when ALLOWED', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 500_00, max: 500_000_00 }),
        fc.integer({ min: 10_000, max: 200_000_00 }),
        fc.integer({ min: 200, max: 100_000 }),
        fc.integer({ min: 2, max: 6 }),
        fc.double({ min: 0.25, max: 2.5, noNaN: true, noDefaultInfinity: true }),
        fc.constantFrom<'BUY' | 'SELL'>('BUY', 'SELL'),
        fc.integer({ min: 0, max: 15 }),
        fc.integer({ min: 0, max: 15 }),
        (
          equityCents,
          entryCents,
          stopCents,
          rrMult,
          maxRiskPctRaw,
          side,
          spreadBps,
          commissionBps,
        ) => {
          const maxRiskPct = Math.round(maxRiskPctRaw * 100) / 100;
          const slCents = side === 'BUY' ? entryCents - stopCents : entryCents + stopCents;
          const tpCents =
            side === 'BUY' ? entryCents + stopCents * rrMult : entryCents - stopCents * rrMult;
          if (slCents <= 0 || tpCents <= 0) {
            return;
          }

          const verdict = evaluateRisk({
            intent: {
              idempotencyKey: BASE_KEY,
              signalId: null,
              strategyId: 'fuzz-sizing',
              symbol: 'BTCUSDT',
              side,
              orderType: 'LIMIT',
              entryPrice: toFixedDecimal(entryCents),
              stopLoss: toFixedDecimal(slCents),
              takeProfit: toFixedDecimal(tpCents),
              executionTarget: 'testnet',
              priceScale: 2,
              qtyScale: 4,
              moneyScale: 2,
            },
            account: {
              equity: toFixedDecimal(equityCents),
              balance: toFixedDecimal(equityCents),
              freeMargin: toFixedDecimal(equityCents),
              peakEquity: toFixedDecimal(equityCents),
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
            },
            market: {
              symbol: 'BTCUSDT',
              feedState: 'HEALTHY',
              lastFeedUpdateUtcMs: BASE_UTC - 100,
              markPrice: toFixedDecimal(entryCents),
              clockDriftMs: 0,
            },
            config: {
              maxRiskPerTradePct: maxRiskPct,
              maxConcurrentOpenRiskPct: Math.min(15, maxRiskPct * 2.5),
              maxSymbolExposurePct: 100,
              spreadBps,
              commissionBps,
              slippageBps: 1,
            },
            emergencyStop: createInitialEmergencyStopState(),
            nowUtcMs: BASE_UTC,
          });

          expect(JSON.stringify(verdict)).not.toContain('NaN');
          expect(JSON.stringify(verdict)).not.toContain('Infinity');

          if (verdict.verdict === 'ALLOWED') {
            expect(verdict.riskPercent).toBeLessThanOrEqual(maxRiskPct);
            expect(verdict.projectedOpenRiskPercent).toBeLessThanOrEqual(
              Math.min(15, maxRiskPct * 2.5),
            );
            expect(verdict.rrRatio).toBeGreaterThanOrEqual(2.0);
            expect(Number(verdict.recommendedQty)).toBeGreaterThan(0);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it('guarantees approval state machine never crashes and never jumps PENDING -> DISPATCHED without approval', () => {
    const account: RiskAccountSnapshot = {
      equity: '25000.00',
      balance: '25000.00',
      freeMargin: '25000.00',
      peakEquity: '25000.00',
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
    };
    const intent: RiskOrderIntent & { readonly idempotencyKey: typeof BASE_KEY } = {
      idempotencyKey: BASE_KEY,
      signalId: null,
      strategyId: 'fuzz-fsm',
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
    };

    const actionArb = fc.record({
      kind: fc.constantFrom<
        'APPROVE' | 'DISPATCH' | 'RECORD_FILL' | 'REJECT' | 'CANCEL' | 'EXPIRE'
      >('APPROVE', 'DISPATCH', 'RECORD_FILL', 'REJECT', 'CANCEL', 'EXPIRE'),
      dtMs: fc.integer({ min: 0, max: 45_000 }),
      eStopEngaged: fc.boolean(),
      tamperHash: fc.boolean(),
      wrongKey: fc.boolean(),
    });

    fc.assert(
      fc.property(fc.array(actionArb, { minLength: 1, maxLength: 20 }), (steps) => {
        const disarmed = createInitialEmergencyStopState();
        const market0: RiskMarketSnapshot = {
          symbol: 'BTCUSDT',
          feedState: 'HEALTHY',
          lastFeedUpdateUtcMs: BASE_UTC,
          markPrice: '90000.00',
          clockDriftMs: 0,
        };
        const created = createApprovalTicket({
          id: BASE_ID,
          intent,
          account,
          market: market0,
          emergencyStop: disarmed,
          nowUtcMs: BASE_UTC,
        });
        expect(created.ok).toBe(true);
        if (!created.ok) return;

        let currentTicket: ApprovalTicket = created.ticket;
        let sawApproved = false;
        let nowCursor = BASE_UTC;

        for (const step of steps) {
          nowCursor += step.dtMs;
          const eStop = createInitialEmergencyStopState({ engaged: step.eStopEngaged });
          const market: RiskMarketSnapshot = { ...market0, lastFeedUpdateUtcMs: nowCursor };
          const hash = step.tamperHash ? 'f'.repeat(64) : currentTicket.approvalHash;
          const key = step.wrongKey
            ? 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0ZZ'
            : currentTicket.idempotencyKey;

          let res;
          switch (step.kind) {
            case 'APPROVE':
              res = transitionApprovalTicket(currentTicket, {
                action: 'APPROVE',
                expectedApprovalHash: hash,
                idempotencyKey: key,
                nowUtcMs: nowCursor,
                account,
                market,
                emergencyStop: eStop,
              });
              break;
            case 'DISPATCH':
              res = transitionApprovalTicket(currentTicket, {
                action: 'DISPATCH',
                expectedApprovalHash: hash,
                idempotencyKey: key,
                nowUtcMs: nowCursor,
                emergencyStop: eStop,
              });
              break;
            case 'RECORD_FILL':
              res = transitionApprovalTicket(currentTicket, {
                action: 'RECORD_FILL',
                filledQuantity: currentTicket.quantity,
                nowUtcMs: nowCursor,
                isFinal: true,
              });
              break;
            case 'REJECT':
              res = transitionApprovalTicket(currentTicket, {
                action: 'REJECT',
                reason: 'Fuzz reject',
                nowUtcMs: nowCursor,
              });
              break;
            case 'CANCEL':
              res = transitionApprovalTicket(currentTicket, {
                action: 'CANCEL',
                reason: 'Fuzz cancel',
                nowUtcMs: nowCursor,
              });
              break;
            case 'EXPIRE':
              res = transitionApprovalTicket(currentTicket, {
                action: 'EXPIRE',
                nowUtcMs: nowCursor,
              });
              break;
          }

          currentTicket = res.ticket;
          if (currentTicket.status === 'APPROVED') {
            sawApproved = true;
          }
          if (currentTicket.status === 'DISPATCHED') {
            // Invariant: NEVER jump PENDING -> DISPATCHED without prior human approval
            expect(sawApproved).toBe(true);
            expect(currentTicket.approvedAtUtc).not.toBeNull();
            // Invariant: NEVER dispatch while E-Stop engaged on the successful transition
            if (res.ok && step.kind === 'DISPATCH' && !res.idempotentReplay) {
              expect(step.eStopEngaged).toBe(false);
              expect(nowCursor).toBeLessThanOrEqual(currentTicket.expiresAtUtc);
            }
          }
        }
      }),
      { numRuns: 150 },
    );
  });
});
