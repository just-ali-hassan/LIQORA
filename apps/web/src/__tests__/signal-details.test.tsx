// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  type DataProvenance,
  type SafetyStateResponse,
  type SetupGrade,
  type SignalRecord,
  type SystemStatus,
  type Timeframe,
} from '@liqora/contracts';
import { App } from '../App.js';

function makeSignal(opts: {
  readonly id: string;
  readonly symbol: string;
  readonly tf: Timeframe;
  readonly direction: 'LONG' | 'SHORT';
  readonly grade: SetupGrade;
  readonly rrRatio: number;
  readonly passedRulesCount: number;
  readonly provenance: DataProvenance;
}): SignalRecord {
  const confirmedAt = Date.UTC(2026, 2, 9, 14, 0, 0);
  const hash64 = 'c'.repeat(64);
  return {
    id: opts.id,
    provider: opts.provenance.source,
    provenance: opts.provenance,
    symbol: opts.symbol,
    tf: opts.tf,
    candleOpenUtcMs: confirmedAt - 900_000,
    strategyVersionId: '01J00000000000000000000001',
    direction: opts.direction,
    grade: opts.grade,
    evidence: {
      poiId: `poi_${opts.id}`,
      poiKind: 'OB',
      poiHighPrice: '94200.00',
      poiLowPrice: '94000.00',
      checklist: [
        {
          ruleKey: 'HTF_BIAS_ALIGNED',
          gateType: 'MANDATORY',
          passed: opts.grade !== 'SKIP',
          reason:
            opts.grade === 'SKIP'
              ? 'HTF bias conflicts across 1D and 4h'
              : 'Aligned with 1D/4h BULLISH structure',
          evidenceRefIds: ['bos_4h_1'],
        },
        {
          ruleKey: 'LIQUIDITY_SWEEP',
          gateType: 'CONFLUENCE',
          passed: opts.passedRulesCount >= 5,
          reason: 'Swept PDL prior to displacement',
          evidenceRefIds: ['sweep_1'],
        },
        {
          ruleKey: 'DISPLACEMENT_STRUCTURE',
          gateType: 'CONFLUENCE',
          passed: true,
          reason: 'Displacement candle 1.85x ATR + BOS confirmed',
          evidenceRefIds: ['bos_1'],
        },
        {
          ruleKey: 'UNMITIGATED_POI',
          gateType: 'MANDATORY',
          passed: true,
          reason: 'Active unmitigated Order Block POI',
          evidenceRefIds: ['ob_1'],
        },
        {
          ruleKey: 'ACTIVE_KILLZONE',
          gateType: 'CONFLUENCE',
          passed: opts.passedRulesCount === 6,
          reason:
            opts.passedRulesCount === 6
              ? 'NY AM Killzone active (EST/EDT)'
              : 'Outside active Killzone window',
          evidenceRefIds: opts.passedRulesCount === 6 ? ['kz_ny_am'] : [],
        },
        {
          ruleKey: 'MIN_RR_SATISFIED',
          gateType: 'MANDATORY',
          passed: opts.rrRatio >= 2.0,
          reason: `R:R ${opts.rrRatio.toFixed(2)} ${opts.rrRatio >= 2.0 ? '>=' : '<'} 2.00`,
          evidenceRefIds: ['ob_1'],
        },
      ],
      passedRulesCount: opts.passedRulesCount,
      mandatoryPassed: opts.grade !== 'SKIP',
      mtfConfluence: {
        htfBias: {
          overallBias: 'BULLISH',
          byTimeframe: { '1D': 'BULLISH', '4h': 'BULLISH', '1h': 'NEUTRAL' },
          confirmedCount: 2,
        },
        ltfBias: 'BULLISH',
        alignment: 'ALIGNED_BULLISH',
        alignedTimeframes: ['1D', '4h'],
        conflictingTimeframes: [],
        htfStructureCount: 3,
        htfPoiCount: 2,
        confluenceScore: 84,
      },
      invalidationRule: 'Setup invalid if 15m candle body closes below 93950.00',
      explanationMode: 'DETERMINISTIC_ONLY',
      status: 'PENDING_ENTRY',
      outcome: null,
      anchorTimeUtc: confirmedAt - 1_800_000,
      confirmedAtUtc: confirmedAt,
      activatedAtUtc: null,
      completedAtUtc: null,
      invalidatedAtUtc: null,
      expiredAtUtc: null,
      activeKillzones: opts.passedRulesCount === 6 ? ['NY_AM'] : [],
    },
    invalidationPrice: '93950.00',
    entryPrice: '94200.00',
    slPrice: '93950.00',
    tp1Price: '94950.00',
    tp2Price: '95200.00',
    rrRatio: opts.rrRatio,
    inputHash: hash64,
    explanationMode: 'DETERMINISTIC_ONLY',
    aiRationale: null,
    aiProvider: null,
    aiGeneratedUtcMs: null,
    createdUtcMs: confirmedAt,
  };
}

