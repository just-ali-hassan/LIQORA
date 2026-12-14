import { describe, expect, it } from 'vitest';
import {
  ApprovalTicketSchema,
  DEFAULT_RISK_ENGINE_CONFIG,
  DisarmEmergencyStopCommandSchema,
  EmergencyStopStateSchema,
  EngageEmergencyStopCommandSchema,
  RiskEngineConfigSchema,
  RiskEvaluationVerdictSchema,
  RiskVetoCodeSchema,
} from '../index.js';

describe('@liqora/contracts risk-execution schemas', () => {
  it('validates all 12 RiskVetoCode enum values', () => {
    const codes = [
      'E_STOP_ACTIVE',
      'LIVE_LOCKED',
      'DAILY_LOSS_CAP',
      'MAX_DRAWDOWN',
      'MAX_OPEN_POSITIONS',
      'MAX_SYMBOL_EXPOSURE',
      'MAX_RISK_PER_TRADE',
      'MIN_RR_VIOLATION',
      'TILT_LOCKOUT',
      'STALE_MARKET_DATA',
      'INVALID_SL_TP',
      'DUPLICATE_IDEMPOTENCY_KEY',
    ] as const;

    for (const code of codes) {
      expect(RiskVetoCodeSchema.parse(code)).toBe(code);
    }
    expect(RiskVetoCodeSchema.safeParse('UNKNOWN_CODE').success).toBe(false);
  });

  it('defaults RiskEngineConfigSchema with LIVE_TRADING_ENABLED=false', () => {
    expect(DEFAULT_RISK_ENGINE_CONFIG.liveTradingEnabled).toBe(false);
    expect(DEFAULT_RISK_ENGINE_CONFIG.autoTradingGate).toBe(false);
    expect(DEFAULT_RISK_ENGINE_CONFIG.maxRiskPerTradePct).toBe(1.0);
    expect(DEFAULT_RISK_ENGINE_CONFIG.minRiskRewardRatio).toBe(2.0);
    expect(RiskEngineConfigSchema.safeParse({ unknownField: 1 }).success).toBe(false);
  });

  it('validates ApprovalTicketSchema with lq-<ULID> idempotencyKey and 64-hex approvalHash', () => {
    const ticket = ApprovalTicketSchema.parse({
      id: '01JEZ9W8R0A7V5T4Q3N2M1K0J9',
      idempotencyKey: 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0JA',
      signalId: '01JEZ9W8R0A7V5T4Q3N2M1K0JB',
      strategyId: 'smc-ict-baseline',
      symbol: 'BTCUSDT',
      side: 'BUY',
      orderType: 'LIMIT',
      entryPrice: '94000.00',
      stopLoss: '93500.00',
      takeProfit: '95250.00',
      quantity: '0.1800',
      riskAmount: '95.42',
      riskPercent: 0.95,
      executionTarget: 'testnet',
      status: 'PENDING',
      createdAtUtc: 1765480000000,
      expiresAtUtc: 1765480030000,
      approvedAtUtc: null,
      riskSnapshot: {
        equity: '10000.00',
        openRiskPercent: 0.5,
        dailyLossPercent: 0,
        drawdownPercent: 0,
        openPositionsCount: 1,
        symbolExposurePercent: 16.92,
        worstCaseLossAmount: '95.42',
        notionalExposure: '16920.00',
        rrRatio: 2.5,
        feedState: 'HEALTHY',
        evaluatedAtUtc: 1765480000000,
      },
      approvalHash: 'a'.repeat(64),
    });

    expect(ticket.status).toBe('PENDING');
    expect(ticket.executionTarget).toBe('testnet');
    expect(
      ApprovalTicketSchema.safeParse({
        ...ticket,
        idempotencyKey: 'bad-key',
      }).success,
    ).toBe(false);
  });

  it('validates EmergencyStopStateSchema and E-Stop commands', () => {
    expect(
      EmergencyStopStateSchema.safeParse({
        status: 'ENGAGED',
        engaged: true,
        reason: 'Owner 1-tap kill switch',
        source: 'OWNER_UI',
        engagedAtUtc: 1765480000000,
        disarmedAtUtc: null,
        closeOpenPositionsOnStop: false,
        sequence: 1,
      }).success,
    ).toBe(true);

    expect(
      EngageEmergencyStopCommandSchema.safeParse({
        action: 'ENGAGE',
        reason: 'Manual stop',
        source: 'API_KILL_SWITCH',
        occurredAtUtc: 1765480000000,
      }).success,
    ).toBe(true);

    expect(
      DisarmEmergencyStopCommandSchema.safeParse({
        action: 'DISARM',
        confirmationPhrase: 'disarm',
        reason: 'Feed restored',
        source: 'OWNER_UI',
        occurredAtUtc: 1765480005000,
      }).success,
    ).toBe(false);
  });

  it('validates RiskEvaluationVerdictSchema', () => {
    const parsed = RiskEvaluationVerdictSchema.safeParse({
      verdict: 'VETOED',
      vetoReasons: ['E_STOP_ACTIVE', 'LIVE_LOCKED'],
      recommendedQty: '0.0000',
      notionalExposure: '0.00',
      worstCaseLossAmount: '0.00',
      riskAmount: '0.00',
      riskPercent: 0,
      projectedOpenRiskPercent: 0,
      projectedSymbolExposurePercent: 0,
      rrRatio: 2.5,
      checks: [
        {
          rule: 'E_STOP',
          passed: false,
          vetoCode: 'E_STOP_ACTIVE',
          actual: 'ENGAGED',
          limit: 'DISARMED',
        },
      ],
      evaluatedAtUtc: 1765480000000,
      riskSnapshot: {
        equity: '10000.00',
        openRiskPercent: 0,
        dailyLossPercent: 0,
        drawdownPercent: 0,
        openPositionsCount: 0,
        symbolExposurePercent: 0,
        worstCaseLossAmount: '0.00',
        notionalExposure: '0.00',
        rrRatio: 2.5,
        feedState: 'HEALTHY',
        evaluatedAtUtc: 1765480000000,
      },
    });
    expect(parsed.success).toBe(true);
  });
});
