import type { Clock, ExplainSignalInput } from '@liqora/contracts';

export class VirtualClock implements Clock {
  #nowUtcMs: number;

  constructor(initialUtcMs = 1_765_480_000_000) {
    this.#nowUtcMs = initialUtcMs;
  }

  nowUtcMs(): number {
    return this.#nowUtcMs;
  }

  advanceBy(ms: number): number {
    this.#nowUtcMs += ms;
    return this.#nowUtcMs;
  }

  setNow(utcMs: number): void {
    this.#nowUtcMs = utcMs;
  }
}

export function createSampleSignalInput(
  overrides: Partial<ExplainSignalInput> = {},
): ExplainSignalInput {
  return {
    signalId: '01J00000000000000000000010',
    symbol: 'BTCUSDT',
    tf: '15m',
    provenance: {
      source: 'mock-seeded',
      isMock: true,
      feedState: 'HEALTHY',
      asOfUtcMs: 1_765_480_000_000,
    },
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
    inputHash: 'c'.repeat(64),
    candleOpenUtcMs: 1_765_479_000_000,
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
          reason: 'Aligned with 1D and 4h BULLISH bias',
          evidenceRefIds: ['bos_4h_1'],
        },
        {
          ruleKey: 'LIQUIDITY_SWEEP',
          gateType: 'CONFLUENCE',
          passed: true,
          reason: 'Swept sell-side liquidity below 94000.00',
          evidenceRefIds: ['sweep_1'],
        },
        {
          ruleKey: 'DISPLACEMENT_STRUCTURE',
          gateType: 'CONFLUENCE',
          passed: true,
          reason: 'Confirmed bullish BOS with displacement candle',
          evidenceRefIds: ['bos_1'],
        },
        {
          ruleKey: 'UNMITIGATED_POI',
          gateType: 'MANDATORY',
          passed: true,
          reason: 'Unmitigated 15m bullish order block 94000.00-94200.00',
          evidenceRefIds: ['ob_bull_1765478100000'],
        },
        {
          ruleKey: 'ACTIVE_KILLZONE',
          gateType: 'CONFLUENCE',
          passed: true,
          reason: 'Formed inside NY AM Killzone',
          evidenceRefIds: ['kz_ny_am'],
        },
        {
          ruleKey: 'MIN_RR_SATISFIED',
          gateType: 'MANDATORY',
          passed: true,
          reason: 'Reward-to-risk 2.50 meets minimum 2.00',
          evidenceRefIds: ['ob_bull_1765478100000'],
        },
      ],
      passedRulesCount: 6,
      mandatoryPassed: true,
      mtfConfluence: {
        htfBias: {
          overallBias: 'BULLISH',
          byTimeframe: {
            '1D': 'BULLISH',
            '4h': 'BULLISH',
            '1h': 'BULLISH',
          },
          confirmedCount: 3,
        },
        ltfBias: 'BULLISH',
        alignment: 'ALIGNED_BULLISH',
        alignedTimeframes: ['1D', '4h', '1h'],
        conflictingTimeframes: [],
        htfStructureCount: 3,
        htfPoiCount: 2,
        confluenceScore: 100,
      },
      invalidationRule: '15m candle body close below 94000.00 invalidates POI.',
      explanationMode: 'DETERMINISTIC_ONLY',
      status: 'PENDING_ENTRY',
      outcome: null,
      anchorTimeUtc: 1_765_478_100_000,
      confirmedAtUtc: 1_765_479_900_000,
      activatedAtUtc: null,
      completedAtUtc: null,
      invalidatedAtUtc: null,
      expiredAtUtc: null,
      activeKillzones: ['NY_AM'],
    },
    ...overrides,
  };
}

export function createValidLlmPayloadJson(input: ExplainSignalInput): string {
  return JSON.stringify({
    rationale:
      'Higher timeframes (1D/4h/1h) align bullishly after a sell-side liquidity sweep and displacement BOS into an unmitigated 15m order block during NY AM.',
    invalidationSummary:
      'Setup invalidates if a 15m candle body closes below invalidation at 94000.00.',
    riskRewardSummary:
      'Entry at 94200.00 with SL at 93950.00, TP1 at 94825.00, and TP2 at 95075.00 yields a 2.5 R:R ratio.',
    qualifiedConfidence: {
      level: 'HIGH',
      evidenceBasis: '6/6 deterministic rules passed with 100/100 MTF alignment score.',
    },
    evidenceChecklist: [
      'HTF bias aligned (1D/4h/1h BULLISH)',
      'Liquidity sweep confirmed below 94000.00',
      'BOS displacement + active 15m OB POI',
      'NY AM Killzone + R:R 2.5 satisfies >= 2.0',
    ],
    caveat:
      'Analysis only — not financial advice. No outcome is guaranteed. Verify independently before acting.',
    groundedLevels: {
      direction: input.direction,
      grade: input.grade,
      entryPrice: input.entryPrice,
      slPrice: input.slPrice,
      tp1Price: input.tp1Price,
      tp2Price: input.tp2Price,
      invalidationPrice: input.invalidationPrice,
      rrRatio: input.rrRatio,
    },
  });
}