function createSystemStatus(): SystemStatus {
  const now = Date.UTC(2026, 2, 9, 14, 0, 0);
  return {
    mode: 'SIGNAL',
    liveTradingEnabled: false,
    autoTradingGate: false,
    emergencyStop: { engaged: false, closeOpenPositionsOnStop: false },
    watchdog: { status: 'OK', storageIntegrity: 'OK', aiStatus: 'DETERMINISTIC_ONLY' },
    feeds: {
      BTCUSDT: { source: 'binance-public', isMock: false, feedState: 'HEALTHY', asOfUtcMs: now },
      XAUUSD: { source: 'mock-seeded', isMock: true, feedState: 'HEALTHY', asOfUtcMs: now },
    },
    lanModeEnabled: false,
  };
}

function createSafetyState(): SafetyStateResponse {
  const base = {
    scope: 'PAPER' as const,
    emergencyStopEngaged: false,
    emergencyStopReason: null,
    emergencyStopAtUtcMs: null,
    closeOpenPositionsOnStop: false,
    dailyRealizedPnl: '0.00',
    dailyLossPct: 0,
    dailyTradeCount: 0,
    dailyWindowDateUtc: '2026-03-09',
    weeklyRealizedPnl: '0.00',
    weeklyLossPct: 0,
    weeklyWindowStartUtc: '2026-03-09',
    consecutiveLosses: 0,
    tiltLocked: false,
    tiltLockReason: null,
    tiltCooldownUntilUtcMs: null,
    updatedUtcMs: Date.UTC(2026, 2, 9, 14, 0, 0),
  };
  return {
    mode: 'SIGNAL',
    liveTradingEnabled: false,
    autoTradingGate: false,
    paper: base,
    live: { ...base, scope: 'LIVE' },
  };
}

