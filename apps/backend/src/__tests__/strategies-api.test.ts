import { describe, expect, it } from 'vitest';
import type { AiFetchFn } from '@liqora/ai-layer';
import {
  StrategyDetailResponseSchema,
  StrategySummarySchema,
  TranslateStrategyResultSchema,
  ValidateStrategyResponseSchema,
  type Clock,
} from '@liqora/contracts';
import { BASELINE_STRATEGY_ID, BASELINE_STRATEGY_VERSION_ID } from '@liqora/storage';
import { createBackendApp } from '../app.js';

class VirtualClock implements Clock {
  #nowUtcMs: number;
  constructor(initialUtcMs: number) {
    this.#nowUtcMs = initialUtcMs;
  }
  nowUtcMs(): number {
    return this.#nowUtcMs;
  }
  advanceBy(ms: number): void {
    this.#nowUtcMs += ms;
  }
}

const VALID_CUSTOM_AST = {
  dslVersion: 1,
  kind: 'strategy_rule_ast',
  root: {
    op: 'ALL',
    rules: [
      { predicate: 'htf_bias', tf: 'OVERALL', equals: 'ALIGNED', allowChochOverride: true },
      {
        op: 'ANY',
        rules: [
          { predicate: 'ob_overlap', tf: 'ENTRY', direction: 'ALIGNED', unmitigatedOnly: true },
          { predicate: 'fvg_overlap', tf: 'ENTRY', direction: 'ALIGNED', unmitigatedOnly: true },
        ],
      },
      { predicate: 'rr_ratio', operator: '>=', value: 2.0 },
    ],
  },
  confluenceRules: [
    {
      key: 'ACTIVE_KILLZONE',
      label: 'Trigger inside London or NY session killzone',
      rule: { predicate: 'in_killzone', killzones: ['LONDON_OPEN', 'NY_AM', 'NY_PM'] },
    },
  ],
  invalidation: {
    mode: 'POI_DISTAL',
    atrBufferMultiple: 0.1,
    requireCloseInvalidation: true,
  },
  risk: {
    minRrRatio: 2.0,
    maxRiskPerTradePct: 1.0,
    allowedDirections: ['LONG'],
    allowedTimeframes: ['15m', '1h', '4h'],
  },
};

