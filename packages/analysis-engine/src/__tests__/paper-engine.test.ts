import { readFileSync } from 'node:fs';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  PaperAccountSchema,
  PaperFillSchema,
  PaperOrderSchema,
  PaperPositionSchema,
  type Candle,
  type ClientOrderId,
} from '@liqora/contracts';
import {
  INTERNAL_PRICE_SCALE,
  applyExecutionCostToPrice,
  cancelPaperOrder,
  closePaperPosition,
  computeCommissionFeeScaled,
  computeRiskBasedPositionSize,
  createPaperLedgerState,
  divScaled,
  formatScaledBigInt,
  mulScaled,
  overridePaperTilt,
  parseDecimalToScaledBigInt,
  placePaperOrder,
  processCandleOnPaperLedger,
  quantizeScaled,
  resetPaperLedger,
  serializePaperAccount,
  serializePaperLedgerView,
  utcMsToDateKey,
} from '../index.js';

const STRATEGY_ID = '01J00000000000000000000001';
const T0 = Date.UTC(2026, 2, 10, 12, 0, 0);
const STEP = 900_000;

function makeCandle(
  idx: number,
  open: number,
  high: number,
  low: number,
  close: number,
  isClosed: boolean = true,
): Candle {
  const openTimeUtcMs = T0 + idx * STEP;
  return {
    openTimeUtcMs,
    closeTimeUtcMs: openTimeUtcMs + STEP,
    open: open.toFixed(2),
    high: high.toFixed(2),
    low: low.toFixed(2),
    close: close.toFixed(2),
    volume: '250.00',
    isClosed,
  };
}

