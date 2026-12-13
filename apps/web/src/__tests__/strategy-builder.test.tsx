// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  type AnalysisSnapshotPayload,
  type SafetyStateResponse,
  type SignalRecord,
  type StrategySummary,
  type StrategyVersionRecord,
  type SystemStatus,
} from '@liqora/contracts';
import { App } from '../App.js';
import { DEFAULT_DRAFT_RULE_AST, DEFAULT_MECHANICAL_PARAMS } from '../lib/strategy-ast.js';

const BASELINE_ID = '01J00000000000000000000001';
const BASELINE_VER_ID = '01J00000000000000000000002';
const CUSTOM_ID = '01J00000000000000000000111';
const CUSTOM_V1_ID = '01J00000000000000000000112';
const CUSTOM_V2_ID = '01J00000000000000000000113';

function okJson(data: unknown, status = 200) {
  return new Response(
    JSON.stringify({
      ok: true,
      data,
      meta: {
        requestId: 'req_01JEZ9W8R0A7V5T4Q3N2M1K0J9',
        serverTimeUtcMs: Date.UTC(2026, 2, 9, 14, 0, 0),
      },
    }),
    { status, headers: { 'Content-Type': 'application/json' } },
  );
}

function errJson(
  code: string,
  message: string,
  status: number,
  details?: Record<string, unknown>,
  headers?: Record<string, string>,
) {
  return new Response(
    JSON.stringify({
      ok: false,
      error: {
        code,
        message,
        ...(details ? { details } : {}),
        requestId: 'req_01JEZ9W8R0A7V5T4Q3N2M1K0J9',
      },
    }),
    { status, headers: { 'Content-Type': 'application/json', ...headers } },
  );
}