describe('apps/backend Phase 5B Strategy CRUD, NL-to-AST translation & AnalysisService integration', () => {
  const baseNowUtcMs = Date.UTC(2026, 2, 9, 14, 0, 0);

  it('supports full Strategy CRUD lifecycle, built-in preset protection, dry-run validation & 400/422 error handling', async () => {
    const clock = new VirtualClock(baseNowUtcMs);
    const handle = await createBackendApp({
      dbPath: ':memory:',
      clock,
      scenario: 'liquidity_sweep',
      configOverrides: { nodeEnv: 'test', host: '127.0.0.1', port: 8787 },
    });

    try {
      const headers = { host: '127.0.0.1:8787', origin: 'http://127.0.0.1:8787' };

      // 1. List strategies -> baseline preset present with full AST
      const listRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/strategies',
        headers,
      });
      expect(listRes.statusCode).toBe(200);
      expect(listRes.headers['cache-control']).toBe('no-store');
      const listBody = listRes.json() as { data: unknown[] };
      expect(listBody.data).toHaveLength(1);
      const baseline = StrategySummarySchema.parse(listBody.data[0]);
      expect(baseline.id).toBe(BASELINE_STRATEGY_ID);
      expect(baseline.activeVersionId).toBe(BASELINE_STRATEGY_VERSION_ID);
      expect(baseline.activeVersion?.ruleAst['kind']).toBe('strategy_rule_ast');

      // 2. Dry-run validate endpoint (valid & invalid)
      const valOkRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/strategies/validate',
        headers,
        payload: { params: { swingLookback: 5 }, ruleAst: VALID_CUSTOM_AST },
      });
      expect(valOkRes.statusCode).toBe(200);
      expect(valOkRes.headers['cache-control']).toBe('no-store');
      const valOkData = ValidateStrategyResponseSchema.parse(
        (valOkRes.json() as { data: unknown }).data,
      );
      expect(valOkData.valid).toBe(true);
      expect(valOkData.strategyHash).toMatch(/^[0-9a-f]{64}$/);
      expect(valOkData.reverseTranslationPlainEnglish).toContain('Entry Gate:');

      const valBadRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/strategies/validate',
        headers,
        payload: {
          params: {},
          ruleAst: {
            ...VALID_CUSTOM_AST,
            root: { op: 'XOR', rules: [] },
          },
        },
      });
      expect(valBadRes.statusCode).toBe(200);
      const valBadData = ValidateStrategyResponseSchema.parse(
        (valBadRes.json() as { data: unknown }).data,
      );
      expect(valBadData.valid).toBe(false);
      expect(valBadData.issues.length).toBeGreaterThan(0);

      // 3. Invalid create payloads -> 400 (schema) and 422 (AST semantic/operator)
      const badBodyRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/strategies',
        headers,
        payload: { name: 'ab', ruleAst: VALID_CUSTOM_AST },
      });
      expect(badBodyRes.statusCode).toBe(400);

      const badAstRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/strategies',
        headers,
        payload: {
          name: 'Bad AST Strategy',
          params: {},
          ruleAst: {
            ...VALID_CUSTOM_AST,
            root: { predicate: 'eval_js', code: '1+1' },
          },
        },
      });
      expect(badAstRes.statusCode).toBe(422);

      // 4. Create valid custom strategy (starts disabled)
      clock.advanceBy(1000);
      const createRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/strategies',
        headers,
        payload: {
          name: 'Long Only Sweep Model',
          description: 'Strict long-only aligned model',
          params: { swingLookback: 5, atrPeriod: 14 },
          ruleAst: VALID_CUSTOM_AST,
        },
      });
      expect(createRes.statusCode).toBe(201);
      expect(createRes.headers['cache-control']).toBe('no-store');
      const created = StrategySummarySchema.parse((createRes.json() as { data: unknown }).data);
      expect(created.isEnabled).toBe(false);
      expect(created.isDefault).toBe(false);

      // 5. Get strategy detail + versions
      const detailRes = await handle.app.inject({
        method: 'GET',
        url: `/api/v1/strategies/${created.id}`,
        headers,
      });
      expect(detailRes.statusCode).toBe(200);
      const detail = StrategyDetailResponseSchema.parse(
        (detailRes.json() as { data: unknown }).data,
      );
      expect(detail.versions).toHaveLength(1);
      expect(detail.reverseTranslationPlainEnglish).toContain('Entry Gate:');

      // 6. Append immutable v2
      clock.advanceBy(1000);
      const v2Res = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/strategies/${created.id}/versions`,
        headers,
        payload: {
          params: { swingLookback: 6, atrPeriod: 14 },
          ruleAst: VALID_CUSTOM_AST,
        },
      });
      expect(v2Res.statusCode).toBe(201);
      const v2Strat = StrategySummarySchema.parse((v2Res.json() as { data: unknown }).data);
      expect(v2Strat.activeVersion?.versionNumber).toBe(2);

      const versionsRes = await handle.app.inject({
        method: 'GET',
        url: `/api/v1/strategies/${created.id}/versions`,
        headers,
      });
      expect(versionsRes.statusCode).toBe(200);
      expect((versionsRes.json() as { data: unknown[] }).data).toHaveLength(2);

      // 7. Built-in preset protection (cannot overwrite, append version, or delete)
      const overwritePreset = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/strategies/${BASELINE_STRATEGY_ID}/versions`,
        headers,
        payload: { params: {}, ruleAst: VALID_CUSTOM_AST },
      });
      expect(overwritePreset.statusCode).toBe(400);

      const deletePreset = await handle.app.inject({
        method: 'DELETE',
        url: `/api/v1/strategies/${BASELINE_STRATEGY_ID}`,
        headers,
      });
      expect(deletePreset.statusCode).toBe(400);

      // Clone built-in preset -> creates disabled custom strategy
      clock.advanceBy(1000);
      const cloneRes = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/strategies/${BASELINE_STRATEGY_ID}/clone`,
        headers,
        payload: { name: 'Cloned Baseline Model' },
      });
      expect(cloneRes.statusCode).toBe(201);
      const cloned = StrategySummarySchema.parse((cloneRes.json() as { data: unknown }).data);
      expect(cloned.isDefault).toBe(false);
      expect(cloned.isEnabled).toBe(false);
      expect(cloned.activeVersion?.ruleAst['kind']).toBe('strategy_rule_ast');

      // 8. Activate custom strategy & verify AnalysisService uses it (preserving MOCK provenance & LIVE_LOCKED)
      clock.advanceBy(1000);
      const activateRes = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/strategies/${created.id}/activate`,
        headers,
      });
      expect(activateRes.statusCode).toBe(200);
      const activated = StrategySummarySchema.parse((activateRes.json() as { data: unknown }).data);
      expect(activated.isEnabled).toBe(true);

      const analysisCustomRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/analysis/latest?symbol=BTCUSDT&tf=15m',
        headers,
      });
      expect(analysisCustomRes.statusCode).toBe(200);
      const analysisCustomBody = analysisCustomRes.json() as {
        data: {
          strategyVersionId: string;
          provenance: { isMock: boolean; source: string };
        };
      };
      expect(analysisCustomBody.data.strategyVersionId).toBe(v2Strat.activeVersionId);
      expect(analysisCustomBody.data.provenance.isMock).toBe(true);
      expect(analysisCustomBody.data.provenance.source).toBe('mock-seeded');

      // Deactivating custom strategy cleanly defaults AnalysisService back to smc-ict-baseline v1
      clock.advanceBy(1000);
      const deactivateRes = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/strategies/${created.id}/deactivate`,
        headers,
      });
      expect(deactivateRes.statusCode).toBe(200);
      expect(
        StrategySummarySchema.parse((deactivateRes.json() as { data: unknown }).data).isEnabled,
      ).toBe(false);

      const analysisFallbackRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/analysis/latest?symbol=BTCUSDT&tf=15m',
        headers,
      });
      expect(analysisFallbackRes.statusCode).toBe(200);
      const fallbackBody = analysisFallbackRes.json() as { data: { strategyVersionId: string } };
      expect(fallbackBody.data.strategyVersionId).toBe(BASELINE_STRATEGY_VERSION_ID);

      // 9. Archive custom strategy via DELETE & verify 403 LIVE_LOCKED + valid audit hash chain
      clock.advanceBy(1000);
      const archiveRes = await handle.app.inject({
        method: 'DELETE',
        url: `/api/v1/strategies/${created.id}`,
        headers,
      });
      expect(archiveRes.statusCode).toBe(200);
      expect(
        StrategySummarySchema.parse((archiveRes.json() as { data: unknown }).data).isArchived,
      ).toBe(true);

      const liveLockRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/live/account',
        headers,
      });
      expect(liveLockRes.statusCode).toBe(403);
      expect((liveLockRes.json() as { error: { code: string } }).error.code).toBe('LIVE_LOCKED');

      const auditVerifyRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/audit/verify',
        headers,
      });
      expect(auditVerifyRes.statusCode).toBe(200);
      expect((auditVerifyRes.json() as { data: { valid: boolean } }).data.valid).toBe(true);
    } finally {
      await handle.close();
    }
  });

  it('enforces Hard Validation Gate, 422 rejection, 503 unavailability, 10/min rate limit, and never auto-saves on POST /api/v1/strategies/translate', async () => {
    const clock = new VirtualClock(baseNowUtcMs);
    let llmMode: 'valid' | 'malicious_ast' | 'unavailable' = 'valid';

    const fetchFn: AiFetchFn = async () => {
      if (llmMode === 'unavailable') {
        return new Response('Service unavailable', { status: 503 });
      }
      if (llmMode === 'malicious_ast') {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        draftParams: {},
                        draftRuleAst: {
                          dslVersion: 1,
                          kind: 'strategy_rule_ast',
                          root: { op: 'EVAL', rules: [] },
                          confluenceRules: [],
                          invalidation: {
                            mode: 'POI_DISTAL',
                            atrBufferMultiple: 0.1,
                            requireCloseInvalidation: true,
                          },
                          risk: {
                            minRrRatio: 2,
                            maxRiskPerTradePct: 1,
                            allowedDirections: ['LONG'],
                            allowedTimeframes: ['15m'],
                          },
                        },
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        );
      }

      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      draftName: 'Translated Long Setup',
                      draftDescription: 'Long after HTF bias alignment and FVG overlap',
                      draftParams: { swingLookback: 5 },
                      draftRuleAst: VALID_CUSTOM_AST,
                      assumptions: ['Defaulted risk per trade to 1.0%'],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    };

    const handle = await createBackendApp({
      dbPath: ':memory:',
      clock,
      scenario: 'liquidity_sweep',
      configOverrides: {
        nodeEnv: 'test',
        host: '127.0.0.1',
        port: 8787,
        providersConfigured: {
          binancePublic: false,
          gemini: true,
          ollama: false,
          mt5Sidecar: false,
          telegram: false,
        },
      },
      aiOptions: {
        geminiApiKey: ['AIza', 'FakeGeminiKeyForTests0000000000000000'].join(''),
        fetchFn,
        circuitBreaker: { failureThreshold: 5, failureWindowMs: 120_000, cooldownMs: 60_000 },
      },
    });

    try {
      const headers = { host: '127.0.0.1:8787', origin: 'http://127.0.0.1:8787' };

      // 1. Valid translation -> 200, Cache-Control: no-store, never auto-saves
      const validRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/strategies/translate',
        headers,
        payload: {
          description:
            'Take long trades when 4h bias is aligned and price overlaps an unmitigated FVG.',
        },
      });
      expect(validRes.statusCode).toBe(200);
      expect(validRes.headers['cache-control']).toBe('no-store');
      const validBody = TranslateStrategyResultSchema.parse(
        (validRes.json() as { data: unknown }).data,
      );
      expect(validBody.status).toBe('VALID');
      expect(validBody.reverseTranslationPlainEnglish).toContain('Entry Gate:');

      // Never auto-saved: still only baseline strategy in DB
      const listAfter = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/strategies',
        headers,
      });
      expect((listAfter.json() as { data: unknown[] }).data).toHaveLength(1);

      // 2. Malicious/invalid AST from LLM -> 422 VALIDATION_ERROR, never returns unvalidated AST
      llmMode = 'malicious_ast';
      const rejectedRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/strategies/translate',
        headers,
        payload: {
          description: 'Take long trades with custom operator.',
        },
      });
      expect(rejectedRes.statusCode).toBe(422);
      const rejectedJson = rejectedRes.json() as {
        ok: boolean;
        error: { code: string; details?: { issues?: unknown[]; status?: string } };
      };
      expect(rejectedJson.ok).toBe(false);
      expect(rejectedJson.error.code).toBe('VALIDATION_ERROR');
      expect(rejectedJson.error.details?.status).toBe('REJECTED');
      expect((rejectedJson.error.details?.issues ?? []).length).toBeGreaterThan(0);

      // 3. Provider unavailable -> 503 AI_UNAVAILABLE
      llmMode = 'unavailable';
      const unavailRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/strategies/translate',
        headers,
        payload: {
          description: 'Take long trades during NY AM killzone.',
        },
      });
      expect(unavailRes.statusCode).toBe(503);
      expect((unavailRes.json() as { error: { code: string } }).error.code).toBe('AI_UNAVAILABLE');

      // 4. Rate limit (10 req / min) -> already made 3 requests; next 7 pass, 11th returns 429
      llmMode = 'valid';
      for (let i = 0; i < 7; i += 1) {
        const res = await handle.app.inject({
          method: 'POST',
          url: '/api/v1/strategies/translate',
          headers,
          payload: { description: 'Take long trades during London Open killzone.' },
        });
        expect(res.statusCode).toBe(200);
      }

      const rateLimitedRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/strategies/translate',
        headers,
        payload: { description: 'Take long trades during London Open killzone.' },
      });
      expect(rateLimitedRes.statusCode).toBe(429);
      expect(rateLimitedRes.headers['retry-after']).toBeDefined();
      expect((rateLimitedRes.json() as { error: { code: string } }).error.code).toBe(
        'RATE_LIMITED',
      );

      // StrategyTranslated audit events recorded
      const auditRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/audit?eventType=StrategyTranslated',
        headers,
      });
      expect((auditRes.json() as { data: { items: unknown[] } }).data.items.length).toBe(10);
    } finally {
      await handle.close();
    }
  });
});