describe('@liqora/analysis-engine pure paper-trading state machine (PAPER_SIMULATED)', () => {
  it('verifies pure BigInt math, UTC civil date conversion, cost model, and risk-based sizing', () => {
    expect(utcMsToDateKey(Date.UTC(2024, 1, 29, 23, 59, 59))).toBe('2024-02-29');
    expect(utcMsToDateKey(Date.UTC(2026, 2, 8, 7, 30, 0))).toBe('2026-03-08');

    const a = parseDecimalToScaledBigInt('12.50', INTERNAL_PRICE_SCALE);
    const b = parseDecimalToScaledBigInt('4.00', INTERNAL_PRICE_SCALE);
    expect(formatScaledBigInt(mulScaled(a, b), 2)).toBe('50.00');
    expect(formatScaledBigInt(divScaled(a, b), 4)).toBe('3.1250');
    expect(divScaled(a, 0n)).toBe(0n);
    expect(
      formatScaledBigInt(
        quantizeScaled(parseDecimalToScaledBigInt('10.126', INTERNAL_PRICE_SCALE), 2),
        2,
      ),
    ).toBe('10.13');

    const costModel = { spreadBps: 2, commissionBps: 5, slippageBps: 1 };
    const rawBuy = parseDecimalToScaledBigInt('100.00', INTERNAL_PRICE_SCALE);
    // delta = (2 + 2*1) / 2_000_000 = 2 bps -> 100.02
    const effBuy = applyExecutionCostToPrice({
      rawPriceScaled: rawBuy,
      side: 'BUY',
      costModel,
      priceScale: 2,
    });
    expect(formatScaledBigInt(effBuy, 2)).toBe('100.02');

    const effSell = applyExecutionCostToPrice({
      rawPriceScaled: rawBuy,
      side: 'SELL',
      costModel,
      priceScale: 2,
    });
    expect(formatScaledBigInt(effSell, 2)).toBe('99.98');

    const fee = computeCommissionFeeScaled({
      effectivePriceScaled: effBuy,
      qtyScaled: parseDecimalToScaledBigInt('10.0000', INTERNAL_PRICE_SCALE),
      commissionBps: 5,
      moneyScale: 2,
    });
    // 1000.20 * 0.0005 = 0.5001 -> 0.50
    expect(formatScaledBigInt(fee, 2)).toBe('0.50');

    const sizing = computeRiskBasedPositionSize({
      equityScaled: parseDecimalToScaledBigInt('10000.00', INTERNAL_PRICE_SCALE),
      freeMarginScaled: parseDecimalToScaledBigInt('10000.00', INTERNAL_PRICE_SCALE),
      leverageScaled: parseDecimalToScaledBigInt('1', INTERNAL_PRICE_SCALE),
      riskPct: 1.0, // max $100 risk
      entryPriceScaled: rawBuy,
      slPriceScaled: parseDecimalToScaledBigInt('95.00', INTERNAL_PRICE_SCALE),
      side: 'BUY',
      costModel,
      priceScale: 2,
      qtyScale: 4,
      moneyScale: 2,
    });
    // Effective entry = 100.02, stop distance = 5.02 -> 100 / 5.02 = 19.9203
    expect(formatScaledBigInt(sizing.qtyScaled, 4)).toBe('19.9203');
    expect(Number(sizing.riskAmountScaled) / 1e12).toBeLessThanOrEqual(100.01);
  });

  it('executes MARKET order immediately with spread/slippage/fees, tracks equity, and closes manually with exact PnL conservation', () => {
    let state = createPaperLedgerState({
      initialBalance: '10000.00',
      createdUtcMs: T0,
      costModel: { spreadBps: 2, commissionBps: 10, slippageBps: 1 },
    });
    expect(state.mode).toBe('PAPER_SIMULATED');
    expect(PaperAccountSchema.parse(serializePaperAccount(state)).equity).toBe('10000.00');

    const placed = placePaperOrder(
      state,
      {
        clientOrderId: 'lq-01J00000000000000000000010' as ClientOrderId,
        strategyVersionId: STRATEGY_ID,
        symbol: 'BTCUSDT',
        side: 'BUY',
        orderType: 'MARKET',
        qty: '10.0000',
        entryPrice: '100.00',
        slPrice: '95.00',
        tpPrice: '110.00',
      },
      T0,
    );
    expect(placed.accepted).toBe(true);
    expect(placed.idempotentReplay).toBe(false);
    expect(PaperOrderSchema.parse(placed.order).status).toBe('FILLED');
    expect(PaperPositionSchema.parse(placed.position!).avgEntryPrice).toBe('100.02');
    expect(PaperFillSchema.parse(placed.fill!).fee).toBe('1.00'); // 1000.20 * 10bps = 1.00
    state = placed.state;

    // Idempotent replay with same clientOrderId returns existing order without mutating state
    const replay = placePaperOrder(
      state,
      {
        clientOrderId: 'lq-01J00000000000000000000010' as ClientOrderId,
        strategyVersionId: STRATEGY_ID,
        symbol: 'BTCUSDT',
        side: 'BUY',
        orderType: 'MARKET',
        qty: '10.0000',
        entryPrice: '100.00',
        slPrice: '95.00',
        tpPrice: '110.00',
      },
      T0 + 1000,
    );
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.state).toBe(state);

    // Mark-to-market on candle 1 (close 104.00 -> unrealized = (104 - 100.02)*10 = +39.80)
    const tick = processCandleOnPaperLedger(state, {
      symbol: 'BTCUSDT',
      candle: makeCandle(1, 100, 104.5, 99.5, 104),
    });
    state = tick.state;
    const accMid = serializePaperAccount(state);
    expect(accMid.currentBalance).toBe('9999.00');
    expect(accMid.unrealizedPnl).toBe('39.80');
    expect(accMid.equity).toBe('10038.80');

    // Manual close at 105.00 -> effective exit 104.98, exit fee = 1049.80 * 10bps = 1.05
    // netPnl = (104.98 - 100.02)*10 - (1.00 + 1.05) = 49.60 - 2.05 = 47.55
    const posId = placed.position!.id;
    const closed = closePaperPosition(
      state,
      { positionId: posId, exitPrice: '105.00', reason: 'MANUAL' },
      T0 + 2 * STEP,
    );
    expect(closed.closed).toBe(true);
    expect(closed.position?.realizedPnl).toBe('47.55');
    expect(closed.position?.closeReason).toBe('MANUAL');

    const accFinal = serializePaperAccount(closed.state);
    expect(accFinal.currentBalance).toBe('10047.55');
    expect(accFinal.realizedPnl).toBe('47.55');
    expect(accFinal.equity).toBe('10047.55');
    expect(accFinal.usedMargin).toBe('0.00');
  });

  it('enforces subsequent-bar LIMIT/STOP fills, same-bar entry+SL check, invalidation, and live vs closed rules', () => {
    let state = createPaperLedgerState({
      initialBalance: '10000.00',
      createdUtcMs: T0,
      costModel: { spreadBps: 0, commissionBps: 0, slippageBps: 0 },
    });

    // Place LIMIT BUY at T0 + STEP (candle 0 close)
    const lim = placePaperOrder(
      state,
      {
        strategyVersionId: STRATEGY_ID,
        symbol: 'BTCUSDT',
        side: 'BUY',
        orderType: 'LIMIT',
        qty: '5.0000',
        entryPrice: '100.00',
        slPrice: '98.00',
        tpPrice: '106.00',
        invalidationPrice: '98.50',
      },
      T0 + STEP,
    );
    expect(lim.accepted).toBe(true);
    expect(lim.order.status).toBe('PENDING');
    state = lim.state;

    // Candle 0 itself (closeTimeUtcMs === T0 + STEP) MUST NOT fill the order placed at T0 + STEP
    const sameBar = processCandleOnPaperLedger(state, {
      symbol: 'BTCUSDT',
      candle: makeCandle(0, 101, 102, 99, 101),
    });
    expect(sameBar.openedPositions).toHaveLength(0);
    expect(sameBar.closedPositions).toHaveLength(0);
    state = sameBar.state;

    // Candle 1 live forming tick dipping to 100.00 fills LIMIT order
    const liveFill = processCandleOnPaperLedger(state, {
      symbol: 'BTCUSDT',
      candle: makeCandle(1, 101, 101.2, 99.9, 100.5, false),
    });
    expect(liveFill.openedPositions).toHaveLength(1);
    expect(liveFill.openedPositions[0]?.avgEntryPrice).toBe('100.00');
    state = liveFill.state;

    // Forming candle closing below invalidation (98.40 > SL 98.00) does NOT trigger closed-bar INVALIDATION when isClosed=false
    const liveNoInv = processCandleOnPaperLedger(state, {
      symbol: 'BTCUSDT',
      candle: makeCandle(2, 100.5, 100.6, 98.3, 98.4, false),
    });
    expect(liveNoInv.closedPositions).toHaveLength(0);

    // Closed candle below invalidation (98.40 > SL 98.00) DOES trigger INVALIDATION
    const closedInv = processCandleOnPaperLedger(state, {
      symbol: 'BTCUSDT',
      candle: makeCandle(2, 100.5, 100.6, 98.3, 98.4, true),
    });
    expect(closedInv.closedPositions).toHaveLength(1);
    expect(closedInv.closedPositions[0]?.closeReason).toBe('INVALIDATION');
    expect(closedInv.closedPositions[0]?.exitPrice).toBe('98.40');
    state = closedInv.state;

    // SELL STOP order test + same-bar entry + SL hit (worst-case conservative)
    const stopSell = placePaperOrder(
      state,
      {
        strategyVersionId: STRATEGY_ID,
        symbol: 'BTCUSDT',
        side: 'SELL',
        orderType: 'STOP',
        qty: '5.0000',
        entryPrice: '98.00',
        slPrice: '100.00',
        tpPrice: '92.00',
      },
      T0 + 3 * STEP,
    );
    state = stopSell.state;
    const sameBarSl = processCandleOnPaperLedger(state, {
      symbol: 'BTCUSDT',
      candle: makeCandle(3, 98.2, 100.5, 97.5, 99.5, true),
    });
    expect(sameBarSl.openedPositions).toHaveLength(0);
    expect(sameBarSl.closedPositions).toHaveLength(1);
    expect(sameBarSl.closedPositions[0]?.closeReason).toBe('SL');
  });

  it('simultaneous-sl-tp.json: assumes worst-case SL first unless sub-bars deterministically prove TP first', () => {
    const raw = readFileSync(
      new URL('../../fixtures/simultaneous-sl-tp.json', import.meta.url),
      'utf8',
    );
    const fixture = JSON.parse(raw) as {
      symbol: string;
      entryOrder: {
        side: 'BUY' | 'SELL';
        entryPrice: string;
        slPrice: string;
        tpPrice: string;
        qty: string;
      };
      candles: Candle[];
      subBars15mTpFirst: Candle[];
      expected: {
        defaultWithoutSubBarsCloseReason: string;
        defaultWithoutSubBarsExitPrice: string;
        withTpFirstSubBarsCloseReason: string;
        withTpFirstSubBarsExitPrice: string;
      };
    };

    const baseState = createPaperLedgerState({
      initialBalance: '10000.00',
      createdUtcMs: fixture.candles[0]!.openTimeUtcMs,
      costModel: { spreadBps: 0, commissionBps: 0, slippageBps: 0 },
    });

    const placed = placePaperOrder(
      baseState,
      {
        strategyVersionId: STRATEGY_ID,
        symbol: fixture.symbol,
        side: fixture.entryOrder.side,
        orderType: 'LIMIT',
        qty: fixture.entryOrder.qty,
        entryPrice: fixture.entryOrder.entryPrice,
        slPrice: fixture.entryOrder.slPrice,
        tpPrice: fixture.entryOrder.tpPrice,
      },
      fixture.candles[0]!.openTimeUtcMs,
    );

    const afterEntry = processCandleOnPaperLedger(placed.state, {
      symbol: fixture.symbol,
      candle: fixture.candles[0]!,
    });
    expect(afterEntry.openedPositions).toHaveLength(1);

    // Without subBars: SL wins conservatively
    const conflictDefault = processCandleOnPaperLedger(afterEntry.state, {
      symbol: fixture.symbol,
      candle: fixture.candles[1]!,
    });
    expect(conflictDefault.closedPositions).toHaveLength(1);
    expect(conflictDefault.closedPositions[0]?.closeReason).toBe(
      fixture.expected.defaultWithoutSubBarsCloseReason,
    );
    expect(conflictDefault.closedPositions[0]?.exitPrice).toBe(
      fixture.expected.defaultWithoutSubBarsExitPrice,
    );

    // With 15m subBars proving TP occurred before SL: TP wins deterministically
    const conflictSubBars = processCandleOnPaperLedger(afterEntry.state, {
      symbol: fixture.symbol,
      candle: fixture.candles[1]!,
      subBars: fixture.subBars15mTpFirst,
    });
    expect(conflictSubBars.closedPositions).toHaveLength(1);
    expect(conflictSubBars.closedPositions[0]?.closeReason).toBe(
      fixture.expected.withTpFirstSubBarsCloseReason,
    );
    expect(conflictSubBars.closedPositions[0]?.exitPrice).toBe(
      fixture.expected.withTpFirstSubBarsExitPrice,
    );
  });

  it('triggers Paper Tilt lock after 3 consecutive losses or 3% daily loss, blocks orders, and supports override/rollover/reset', () => {
    let state = createPaperLedgerState({
      initialBalance: '10000.00',
      createdUtcMs: T0,
      maxConcurrentPositions: 2,
      tiltConsecutiveLosses: 3,
      maxDailyLossPct: 3.0,
      costModel: { spreadBps: 0, commissionBps: 0, slippageBps: 0 },
    });

    // Execute 3 losing trades (each losing $50 = 0.5%, total 1.5% < 3%, so 3 consecutive losses trips Tilt)
    for (let i = 0; i < 3; i += 1) {
      const t = T0 + i * 2 * STEP;
      const ord = placePaperOrder(
        state,
        {
          strategyVersionId: STRATEGY_ID,
          symbol: 'BTCUSDT',
          side: 'BUY',
          orderType: 'MARKET',
          qty: '10.0000',
          entryPrice: '100.00',
          slPrice: '95.00',
          tpPrice: '110.00',
        },
        t,
      );
      expect(ord.accepted).toBe(true);
      const slHit = processCandleOnPaperLedger(ord.state, {
        symbol: 'BTCUSDT',
        candle: {
          openTimeUtcMs: t,
          closeTimeUtcMs: t + STEP,
          open: '100.00',
          high: '100.50',
          low: '94.50',
          close: '95.00',
          volume: '100.00',
          isClosed: true,
        },
      });
      state = slHit.state;
    }

    expect(state.consecutiveLosses).toBe(3);
    expect(state.tiltLocked).toBe(true);
    expect(state.tiltLockReason).toBe('3_CONSECUTIVE_LOSSES');

    // New order is rejected while Tilt lock is active
    const blocked = placePaperOrder(
      state,
      {
        strategyVersionId: STRATEGY_ID,
        symbol: 'BTCUSDT',
        side: 'BUY',
        orderType: 'MARKET',
        qty: '1.0000',
        entryPrice: '100.00',
        slPrice: '95.00',
        tpPrice: '110.00',
      },
      T0 + 7 * STEP,
    );
    expect(blocked.accepted).toBe(false);
    expect(blocked.order.status).toBe('REJECTED');
    expect(blocked.order.rejectReason).toContain('Tilt lock');

    expect(() => overridePaperTilt(state, 'short', T0 + 8 * STEP)).toThrow();
    state = overridePaperTilt(
      state,
      'Owner reviewed setup journal and cleared cooldown.',
      T0 + 8 * STEP,
    );
    expect(state.tiltLocked).toBe(false);

    // Order validation rejections & cancel
    const badGeom = placePaperOrder(
      state,
      {
        strategyVersionId: STRATEGY_ID,
        symbol: 'BTCUSDT',
        side: 'BUY',
        orderType: 'LIMIT',
        qty: '1.0000',
        entryPrice: '100.00',
        slPrice: '105.00',
        tpPrice: '110.00',
      },
      T0 + 9 * STEP,
    );
    expect(badGeom.accepted).toBe(false);

    const pending = placePaperOrder(
      badGeom.state,
      {
        strategyVersionId: STRATEGY_ID,
        symbol: 'BTCUSDT',
        side: 'SELL',
        orderType: 'LIMIT',
        riskPct: 1.0,
        entryPrice: '100.00',
        slPrice: '105.00',
        tpPrice: '90.00',
      },
      T0 + 10 * STEP,
    );
    expect(pending.accepted).toBe(true);
    const cancelled = cancelPaperOrder(pending.state, pending.order.id, T0 + 11 * STEP);
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.order?.status).toBe('CANCELLED');

    const reset = resetPaperLedger(cancelled.state, '15000.00', T0 + 12 * STEP);
    const view = serializePaperLedgerView(reset);
    expect(view.account.currentBalance).toBe('15000.00');
    expect(view.orders).toHaveLength(0);
    expect(view.positions).toHaveLength(0);
  });

  it('covers SELL rejections, margin/concurrency limits, pre-entry invalidation, daily loss tilt + UTC rollover, sub-bar SL-first, and liquidation cap', () => {
    const state = createPaperLedgerState({
      initialBalance: '10000.00',
      createdUtcMs: T0,
      leverage: 5,
      maxConcurrentPositions: 1,
      maxDailyLossPct: 3.0,
      tiltConsecutiveLosses: 5,
      costModel: { spreadBps: 0, commissionBps: 0, slippageBps: 0 },
    });

    // Rejections: non-positive price, SELL SL/TP invalid, zero qty, insufficient margin
    expect(
      placePaperOrder(
        state,
        {
          strategyVersionId: STRATEGY_ID,
          symbol: 'BTCUSDT',
          side: 'BUY',
          orderType: 'LIMIT',
          qty: '1.0000',
          entryPrice: '0.00',
          slPrice: '90.00',
          tpPrice: '110.00',
        },
        T0,
      ).accepted,
    ).toBe(false);
    expect(
      placePaperOrder(
        state,
        {
          strategyVersionId: STRATEGY_ID,
          symbol: 'BTCUSDT',
          side: 'BUY',
          orderType: 'LIMIT',
          qty: '1.0000',
          entryPrice: '100.00',
          slPrice: '95.00',
          tpPrice: '99.00',
        },
        T0,
      ).accepted,
    ).toBe(false);
    expect(
      placePaperOrder(
        state,
        {
          strategyVersionId: STRATEGY_ID,
          symbol: 'BTCUSDT',
          side: 'SELL',
          orderType: 'LIMIT',
          qty: '1.0000',
          entryPrice: '100.00',
          slPrice: '99.00',
          tpPrice: '90.00',
        },
        T0,
      ).accepted,
    ).toBe(false);
    expect(
      placePaperOrder(
        state,
        {
          strategyVersionId: STRATEGY_ID,
          symbol: 'BTCUSDT',
          side: 'SELL',
          orderType: 'LIMIT',
          qty: '1.0000',
          entryPrice: '100.00',
          slPrice: '105.00',
          tpPrice: '101.00',
        },
        T0,
      ).accepted,
    ).toBe(false);
    expect(
      placePaperOrder(
        state,
        {
          strategyVersionId: STRATEGY_ID,
          symbol: 'BTCUSDT',
          side: 'BUY',
          orderType: 'LIMIT',
          qty: '0.0000',
          entryPrice: '100.00',
          slPrice: '95.00',
          tpPrice: '110.00',
        },
        T0,
      ).accepted,
    ).toBe(false);
    expect(
      placePaperOrder(
        state,
        {
          strategyVersionId: STRATEGY_ID,
          symbol: 'BTCUSDT',
          side: 'BUY',
          orderType: 'LIMIT',
          qty: '1000.0000',
          entryPrice: '100.00',
          slPrice: '95.00',
          tpPrice: '110.00',
        },
        T0,
      ).accepted,
    ).toBe(false);

    // Pre-entry invalidation cancels pending order on closed candle
    const pend = placePaperOrder(
      state,
      {
        strategyVersionId: STRATEGY_ID,
        symbol: 'BTCUSDT',
        side: 'BUY',
        orderType: 'LIMIT',
        qty: '10.0000',
        entryPrice: '100.00',
        slPrice: '95.00',
        tpPrice: '110.00',
        invalidationPrice: '96.00',
      },
      T0,
    );
    expect(pend.accepted).toBe(true);
    // Max concurrent orders/positions rejection
    expect(
      placePaperOrder(
        pend.state,
        {
          strategyVersionId: STRATEGY_ID,
          symbol: 'BTCUSDT',
          side: 'BUY',
          orderType: 'LIMIT',
          qty: '5.0000',
          entryPrice: '100.00',
          slPrice: '95.00',
          tpPrice: '110.00',
        },
        T0,
      ).accepted,
    ).toBe(false);

    const invCandle = processCandleOnPaperLedger(pend.state, {
      symbol: 'BTCUSDT',
      candle: makeCandle(1, 102, 102.5, 100.5, 95.5, true), // close < invalidation 96.00 without dipping to fill first? wait low is 100.5 so pre-invalidated
    });
    expect(invCandle.state.orders.find((o) => o.id === pend.order.id)?.status).toBe('CANCELLED');
    expect(cancelPaperOrder(invCandle.state, pend.order.id, T0 + STEP).cancelled).toBe(false);
    expect(
      closePaperPosition(invCandle.state, { positionId: 'nonexistent', exitPrice: '100.00' }, T0)
        .closed,
    ).toBe(false);

    // Daily loss >= 3% triggers DAILY_LOSS_LIMIT tilt, and UTC next-day rollover clears it
    const bigLossOrd = placePaperOrder(
      invCandle.state,
      {
        strategyVersionId: STRATEGY_ID,
        symbol: 'BTCUSDT',
        side: 'BUY',
        orderType: 'MARKET',
        qty: '100.0000',
        entryPrice: '100.00',
        slPrice: '96.00',
        tpPrice: '110.00',
      },
      T0 + 2 * STEP,
    );
    expect(bigLossOrd.accepted).toBe(true);
    const bigSl = processCandleOnPaperLedger(bigLossOrd.state, {
      symbol: 'BTCUSDT',
      candle: makeCandle(3, 100, 100.5, 95.5, 96.0, true), // -$400 = -4% >= 3%
    });
    expect(bigSl.triggeredTilt).toBe(true);
    expect(bigSl.state.tiltLocked).toBe(true);
    expect(bigSl.state.tiltLockReason).toBe('DAILY_LOSS_LIMIT');

    // Pending order placed before tilt does not fill while tiltLocked=true
    const nextDayUtc = T0 + 86_400_000;
    const rolloverOrd = placePaperOrder(
      bigSl.state,
      {
        strategyVersionId: STRATEGY_ID,
        symbol: 'BTCUSDT',
        side: 'SELL',
        orderType: 'MARKET',
        qty: '200.0000',
        entryPrice: '100.00',
        slPrice: '160.00',
        tpPrice: '90.00',
      },
      nextDayUtc,
    );
    expect(rolloverOrd.accepted).toBe(true); // daily rollover cleared DAILY_LOSS_LIMIT
    expect(rolloverOrd.state.tiltLocked).toBe(false);

    // Sub-bars where SL hits before TP, plus catastrophic spike triggering LIQUIDATION cap (>=0 balance)
    const subBarSlFirst = processCandleOnPaperLedger(rolloverOrd.state, {
      symbol: 'BTCUSDT',
      candle: {
        openTimeUtcMs: nextDayUtc + STEP,
        closeTimeUtcMs: nextDayUtc + 2 * STEP,
        open: '100.00',
        high: '170.00',
        low: '88.00',
        close: '165.00',
        volume: '500.00',
        isClosed: true,
      },
      subBars: [
        {
          openTimeUtcMs: nextDayUtc + STEP,
          closeTimeUtcMs: nextDayUtc + STEP + 300_000,
          open: '100.00',
          high: '170.00',
          low: '99.00',
          close: '168.00',
          volume: '300.00',
          isClosed: true,
        },
        {
          openTimeUtcMs: nextDayUtc + STEP + 300_000,
          closeTimeUtcMs: nextDayUtc + STEP + 600_000,
          open: '168.00',
          high: '169.00',
          low: '88.00',
          close: '90.00',
          volume: '200.00',
          isClosed: true,
        },
      ],
    });
    expect(subBarSlFirst.closedPositions).toHaveLength(1);
    expect(subBarSlFirst.closedPositions[0]?.closeReason).toBe('LIQUIDATION');
    expect(subBarSlFirst.state.currentBalanceScaled).toBe(0n);
    expect(subBarSlFirst.state.equityScaled).toBe(0n);
  });

  it('covers SHORT invalidation, SELL pre-entry invalidation, MARKET referencePrice, same-subBar conflict, LONG liquidation, and concurrent pending fills', () => {
    let state = createPaperLedgerState({
      initialBalance: '1000.00',
      createdUtcMs: T0,
      leverage: 5,
      maxConcurrentPositions: 1,
      maxDailyLossPct: 10.0,
      respectTiltLock: true,
      costModel: { spreadBps: 0, commissionBps: 0, slippageBps: 0 },
    });

    // Edge check: zero price cost returns 0n
    expect(
      applyExecutionCostToPrice({
        rawPriceScaled: 0n,
        side: 'BUY',
        costModel: state.costModel,
        priceScale: 2,
      }),
    ).toBe(0n);

    // MARKET SELL with explicit referencePrice + SHORT closed-bar invalidation
    const mktSell = placePaperOrder(
      state,
      {
        clientOrderId: 'lq-01J00000000000000000000099' as ClientOrderId,
        strategyVersionId: STRATEGY_ID,
        symbol: 'BTCUSDT',
        side: 'SELL',
        orderType: 'MARKET',
        qty: '10.0000',
        entryPrice: '100.00',
        referencePrice: '99.50',
        slPrice: '105.00',
        tpPrice: '90.00',
        invalidationPrice: '103.00',
      },
      T0,
    );
    expect(mktSell.accepted).toBe(true);
    expect(mktSell.position?.avgEntryPrice).toBe('99.50');

    const shortInv = processCandleOnPaperLedger(mktSell.state, {
      symbol: 'BTCUSDT',
      candle: makeCandle(1, 99.5, 104.0, 99.0, 103.5, true), // close > 103 invalidation, high < 105 SL
    });
    expect(shortInv.closedPositions[0]?.closeReason).toBe('INVALIDATION');
    state = shortInv.state;

    // SELL LIMIT pre-entry invalidation
    const sellLim = placePaperOrder(
      state,
      {
        strategyVersionId: STRATEGY_ID,
        symbol: 'BTCUSDT',
        side: 'SELL',
        orderType: 'LIMIT',
        qty: '5.0000',
        entryPrice: '100.00',
        slPrice: '105.00',
        tpPrice: '90.00',
        invalidationPrice: '102.00',
      },
      T0 + STEP,
    );
    const sellPreInv = processCandleOnPaperLedger(sellLim.state, {
      symbol: 'BTCUSDT',
      candle: makeCandle(2, 98.0, 99.0, 97.5, 102.5, true), // never touched 100 entry (Wait: high 99 < 100, close 102.5 invalidates!)
    });
    expect(sellPreInv.state.orders.find((o) => o.id === sellLim.order.id)?.status).toBe(
      'CANCELLED',
    );

    // Rejected order idempotent replay
    const rej = placePaperOrder(
      sellPreInv.state,
      {
        clientOrderId: 'lq-01J00000000000000000000088' as ClientOrderId,
        strategyVersionId: STRATEGY_ID,
        symbol: 'BTCUSDT',
        side: 'BUY',
        orderType: 'LIMIT',
        qty: '1.0000',
        entryPrice: '100.00',
        slPrice: '105.00',
        tpPrice: '110.00',
      },
      T0 + 2 * STEP,
    );
    expect(rej.accepted).toBe(false);
    const rejReplay = placePaperOrder(
      rej.state,
      {
        clientOrderId: 'lq-01J00000000000000000000088' as ClientOrderId,
        strategyVersionId: STRATEGY_ID,
        symbol: 'BTCUSDT',
        side: 'BUY',
        orderType: 'LIMIT',
        qty: '1.0000',
        entryPrice: '100.00',
        slPrice: '105.00',
        tpPrice: '110.00',
      },
      T0 + 2 * STEP,
    );
    expect(rejReplay.idempotentReplay).toBe(true);
    expect(rejReplay.accepted).toBe(false);

    // Same-subBar SL+TP conflict and LONG liquidation on leveraged gap-down
    const levLong = placePaperOrder(
      rejReplay.state,
      {
        strategyVersionId: STRATEGY_ID,
        symbol: 'BTCUSDT',
        side: 'BUY',
        orderType: 'MARKET',
        qty: '40.0000',
        entryPrice: '100.00',
        slPrice: '50.00',
        tpPrice: '120.00',
      },
      T0 + 3 * STEP,
    );
    expect(levLong.accepted).toBe(true);
    const liqRes = processCandleOnPaperLedger(levLong.state, {
      symbol: 'BTCUSDT',
      candle: makeCandle(4, 100.0, 125.0, 40.0, 45.0, true),
      subBars: [makeCandle(4, 100.0, 125.0, 40.0, 45.0, true)],
    });
    expect(liqRes.closedPositions[0]?.closeReason).toBe('LIQUIDATION');
    expect(liqRes.state.currentBalanceScaled).toBe(0n);
  });

  it('fast-check property fuzzing: preserves crash-freedom, non-negative balance/equity, and exact PnL conservation', () => {
    const actionArb = fc.record({
      placeOrder: fc.boolean(),
      side: fc.constantFrom<'BUY' | 'SELL'>('BUY', 'SELL'),
      orderType: fc.constantFrom<'MARKET' | 'LIMIT' | 'STOP'>('MARKET', 'LIMIT', 'STOP'),
      deltaTicks: fc.integer({ min: -1200, max: 1200 }),
      upperWickTicks: fc.integer({ min: 0, max: 800 }),
      lowerWickTicks: fc.integer({ min: 0, max: 800 }),
      isClosed: fc.boolean(),
    });

    fc.assert(
      fc.property(
        fc.array(actionArb, { minLength: 2, maxLength: 35 }),
        fc.integer({ min: 0, max: 10 }),
        fc.integer({ min: 0, max: 10 }),
        (steps, spreadBps, commissionBps) => {
          let state = createPaperLedgerState({
            initialBalance: '10000.00',
            createdUtcMs: T0,
            maxConcurrentPositions: 3,
            respectTiltLock: false,
            costModel: { spreadBps, commissionBps, slippageBps: 1 },
          });

          let priceTicks = 100_00; // 100.00
          for (let i = 0; i < steps.length; i += 1) {
            const s = steps[i]!;
            const tOpen = T0 + i * STEP;
            const tClose = tOpen + STEP;

            if (s.placeOrder) {
              const entry = priceTicks / 100;
              const sl = s.side === 'BUY' ? Math.max(1, entry * 0.96) : entry * 1.04;
              const tp = s.side === 'BUY' ? entry * 1.08 : Math.max(0.5, entry * 0.92);
              const res = placePaperOrder(
                state,
                {
                  strategyVersionId: STRATEGY_ID,
                  symbol: 'FUZZUSD',
                  side: s.side,
                  orderType: s.orderType,
                  riskPct: 1.0,
                  entryPrice: entry.toFixed(2),
                  slPrice: sl.toFixed(2),
                  tpPrice: tp.toFixed(2),
                },
                tOpen,
              );
              state = res.state;
            }

            const openTicks = priceTicks;
            const closeTicks = Math.max(50, openTicks + s.deltaTicks);
            const highTicks = Math.max(openTicks, closeTicks) + s.upperWickTicks;
            const lowTicks = Math.max(10, Math.min(openTicks, closeTicks) - s.lowerWickTicks);

            const candle: Candle = {
              openTimeUtcMs: tOpen,
              closeTimeUtcMs: tClose,
              open: (openTicks / 100).toFixed(2),
              high: (highTicks / 100).toFixed(2),
              low: (lowTicks / 100).toFixed(2),
              close: (closeTicks / 100).toFixed(2),
              volume: '100.00',
              isClosed: s.isClosed,
            };

            const processed = processCandleOnPaperLedger(state, {
              symbol: 'FUZZUSD',
              candle,
            });
            state = processed.state;
            priceTicks = closeTicks;

            // Non-negative balance, equity, usedMargin, freeMargin invariants
            expect(state.currentBalanceScaled >= 0n).toBe(true);
            expect(state.equityScaled >= 0n).toBe(true);
            expect(state.usedMarginScaled >= 0n).toBe(true);
            expect(state.freeMarginScaled >= 0n).toBe(true);
          }

          // Close any remaining open positions at final price to verify exact PnL conservation
          const finalClose = (priceTicks / 100).toFixed(2);
          const finalTime = T0 + steps.length * STEP;
          for (const openPos of state.positions.filter((p) => p.status === 'OPEN')) {
            state = closePaperPosition(
              state,
              { positionId: openPos.id, exitPrice: finalClose, reason: 'END_OF_DATA' },
              finalTime,
            ).state;
          }

          const totalRealized = state.positions.reduce((acc, p) => acc + p.realizedPnlScaled, 0n);
          expect(state.currentBalanceScaled).toBe(state.initialBalanceScaled + totalRealized);
          expect(state.currentBalanceScaled >= 0n).toBe(true);
          expect(state.equityScaled).toBe(state.currentBalanceScaled);
        },
      ),
      { numRuns: 60 },
    );
  });
});