function okJson(data: unknown) {
  return new Response(
    JSON.stringify({
      ok: true,
      data,
      meta: {
        requestId: 'req_01JEZ9W8R0A7V5T4Q3N2M1K0J9',
        serverTimeUtcMs: Date.UTC(2026, 2, 9, 14, 0, 0),
      },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

describe('LIQORA Slice 3C Signal Details Screen', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState(null, '', '#/signals');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders A+/A/B/Skip grades, MTF breakdown, auditable 6-rule checklist, provenance, and navigates to Chart Workspace', async () => {
    const user = userEvent.setup();
    const now = Date.UTC(2026, 2, 9, 14, 0, 0);
    const binanceProv: DataProvenance = {
      source: 'binance-public',
      isMock: false,
      feedState: 'HEALTHY',
      asOfUtcMs: now,
    };
    const mockProv: DataProvenance = {
      source: 'mock-seeded',
      isMock: true,
      feedState: 'HEALTHY',
      asOfUtcMs: now,
    };

    const signals: SignalRecord[] = [
      makeSignal({
        id: '01J00000000000000000000101',
        symbol: 'BTCUSDT',
        tf: '15m',
        direction: 'LONG',
        grade: 'A+',
        rrRatio: 3.0,
        passedRulesCount: 6,
        provenance: binanceProv,
      }),
      makeSignal({
        id: '01J00000000000000000000102',
        symbol: 'XAUUSD',
        tf: '1h',
        direction: 'SHORT',
        grade: 'SKIP',
        rrRatio: 1.5,
        passedRulesCount: 3,
        provenance: mockProv,
      }),
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/v1/system/status') return okJson(createSystemStatus());
      if (url === '/api/v1/safety/state') return okJson(createSafetyState());
      if (url === '/api/v1/settings') {
        return okJson({
          settings: DEFAULT_SETTINGS,
          providers: {
            gemini: { configured: false, permissionScope: 'none', lastVerifiedUtcMs: null },
            ollama: { configured: false, permissionScope: 'local', lastVerifiedUtcMs: null },
            binancePublic: { configured: true, permissionScope: 'read', lastVerifiedUtcMs: now },
            exnessMt5: { configured: false, permissionScope: 'disabled', lastVerifiedUtcMs: null },
            telegram: { configured: false, permissionScope: 'none', lastVerifiedUtcMs: null },
          },
        });
      }
      if (url === '/api/v1/watchlist') return okJson([]);
      if (url.startsWith('/api/v1/signals/') && url.endsWith('/explain')) {
        const parts = url.split('/');
        const id = parts[parts.length - 2]!;
        const match = signals.find((s) => s.id === id) ?? signals[0]!;
        return okJson({
          signalId: match.id,
          promptVersion: 'setup-explain-v1',
          inputHash: match.inputHash,
          explanationMode: 'AI_ENRICHED',
          provider: 'gemini',
          model: 'gemini-2.5-flash',
          cached: false,
          generatedUtcMs: now + 5000,
          latencyMs: 112,
          degradedReason: null,
          explanation: {
            rationale:
              'Aligned 1D and 4h bullish structure with unmitigated OB entry inside NY AM Killzone.',
            invalidationSummary: `Setup invalidates on a 15m candle close below ${match.invalidationPrice}.`,
            riskRewardSummary: `Entry ${match.entryPrice}, SL ${match.slPrice}, TP1 ${match.tp1Price} (R:R ${match.rrRatio.toFixed(2)}).`,
            qualifiedConfidence: {
              level: 'HIGH',
              evidenceBasis: `${match.evidence.passedRulesCount}/6 deterministic rules confirmed with ALIGNED_BULLISH MTF confluence.`,
            },
            evidenceChecklist: [
              'HTF_BIAS_ALIGNED: Aligned with 1D/4h BULLISH structure',
              'UNMITIGATED_POI: Active unmitigated Order Block POI',
            ],
            caveat:
              'Analysis only — not financial advice. No outcome is guaranteed. Verify independently before acting.',
            groundedLevels: {
              direction: match.direction,
              grade: match.grade,
              entryPrice: match.entryPrice,
              slPrice: match.slPrice,
              tp1Price: match.tp1Price,
              tp2Price: match.tp2Price,
              invalidationPrice: match.invalidationPrice,
              rrRatio: match.rrRatio,
            },
          },
        });
      }
      if (url.startsWith('/api/v1/signals/')) {
        const id = url.split('/').pop()!;
        const match = signals.find((s) => s.id === id) ?? signals[0]!;
        return okJson(match);
      }
      if (url.startsWith('/api/v1/signals')) {
        return okJson({ items: signals, provenance: binanceProv });
      }
      if (url.startsWith('/api/v1/market/candles')) {
        return okJson({ symbol: 'XAUUSD', tf: '1h', provenance: mockProv, candles: [] });
      }
      if (url.startsWith('/api/v1/analysis/latest')) {
        return okJson({
          symbol: 'XAUUSD',
          tf: '1h',
          provenance: mockProv,
          strategyVersionId: '01J00000000000000000000001',
          evaluationNowUtc: now,
          inputHash: 'c'.repeat(64),
          explanationMode: 'DETERMINISTIC_ONLY',
          atrLatest: '12.00',
          ltfBias: 'BEARISH',
          mtfConfluence: signals[1]!.evidence.mtfConfluence,
          overlays: [],
          activeSignal: null,
          grades: ['SKIP'],
          referenceLevels: [],
        });
      }
      return okJson({});
    });

    render(<App />);

    expect(await screen.findByTestId('signal-details-screen')).toBeInTheDocument();
    expect(screen.getByTestId('signals-phase-badge')).toHaveTextContent('Phase 3');

    // List shows both BTCUSDT (BINANCE PUBLIC, A+) and XAUUSD (MOCK DATA, Skip)
    const listItemAPlus = await screen.findByTestId('signal-list-item-01J00000000000000000000101');
    const listItemSkip = screen.getByTestId('signal-list-item-01J00000000000000000000102');
    expect(listItemAPlus).toHaveTextContent('BINANCE PUBLIC');
    expect(listItemAPlus).toHaveTextContent('Grade: A+');
    expect(listItemSkip).toHaveTextContent('MOCK DATA');
    expect(listItemSkip).toHaveTextContent('Grade: Skip');

    // Detail panel shows A+ checklist, MTF confluence, Trade Plan, GEMINI narrative & Caveat
    const detailPanel = screen.getByTestId('signal-detail-panel');
    expect(screen.getByTestId('signal-detail-grade-badge')).toHaveTextContent('Grade: A+');
    expect(screen.getByTestId('signal-detail-source-badge')).toHaveTextContent('BINANCE PUBLIC');
    expect(screen.getByTestId('mtf-confluence-strip')).toHaveTextContent('ALIGNED BULLISH');
    expect(screen.getByTestId('deterministic-rule-checklist')).toHaveTextContent(
      'NY AM Killzone active (EST/EDT)',
    );
    await waitFor(() => {
      expect(screen.getByTestId('ai-provider-badge')).toHaveTextContent('GEMINI');
    });
    expect(screen.getByTestId('ai-rationale-text')).toHaveTextContent(
      'Aligned 1D and 4h bullish structure',
    );
    expect(screen.getByTestId('ai-qualified-confidence')).toHaveTextContent('Model estimate: High');
    expect(detailPanel).toHaveTextContent('Explain Setup'.replace('Explain Setup', 'Refresh AI'));
    expect(screen.getByTestId('signals-caveat-footer')).toHaveTextContent(
      'Analysis only — not financial advice',
    );

    // Select the XAUUSD Skip signal -> updates detail panel to MOCK DATA + Grade: Skip
    await user.click(listItemSkip);
    await waitFor(() => {
      expect(screen.getByTestId('signal-detail-grade-badge')).toHaveTextContent('Grade: Skip');
      expect(screen.getByTestId('signal-detail-source-badge')).toHaveTextContent('MOCK DATA');
    });

    // Open in Chart Workspace switches active symbol & timeframe to XAUUSD 1h
    await user.click(screen.getByTestId('open-signal-on-chart-btn'));
    expect(await screen.findByTestId('chart-workspace-slot')).toBeInTheDocument();
    expect(screen.getByTestId('active-symbol-label')).toHaveTextContent('XAUUSD');
    expect(screen.getByTestId('tf-btn-1h')).toHaveAttribute('aria-pressed', 'true');
  });

  it('displays STALE warning banner when signal feed health is degraded', async () => {
    const now = Date.UTC(2026, 2, 9, 14, 0, 0);
    const staleProv: DataProvenance = {
      source: 'binance-public',
      isMock: false,
      feedState: 'STALE',
      asOfUtcMs: now - 30_000,
    };
    const staleSignal = makeSignal({
      id: '01J00000000000000000000103',
      symbol: 'BTCUSDT',
      tf: '15m',
      direction: 'LONG',
      grade: 'B',
      rrRatio: 2.2,
      passedRulesCount: 4,
      provenance: staleProv,
    });

    render(
      <App
        disableNetworkBootstrap
        initialScreen="signals"
        initialSystemStatus={createSystemStatus()}
        initialSafetyState={createSafetyState()}
        initialSignals={[staleSignal]}
      />,
    );

    expect(screen.getByTestId('analysis-stale-banner')).toHaveTextContent('STALE feed detected');
    expect(screen.getByTestId('signal-detail-grade-badge')).toHaveTextContent('Grade: B');
  });

  it('renders OLLAMA LOCAL, CACHED, and DETERMINISTIC ONLY degraded states honestly', async () => {
    const user = userEvent.setup();
    const now = Date.UTC(2026, 2, 9, 14, 0, 0);
    const mockProv: DataProvenance = {
      source: 'mock-seeded',
      isMock: true,
      feedState: 'HEALTHY',
      asOfUtcMs: now,
    };
    const sig = makeSignal({
      id: '01J00000000000000000000109',
      symbol: 'BTCUSDT',
      tf: '15m',
      direction: 'LONG',
      grade: 'A',
      rrRatio: 2.5,
      passedRulesCount: 5,
      provenance: mockProv,
    });

    let callCount = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/v1/system/status') return okJson(createSystemStatus());
      if (url === '/api/v1/safety/state') return okJson(createSafetyState());
      if (url === '/api/v1/settings') {
        return okJson({
          settings: DEFAULT_SETTINGS,
          providers: {
            gemini: { configured: false, permissionScope: 'none', lastVerifiedUtcMs: null },
            ollama: {
              configured: true,
              permissionScope: 'local-read-only',
              lastVerifiedUtcMs: now,
            },
            binancePublic: { configured: false, permissionScope: 'none', lastVerifiedUtcMs: null },
            exnessMt5: { configured: false, permissionScope: 'disabled', lastVerifiedUtcMs: null },
            telegram: { configured: false, permissionScope: 'none', lastVerifiedUtcMs: null },
          },
        });
      }
      if (url === '/api/v1/watchlist') return okJson([]);
      if (url === `/api/v1/signals/${sig.id}/explain`) {
        callCount += 1;
        if (callCount === 1) {
          return okJson({
            signalId: sig.id,
            promptVersion: 'setup-explain-v1',
            inputHash: sig.inputHash,
            explanationMode: 'AI_ENRICHED',
            provider: 'ollama',
            model: 'qwen2.5:7b',
            cached: true,
            generatedUtcMs: now + 2000,
            latencyMs: 85,
            degradedReason: null,
            explanation: {
              rationale:
                'Ollama local fallback confirms bullish structure aligned with unmitigated OB POI.',
              invalidationSummary: 'Setup invalidates on a 15m close below 93950.00.',
              riskRewardSummary: 'Entry 94200.00, SL 93950.00, TP1 94950.00 (R:R 2.50).',
              qualifiedConfidence: {
                level: 'MODERATE',
                evidenceBasis: '5/6 deterministic rules confirmed.',
              },
              evidenceChecklist: ['HTF_BIAS_ALIGNED: Confirmed'],
              caveat:
                'Analysis only — not financial advice. No outcome is guaranteed. Verify independently before acting.',
              groundedLevels: {
                direction: sig.direction,
                grade: sig.grade,
                entryPrice: sig.entryPrice,
                slPrice: sig.slPrice,
                tp1Price: sig.tp1Price,
                tp2Price: sig.tp2Price,
                invalidationPrice: sig.invalidationPrice,
                rrRatio: sig.rrRatio,
              },
            },
          });
        }
        return okJson({
          signalId: sig.id,
          promptVersion: 'setup-explain-v1',
          inputHash: sig.inputHash,
          explanationMode: 'DETERMINISTIC_ONLY',
          provider: 'deterministic-only',
          model: 'deterministic-engine',
          cached: false,
          generatedUtcMs: now + 4000,
          latencyMs: 5,
          degradedReason: 'ollama circuit breaker OPEN',
          explanation: {
            rationale: 'Deterministic SMC summary: LONG setup graded A with 5/6 rules confirmed.',
            invalidationSummary: 'Setup invalidates on a 15m close below 93950.00.',
            riskRewardSummary: 'Entry 94200.00, SL 93950.00, TP1 94950.00 (R:R 2.50).',
            qualifiedConfidence: {
              level: 'MODERATE',
              evidenceBasis: '5/6 deterministic rules confirmed.',
            },
            evidenceChecklist: ['HTF_BIAS_ALIGNED: Confirmed'],
            caveat:
              'Analysis only — not financial advice. No outcome is guaranteed. Verify independently before acting.',
            groundedLevels: {
              direction: sig.direction,
              grade: sig.grade,
              entryPrice: sig.entryPrice,
              slPrice: sig.slPrice,
              tp1Price: sig.tp1Price,
              tp2Price: sig.tp2Price,
              invalidationPrice: sig.invalidationPrice,
              rrRatio: sig.rrRatio,
            },
          },
        });
      }
      if (url === `/api/v1/signals/${sig.id}`) return okJson(sig);
      if (url.startsWith('/api/v1/signals')) return okJson({ items: [sig], provenance: mockProv });
      return okJson({});
    });

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('ai-provider-badge')).toHaveTextContent('OLLAMA LOCAL');
    });
    expect(screen.getByTestId('ai-cache-badge')).toHaveTextContent('CACHED');
    expect(screen.getByTestId('ai-rationale-text')).toHaveTextContent('Ollama local fallback');

    // Refresh triggers degraded DETERMINISTIC ONLY fallback
    await user.click(screen.getByTestId('explain-setup-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('ai-provider-badge')).toHaveTextContent('DETERMINISTIC ONLY');
    });
    expect(screen.getByTestId('ai-degraded-notice')).toHaveTextContent(
      'AI explanation unavailable — deterministic analysis only',
    );
    expect(screen.getByTestId('signals-caveat-footer')).toBeVisible();
  });
});