function createSystemStatus(): SystemStatus {
  const now = Date.UTC(2026, 2, 9, 14, 0, 0);
  return {
    mode: 'SIGNAL',
    liveTradingEnabled: false,
    autoTradingGate: false,
    emergencyStop: { engaged: false, closeOpenPositionsOnStop: false },
    watchdog: { status: 'OK', storageIntegrity: 'OK', aiStatus: 'GEMINI_READY' },
    feeds: {
      BTCUSDT: { source: 'mock-seeded', isMock: true, feedState: 'HEALTHY', asOfUtcMs: now },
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

function createSignalForStrategy(strategyVersionId: string): SignalRecord {
  const now = Date.UTC(2026, 2, 9, 14, 0, 0);
  return {
    id: '01J00000000000000000000501',
    provider: 'mock-seeded',
    provenance: { source: 'mock-seeded', isMock: true, feedState: 'HEALTHY', asOfUtcMs: now },
    symbol: 'BTCUSDT',
    tf: '15m',
    candleOpenUtcMs: now - 900_000,
    strategyVersionId,
    direction: 'LONG',
    grade: 'A',
    evidence: {
      poiId: 'poi_1',
      poiKind: 'OB',
      poiHighPrice: '94200.00',
      poiLowPrice: '94000.00',
      checklist: [
        {
          ruleKey: 'HTF_BIAS_ALIGNED',
          gateType: 'MANDATORY',
          passed: true,
          reason: 'Aligned with 4h bullish bias',
          evidenceRefIds: ['bos_4h_1'],
        },
        {
          ruleKey: 'LIQUIDITY_SWEEP',
          gateType: 'CONFLUENCE',
          passed: true,
          reason: 'PDL swept',
          evidenceRefIds: ['sweep_1'],
        },
        {
          ruleKey: 'DISPLACEMENT_STRUCTURE',
          gateType: 'CONFLUENCE',
          passed: true,
          reason: '1.8x ATR displacement',
          evidenceRefIds: ['bos_1'],
        },
        {
          ruleKey: 'UNMITIGATED_POI',
          gateType: 'MANDATORY',
          passed: true,
          reason: 'Unmitigated OB',
          evidenceRefIds: ['ob_1'],
        },
        {
          ruleKey: 'ACTIVE_KILLZONE',
          gateType: 'CONFLUENCE',
          passed: false,
          reason: 'Outside Killzone',
          evidenceRefIds: [],
        },
        {
          ruleKey: 'MIN_RR_SATISFIED',
          gateType: 'MANDATORY',
          passed: true,
          reason: 'R:R 2.50 >= 2.00',
          evidenceRefIds: ['ob_1'],
        },
      ],
      passedRulesCount: 5,
      mandatoryPassed: true,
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
        htfStructureCount: 2,
        htfPoiCount: 1,
        confluenceScore: 80,
      },
      invalidationRule: 'Invalid below 93950.00',
      explanationMode: 'DETERMINISTIC_ONLY',
      status: 'PENDING_ENTRY',
      outcome: null,
      anchorTimeUtc: now - 1_800_000,
      confirmedAtUtc: now,
      activatedAtUtc: null,
      completedAtUtc: null,
      invalidatedAtUtc: null,
      expiredAtUtc: null,
      activeKillzones: [],
    },
    invalidationPrice: '93950.00',
    entryPrice: '94200.00',
    slPrice: '93950.00',
    tp1Price: '94825.00',
    tp2Price: '95075.00',
    rrRatio: 2.5,
    inputHash: 'a'.repeat(64),
    explanationMode: 'DETERMINISTIC_ONLY',
    aiRationale: null,
    aiProvider: null,
    aiGeneratedUtcMs: null,
    createdUtcMs: now,
  };
}

function createAnalysisSnapshot(strategyVersionId: string): AnalysisSnapshotPayload {
  const now = Date.UTC(2026, 2, 9, 14, 0, 0);
  const sig = createSignalForStrategy(strategyVersionId);
  return {
    symbol: 'BTCUSDT',
    tf: '15m',
    provenance: sig.provenance,
    strategyVersionId,
    evaluationNowUtc: now,
    inputHash: 'a'.repeat(64),
    explanationMode: 'DETERMINISTIC_ONLY',
    atrLatest: '140.00',
    ltfBias: 'BULLISH',
    mtfConfluence: sig.evidence.mtfConfluence,
    overlays: [],
    activeSignal: sig,
    grades: ['A'],
    referenceLevels: [],
  };
}

describe('LIQORA Slice 5C Strategy Builder UI', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState(null, '', '#/strategy');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('lists protected smc-ict-baseline v1, clones it, creates immutable v2, activates it, and surfaces active strategy in Chart & Signal Details', async () => {
    const user = userEvent.setup();
    const now = Date.UTC(2026, 2, 9, 14, 0, 0);

    const baselineVersion: StrategyVersionRecord = {
      id: BASELINE_VER_ID,
      strategyId: BASELINE_ID,
      versionNumber: 1,
      params: { ...DEFAULT_MECHANICAL_PARAMS },
      ruleAst: DEFAULT_DRAFT_RULE_AST as unknown as Record<string, unknown>,
      paramsHash: 'b'.repeat(64),
      strategyHash: 'c'.repeat(64),
      engineSchemaVersion: 1,
      createdUtcMs: now,
    };

    const strategiesState: StrategySummary[] = [
      {
        id: BASELINE_ID,
        slug: 'smc-ict-baseline',
        name: 'SMC-ICT Baseline',
        description: 'Default deterministic SMC/ICT baseline strategy.',
        isDefault: true,
        isEnabled: true,
        isArchived: false,
        archivedUtcMs: null,
        activeVersionId: BASELINE_VER_ID,
        activeVersion: baselineVersion,
        createdUtcMs: now,
        updatedUtcMs: now,
      },
    ];
    const versionsByStrategyId = new Map<string, StrategyVersionRecord[]>([
      [BASELINE_ID, [baselineVersion]],
    ]);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';

      if (url === '/api/v1/system/status') return okJson(createSystemStatus());
      if (url === '/api/v1/safety/state') return okJson(createSafetyState());
      if (url === '/api/v1/settings') {
        return okJson({
          settings: DEFAULT_SETTINGS,
          providers: {
            gemini: { configured: true, permissionScope: 'read-only', lastVerifiedUtcMs: now },
            ollama: { configured: false, permissionScope: 'local', lastVerifiedUtcMs: null },
            binancePublic: { configured: false, permissionScope: 'none', lastVerifiedUtcMs: null },
            exnessMt5: { configured: false, permissionScope: 'disabled', lastVerifiedUtcMs: null },
            telegram: { configured: false, permissionScope: 'none', lastVerifiedUtcMs: null },
          },
        });
      }
      if (url === '/api/v1/watchlist') return okJson([]);
      if (url.startsWith('/api/v1/market/candles')) {
        return okJson({
          symbol: 'BTCUSDT',
          tf: '15m',
          provenance: { source: 'mock-seeded', isMock: true, feedState: 'HEALTHY', asOfUtcMs: now },
          candles: [],
        });
      }
      if (url.startsWith('/api/v1/analysis/latest')) {
        const active = strategiesState.find((s) => s.isEnabled) ?? strategiesState[0]!;
        return okJson(createAnalysisSnapshot(active.activeVersionId!));
      }
      if (url.startsWith('/api/v1/signals/') && url.endsWith('/explain')) {
        return errJson('AI_UNAVAILABLE', 'Mocked offline', 503);
      }
      if (url.startsWith('/api/v1/signals/')) {
        const active = strategiesState.find((s) => s.isEnabled) ?? strategiesState[0]!;
        return okJson(createSignalForStrategy(active.activeVersionId!));
      }
      if (url.startsWith('/api/v1/signals')) {
        const active = strategiesState.find((s) => s.isEnabled) ?? strategiesState[0]!;
        const sig = createSignalForStrategy(active.activeVersionId!);
        return okJson({ items: [sig], provenance: sig.provenance });
      }
      if (url === '/api/v1/strategies' && method === 'GET') {
        return okJson([...strategiesState]);
      }
      if (url === `/api/v1/strategies/${BASELINE_ID}/clone` && method === 'POST') {
        const v1: StrategyVersionRecord = {
          id: CUSTOM_V1_ID,
          strategyId: CUSTOM_ID,
          versionNumber: 1,
          params: { ...DEFAULT_MECHANICAL_PARAMS },
          ruleAst: DEFAULT_DRAFT_RULE_AST as unknown as Record<string, unknown>,
          paramsHash: 'd'.repeat(64),
          strategyHash: 'e'.repeat(64),
          engineSchemaVersion: 1,
          createdUtcMs: now + 1000,
        };
        const cloned: StrategySummary = {
          id: CUSTOM_ID,
          slug: 'smc-ict-baseline-clone',
          name: 'SMC-ICT Baseline Clone',
          description: 'Cloned baseline',
          isDefault: false,
          isEnabled: false,
          isArchived: false,
          archivedUtcMs: null,
          activeVersionId: CUSTOM_V1_ID,
          activeVersion: v1,
          createdUtcMs: now + 1000,
          updatedUtcMs: now + 1000,
        };
        strategiesState.push(cloned);
        versionsByStrategyId.set(CUSTOM_ID, [v1]);
        return okJson(cloned, 201);
      }
      if (url === '/api/v1/strategies/validate' && method === 'POST') {
        return okJson({
          valid: true,
          issues: [],
          nodeCount: 9,
          maxDepth: 3,
          strategyHash: 'f'.repeat(64),
          document: DEFAULT_DRAFT_RULE_AST,
          resolvedParams: DEFAULT_MECHANICAL_PARAMS,
          reverseTranslationPlainEnglish:
            'Entry Gate: OVERALL HTF bias equals ALIGNED. Risk Bounds: min R:R 2.',
        });
      }
      if (url === `/api/v1/strategies/${CUSTOM_ID}/versions` && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as {
          params: Record<string, unknown>;
          ruleAst: Record<string, unknown>;
        };
        const v2: StrategyVersionRecord = {
          id: CUSTOM_V2_ID,
          strategyId: CUSTOM_ID,
          versionNumber: 2,
          params: body.params,
          ruleAst: body.ruleAst,
          paramsHash: '1'.repeat(64),
          strategyHash: '2'.repeat(64),
          engineSchemaVersion: 1,
          createdUtcMs: now + 2000,
        };
        const idx = strategiesState.findIndex((s) => s.id === CUSTOM_ID);
        strategiesState[idx] = {
          ...strategiesState[idx]!,
          isEnabled: false,
          activeVersionId: CUSTOM_V2_ID,
          activeVersion: v2,
          updatedUtcMs: now + 2000,
        };
        versionsByStrategyId.set(CUSTOM_ID, [v2, ...(versionsByStrategyId.get(CUSTOM_ID) ?? [])]);
        return okJson(strategiesState[idx]!, 201);
      }
      if (url === `/api/v1/strategies/${CUSTOM_ID}/activate` && method === 'POST') {
        for (let i = 0; i < strategiesState.length; i += 1) {
          const item = strategiesState[i]!;
          strategiesState[i] = { ...item, isEnabled: item.id === CUSTOM_ID };
        }
        return okJson(strategiesState.find((s) => s.id === CUSTOM_ID)!);
      }
      if (url.startsWith('/api/v1/strategies/') && method === 'GET') {
        const id = url.split('/').pop()!;
        const strat = strategiesState.find((s) => s.id === id) ?? strategiesState[0]!;
        return okJson({
          strategy: strat,
          versions: versionsByStrategyId.get(strat.id) ?? [],
          reverseTranslationPlainEnglish:
            'Entry Gate: OVERALL HTF bias equals ALIGNED (or confirmed CHoCH reversal within 12 bars).',
        });
      }
      throw new Error(`Unhandled fetch ${method} ${url}`);
    });

    render(<App />);

    // Baseline preset rendered as protected & active
    expect(await screen.findByTestId('strategy-card-smc-ict-baseline')).toBeInTheDocument();
    expect(screen.getByTestId('strategy-protected-badge-smc-ict-baseline')).toHaveTextContent(
      'Protected',
    );
    expect(screen.getByTestId('strategy-status-badge-smc-ict-baseline')).toHaveTextContent(
      'ACTIVE',
    );
    expect(screen.queryByTestId('strategy-edit-smc-ict-baseline')).not.toBeInTheDocument();
    expect(screen.queryByTestId('strategy-archive-smc-ict-baseline')).not.toBeInTheDocument();

    // Clone baseline -> disabled custom strategy v1
    await user.click(screen.getByTestId('strategy-clone-smc-ict-baseline'));
    expect(await screen.findByTestId('strategy-card-smc-ict-baseline-clone')).toBeInTheDocument();
    expect(screen.getByTestId('strategy-status-badge-smc-ict-baseline-clone')).toHaveTextContent(
      'DISABLED',
    );

    // Dry-run validate
    await user.click(screen.getByTestId('validate-draft-btn'));
    expect(await screen.findByTestId('strategy-validation-ok')).toBeInTheDocument();
    expect(screen.getByTestId('validation-reverse-translation')).toHaveTextContent('Entry Gate:');

    // Save immutable v2
    await user.click(screen.getByTestId('save-new-version-btn'));
    expect(await screen.findByTestId('version-item-v2')).toBeInTheDocument();
    expect(screen.getByTestId('strategy-status-badge-smc-ict-baseline-clone')).toHaveTextContent(
      'DISABLED',
    );

    // Activate custom strategy v2
    await user.click(screen.getByTestId('strategy-toggle-active-smc-ict-baseline-clone'));
    await waitFor(() => {
      expect(screen.getByTestId('strategy-status-badge-smc-ict-baseline-clone')).toHaveTextContent(
        'ACTIVE',
      );
      expect(screen.getByTestId('strategy-active-summary-badge')).toHaveTextContent(
        'SMC-ICT Baseline Clone v2',
      );
    });

    // Verify active strategy reflects in Chart Workspace + Analysis Panel
    await user.click(screen.getByTestId('nav-rail-chart'));
    expect(await screen.findByTestId('chart-active-strategy-badge')).toHaveTextContent(
      'SMC-ICT Baseline Clone v2',
    );
    expect(screen.getByTestId('analysis-active-strategy')).toHaveTextContent(
      'SMC-ICT Baseline Clone v2',
    );

    // Verify active strategy reflects in Signal Details
    await user.click(screen.getByTestId('nav-rail-signals'));
    expect(await screen.findByTestId('signal-detail-strategy-badge')).toHaveTextContent(
      'Strategy: SMC-ICT Baseline Clone v2',
    );

    // Provenance honesty preserved
    expect(document.body.textContent).not.toMatch(/\bLIVE\b/);
  }, 15_000);

  it('surfaces path-level validation errors on invalid AST without saving and handles NL-to-AST preview-and-apply + 429/503 degradation', async () => {
    const user = userEvent.setup();
    const now = Date.UTC(2026, 2, 9, 14, 0, 0);
    let translateMode: 'gemini' | 'rate_limit' | 'unavailable' = 'gemini';
    let createCalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';

      if (url === '/api/v1/system/status') return okJson(createSystemStatus());
      if (url === '/api/v1/safety/state') return okJson(createSafetyState());
      if (url === '/api/v1/settings') {
        return okJson({
          settings: DEFAULT_SETTINGS,
          providers: {
            gemini: { configured: true, permissionScope: 'read-only', lastVerifiedUtcMs: now },
            ollama: { configured: false, permissionScope: 'local', lastVerifiedUtcMs: null },
            binancePublic: { configured: false, permissionScope: 'none', lastVerifiedUtcMs: null },
            exnessMt5: { configured: false, permissionScope: 'disabled', lastVerifiedUtcMs: null },
            telegram: { configured: false, permissionScope: 'none', lastVerifiedUtcMs: null },
          },
        });
      }
      if (url === '/api/v1/watchlist') return okJson([]);
      if (url.startsWith('/api/v1/market/candles')) {
        return okJson({
          symbol: 'BTCUSDT',
          tf: '15m',
          provenance: { source: 'mock-seeded', isMock: true, feedState: 'HEALTHY', asOfUtcMs: now },
          candles: [],
        });
      }
      if (url.startsWith('/api/v1/analysis/latest')) {
        return okJson(createAnalysisSnapshot(BASELINE_VER_ID));
      }
      if (url === '/api/v1/strategies' && method === 'GET') {
        return okJson([]);
      }
      if (url === '/api/v1/strategies/validate' && method === 'POST') {
        return okJson({
          valid: false,
          issues: [
            {
              path: 'root.op',
              code: 'invalid_literal',
              message: "Invalid AST combinator 'XOR'. Allowed: ALL, ANY, NOT.",
            },
          ],
          nodeCount: 1,
          maxDepth: 1,
          strategyHash: null,
          resolvedParams: null,
          reverseTranslationPlainEnglish: null,
        });
      }
      if (url === '/api/v1/strategies' && method === 'POST') {
        createCalls += 1;
        return errJson(
          'VALIDATION_ERROR',
          'Strategy Rule AST failed closed-world DSL validation.',
          422,
          {
            issues: [
              {
                path: 'root.op',
                code: 'invalid_literal',
                message: "Invalid AST combinator 'XOR'. Allowed: ALL, ANY, NOT.",
              },
            ],
          },
        );
      }
      if (url === '/api/v1/strategies/translate' && method === 'POST') {
        if (translateMode === 'rate_limit') {
          return errJson(
            'RATE_LIMITED',
            'AI strategy translation rate limit exceeded (10 requests/min).',
            429,
            { retryAfterSec: 42 },
            { 'Retry-After': '42' },
          );
        }
        if (translateMode === 'unavailable') {
          return errJson(
            'AI_UNAVAILABLE',
            'Both Gemini and Ollama providers are unavailable or circuit-open.',
            503,
          );
        }
        return okJson({
          status: 'VALID',
          promptVersion: 'rule-translate-v1',
          provider: 'gemini',
          model: 'gemini-2.5-flash',
          generatedUtcMs: now,
          latencyMs: 145,
          degradedReason: null,
          draftName: 'NY Silver Bullet Long',
          draftDescription: 'Long setups inside NY Silver Bullet after PDL sweep.',
          draftParams: DEFAULT_MECHANICAL_PARAMS,
          draftRuleAst: DEFAULT_DRAFT_RULE_AST,
          strategyHash: 'a'.repeat(64),
          reverseTranslationPlainEnglish:
            'Entry Gate: OVERALL HTF bias equals ALIGNED. Risk Bounds: min R:R 2.',
          validationIssues: [],
          assumptions: ['Defaulted maxRiskPerTradePct to 1.0%.'],
          caveat:
            'AI-generated strategy draft — inspect reverse-translation and validate before saving.',
        });
      }
      throw new Error(`Unhandled fetch ${method} ${url}`);
    });

    render(<App />);
    await screen.findByTestId('strategy-builder-screen');

    // Switch to AST JSON mode & enter invalid AST combinator
    await user.click(screen.getByTestId('ast-mode-json-btn'));
    const jsonBox = screen.getByTestId('ast-json-textarea');
    fireEvent.change(jsonBox, {
      target: {
        value: JSON.stringify({
          ...DEFAULT_DRAFT_RULE_AST,
          root: { op: 'XOR', rules: [] },
        }),
      },
    });

    await user.click(screen.getByTestId('validate-draft-btn'));
    expect(await screen.findByTestId('strategy-validation-errors')).toBeInTheDocument();
    expect(screen.getByTestId('validation-issue-0')).toHaveTextContent('root.op');

    // Attempt save -> rejected 422 with path-level error
    await user.click(screen.getByTestId('save-new-strategy-btn'));
    await waitFor(() => expect(createCalls).toBe(1));
    expect(screen.getByTestId('validation-issue-0')).toHaveTextContent('root.op');

    // NL-to-AST translation: valid Gemini preview -> never auto-saves -> Apply to Draft
    fireEvent.change(screen.getByTestId('nl-translate-input'), {
      target: {
        value: 'Take long setups in NY Silver Bullet after PDL sweep with 1:2 R:R.',
      },
    });
    await user.click(screen.getByTestId('nl-translate-btn'));

    expect(await screen.findByTestId('nl-translate-preview')).toBeInTheDocument();
    expect(screen.getByTestId('nl-provider-badge')).toHaveTextContent('GEMINI');
    expect(screen.getByTestId('nl-reverse-translation')).toHaveTextContent('Entry Gate:');
    expect(createCalls).toBe(1); // Never auto-saved!

    await user.click(screen.getByTestId('nl-apply-draft-btn'));
    expect(screen.getByTestId('draft-name-input')).toHaveValue('NY Silver Bullet Long');

    // Rate limit 429 handling
    translateMode = 'rate_limit';
    await user.click(screen.getByTestId('nl-translate-btn'));
    expect(await screen.findByTestId('nl-translate-error')).toHaveTextContent('retry in 42s');

    // Unavailable 503 handling
    translateMode = 'unavailable';
    await user.click(screen.getByTestId('nl-translate-btn'));
    expect(await screen.findByTestId('nl-translate-error')).toHaveTextContent(
      'AI Translation Unavailable',
    );
  }, 15_000);
});
