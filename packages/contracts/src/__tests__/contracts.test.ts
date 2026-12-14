import { describe, expect, it } from 'vitest';
import {
  AI_EXPLAIN_PROMPT_VERSION,
  AiExplanationResultSchema,
  AiServiceStatusSchema,
  AiStructuredExplanationSchema,
  AnalysisSnapshotPayloadSchema,
  DEFAULT_SETTINGS,
  DisarmEmergencyStopRequestSchema,
  ERROR_HTTP_STATUS,
  ErrorCodeSchema,
  ExplainSignalInputSchema,
  ExplainSignalRequestSchema,
  FEATURE_FLAGS,
  InstrumentSchema,
  MANDATORY_AI_CAVEAT,
  MarketCandlesResponseSchema,
  RiskStateSchema,
  SignalRecordSchema,
  StrategySummarySchema,
  SystemStatusSchema,
  WsClientFrameSchema,
  WsOverlaysDeltaSchema,
  WsServerFrameSchema,
  WsSignalsDeltaSchema,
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
    expect(FEATURE_FLAGS.DETERMINISTIC_SMC_ENGINE.enabled).toBe(true);
    expect(FEATURE_FLAGS.DETERMINISTIC_SMC_ENGINE.plannedLabel).toBe('Phase 3');
    expect(FEATURE_FLAGS.AI_EXPLANATIONS.enabled).toBe(true);
    expect(FEATURE_FLAGS.AI_EXPLANATIONS.plannedLabel).toBe('Phase 4');
    expect(FEATURE_FLAGS.CUSTOM_STRATEGY_BUILDER.enabled).toBe(true);
    expect(FEATURE_FLAGS.CUSTOM_STRATEGY_BUILDER.plannedLabel).toBe('Phase 5');
    expect(FEATURE_FLAGS.APPROVAL_EXECUTION.enabled).toBe(true);
    expect(FEATURE_FLAGS.APPROVAL_EXECUTION.plannedLabel).toBe('Phase 8');
    expect(FEATURE_FLAGS.TURBO_EXECUTION.enabled).toBe(false);
    expect(FEATURE_FLAGS.TURBO_EXECUTION.plannedLabel).toBe('Planned — Phase 9');
    expect(DEFAULT_SETTINGS.risk_limits.minRiskRewardRatio).toBe(2.0);
  });

  it('validates Phase 3 signal, strategy, snapshot, and /ws analysis schemas', () => {
    const hash64 = 'a'.repeat(64);
    const provenance = {
      source: 'mock-seeded',
      isMock: true,
      feedState: 'HEALTHY' as const,
      asOfUtcMs: 1765480000000,
    };
    const mtfConfluence = {
      htfBias: {
        overallBias: 'BULLISH' as const,
        byTimeframe: {
          '1D': 'BULLISH' as const,
          '4h': 'BULLISH' as const,
          '1h': 'BULLISH' as const,
        },
        confirmedCount: 3,
      },
      ltfBias: 'BULLISH' as const,
      alignment: 'ALIGNED_BULLISH' as const,
      alignedTimeframes: ['1D' as const, '4h' as const, '1h' as const],
      conflictingTimeframes: [],
      htfStructureCount: 2,
      htfPoiCount: 1,
      confluenceScore: 100,
    };

    const signal = SignalRecordSchema.parse({
      id: '01J00000000000000000000010',
      provider: 'mock-seeded',
      provenance,
      symbol: 'BTCUSDT',
      tf: '15m',
      candleOpenUtcMs: 1765479000000,
      strategyVersionId: '01J00000000000000000000001',
      direction: 'LONG',
      grade: 'A+',
      evidence: {
        poiId: 'ob_bull_1765478100000',
        poiKind: 'OB',
        poiHighPrice: '94200.00',
        poiLowPrice: '94000.00',
        checklist: [
          {
            ruleKey: 'HTF_BIAS_ALIGNED',
            gateType: 'MANDATORY',
            passed: true,
            reason: 'Aligned with 1D/4h BULLISH bias',
            evidenceRefIds: ['bos_4h_1'],
          },
          {
            ruleKey: 'LIQUIDITY_SWEEP',
            gateType: 'CONFLUENCE',
            passed: true,
            reason: 'Swept SSL',
            evidenceRefIds: ['sweep_1'],
          },
          {
            ruleKey: 'DISPLACEMENT_STRUCTURE',
            gateType: 'CONFLUENCE',
            passed: true,
            reason: 'Confirmed BOS + displacement',
            evidenceRefIds: ['bos_1'],
          },
          {
            ruleKey: 'UNMITIGATED_POI',
            gateType: 'MANDATORY',
            passed: true,
            reason: 'Active OB',
            evidenceRefIds: ['ob_bull_1765478100000'],
          },
          {
            ruleKey: 'ACTIVE_KILLZONE',
            gateType: 'CONFLUENCE',
            passed: true,
            reason: 'NY AM Killzone',
            evidenceRefIds: ['kz_ny_am'],
          },
          {
            ruleKey: 'MIN_RR_SATISFIED',
            gateType: 'MANDATORY',
            passed: true,
            reason: 'RR 2.50 >= 2.00',
            evidenceRefIds: ['ob_bull_1765478100000'],
          },
        ],
        passedRulesCount: 6,
        mandatoryPassed: true,
        mtfConfluence,
        invalidationRule: 'Closed candle below 94000.00',
        explanationMode: 'DETERMINISTIC_ONLY',
        status: 'PENDING_ENTRY',
        outcome: null,
        anchorTimeUtc: 1765478100000,
        confirmedAtUtc: 1765479900000,
        activatedAtUtc: null,
        completedAtUtc: null,
        invalidatedAtUtc: null,
        expiredAtUtc: null,
        activeKillzones: ['NY_AM'],
      },
      invalidationPrice: '94000.00',
      entryPrice: '94200.00',
      slPrice: '93950.00',
      tp1Price: '94825.00',
      tp2Price: '95075.00',
      rrRatio: 2.5,
      inputHash: hash64,
      explanationMode: 'DETERMINISTIC_ONLY',
      aiRationale: null,
      aiProvider: null,
      aiGeneratedUtcMs: null,
      createdUtcMs: 1765479900000,
    });

    expect(signal.grade).toBe('A+');
    expect(
      AnalysisSnapshotPayloadSchema.safeParse({
        symbol: 'BTCUSDT',
        tf: '15m',
        provenance,
        strategyVersionId: '01J00000000000000000000001',
        evaluationNowUtc: 1765479900000,
        inputHash: hash64,
        explanationMode: 'DETERMINISTIC_ONLY',
        atrLatest: '150.00',
        ltfBias: 'BULLISH',
        mtfConfluence,
        overlays: [],
        activeSignal: signal,
        grades: ['A+'],
        referenceLevels: [],
      }).success,
    ).toBe(true);

    expect(
      WsOverlaysDeltaSchema.safeParse({
        symbol: 'BTCUSDT',
        tf: '15m',
        provenance,
        evaluationNowUtc: 1765479900000,
        inputHash: hash64,
        explanationMode: 'DETERMINISTIC_ONLY',
        ltfBias: 'BULLISH',
        mtfConfluence,
        overlays: [],
        activeSignal: signal,
      }).success,
    ).toBe(true);

    expect(
      WsSignalsDeltaSchema.safeParse({
        eventType: 'SetupGraded',
        provenance,
        signal,
      }).success,
    ).toBe(true);

    expect(
      StrategySummarySchema.safeParse({
        id: '01J00000000000000000000000',
        slug: 'smc-ict-baseline',
        name: 'SMC/ICT Baseline v1',
        description: 'Deterministic baseline',
        isDefault: true,
        isEnabled: true,
        activeVersionId: '01J00000000000000000000001',
        activeVersion: {
          id: '01J00000000000000000000001',
          strategyId: '01J00000000000000000000000',
          versionNumber: 1,
          params: { swingLookback: 5 },
          ruleAst: { kind: 'baseline' },
          paramsHash: hash64,
          engineSchemaVersion: 1,
          createdUtcMs: 1765480000000,
        },
        createdUtcMs: 1765480000000,
        updatedUtcMs: 1765480000000,
      }).success,
    ).toBe(true);
  });

  it('validates Phase 4 AI explanation request, structured output, and status schemas', () => {
    const hash64 = 'b'.repeat(64);
    const provenance = {
      source: 'mock-seeded',
      isMock: true,
      feedState: 'HEALTHY' as const,
      asOfUtcMs: 1765480000000,
    };

    const explainInput = ExplainSignalInputSchema.parse({
      signalId: '01J00000000000000000000010',
      symbol: 'BTCUSDT',
      tf: '15m',
      provenance,
      strategyName: 'SMC/ICT Baseline v1',
      strategyVersionId: '01J00000000000000000000001',
      direction: 'LONG',
      grade: 'A+',
      entryPrice: '94200.00',
      slPrice: '93950.00',
      tp1Price: '94825.00',
      tp2Price: '95075.00',
      invalidationPrice: '94000.00',
      rrRatio: 2.5,
      inputHash: hash64,
      candleOpenUtcMs: 1765479000000,
      evidence: {
        poiId: 'ob_bull_1765478100000',
        poiKind: 'OB',
        poiHighPrice: '94200.00',
        poiLowPrice: '94000.00',
        checklist: [
          {
            ruleKey: 'HTF_BIAS_ALIGNED',
            gateType: 'MANDATORY',
            passed: true,
            reason: 'Aligned with 1D/4h BULLISH bias',
            evidenceRefIds: ['bos_4h_1'],
          },
          {
            ruleKey: 'LIQUIDITY_SWEEP',
            gateType: 'CONFLUENCE',
            passed: true,
            reason: 'Swept SSL',
            evidenceRefIds: ['sweep_1'],
          },
          {
            ruleKey: 'DISPLACEMENT_STRUCTURE',
            gateType: 'CONFLUENCE',
            passed: true,
            reason: 'Confirmed BOS + displacement',
            evidenceRefIds: ['bos_1'],
          },
          {
            ruleKey: 'UNMITIGATED_POI',
            gateType: 'MANDATORY',
            passed: true,
            reason: 'Active OB',
            evidenceRefIds: ['ob_bull_1765478100000'],
          },
          {
            ruleKey: 'ACTIVE_KILLZONE',
            gateType: 'CONFLUENCE',
            passed: true,
            reason: 'NY AM Killzone',
            evidenceRefIds: ['kz_ny_am'],
          },
          {
            ruleKey: 'MIN_RR_SATISFIED',
            gateType: 'MANDATORY',
            passed: true,
            reason: 'RR 2.50 >= 2.00',
            evidenceRefIds: ['ob_bull_1765478100000'],
          },
        ],
        passedRulesCount: 6,
        mandatoryPassed: true,
        mtfConfluence: {
          htfBias: {
            overallBias: 'BULLISH',
            byTimeframe: { '1D': 'BULLISH', '4h': 'BULLISH', '1h': 'BULLISH' },
            confirmedCount: 3,
          },
          ltfBias: 'BULLISH',
          alignment: 'ALIGNED_BULLISH',
          alignedTimeframes: ['1D', '4h', '1h'],
          conflictingTimeframes: [],
          htfStructureCount: 2,
          htfPoiCount: 1,
          confluenceScore: 100,
        },
        invalidationRule: 'Closed candle below 94000.00',
        explanationMode: 'DETERMINISTIC_ONLY',
        status: 'PENDING_ENTRY',
        outcome: null,
        anchorTimeUtc: 1765478100000,
        confirmedAtUtc: 1765479900000,
        activatedAtUtc: null,
        completedAtUtc: null,
        invalidatedAtUtc: null,
        expiredAtUtc: null,
        activeKillzones: ['NY_AM'],
      },
    });
    expect(explainInput.grade).toBe('A+');

    const reqParsed = ExplainSignalRequestSchema.parse({});
    expect(reqParsed.promptVersion).toBe(AI_EXPLAIN_PROMPT_VERSION);
    expect(reqParsed.forceRefresh).toBe(false);

    const validExplanation = {
      rationale:
        'Bullish 1D/4h alignment with a confirmed sell-side sweep and active 15m order block inside NY AM.',
      invalidationSummary: 'Setup invalidates on a 15m candle close below 94000.00.',
      riskRewardSummary: 'Entry 94200.00, SL 93950.00, TP1 94825.00, TP2 95075.00 (R:R 2.5).',
      qualifiedConfidence: {
        level: 'HIGH' as const,
        evidenceBasis: '6/6 deterministic rules confirmed with ALIGNED_BULLISH MTF confluence.',
      },
      evidenceChecklist: ['HTF_BIAS_ALIGNED: 1D/4h bullish', 'LIQUIDITY_SWEEP: SSL swept'],
      caveat: MANDATORY_AI_CAVEAT,
      groundedLevels: {
        direction: 'LONG' as const,
        grade: 'A+' as const,
        entryPrice: '94200.00',
        slPrice: '93950.00',
        tp1Price: '94825.00',
        tp2Price: '95075.00',
        invalidationPrice: '94000.00',
        rrRatio: 2.5,
      },
    };

    expect(AiStructuredExplanationSchema.safeParse(validExplanation).success).toBe(true);
    expect(
      AiStructuredExplanationSchema.safeParse({ ...validExplanation, caveat: '' }).success,
    ).toBe(false);

    expect(
      AiExplanationResultSchema.safeParse({
        signalId: explainInput.signalId,
        promptVersion: AI_EXPLAIN_PROMPT_VERSION,
        inputHash: hash64,
        explanationMode: 'AI_ENRICHED',
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        cached: false,
        generatedUtcMs: 1765480005000,
        latencyMs: 120,
        degradedReason: null,
        explanation: validExplanation,
        tokenUsage: { inputTokens: 320, outputTokens: 180 },
      }).success,
    ).toBe(true);

    expect(
      AiServiceStatusSchema.safeParse({
        status: 'GEMINI_READY',
        dailyCallsUsed: 1,
        dailyCallCap: 200,
        gemini: {
          provider: 'gemini',
          configured: true,
          circuitState: 'CLOSED',
          recentFailureCount: 0,
          openedAtUtcMs: null,
          cooldownUntilUtcMs: null,
        },
        ollama: {
          provider: 'ollama',
          configured: true,
          circuitState: 'CLOSED',
          recentFailureCount: 0,
          openedAtUtcMs: null,
          cooldownUntilUtcMs: null,
        },
      }).success,
    ).toBe(true);
  });
});
