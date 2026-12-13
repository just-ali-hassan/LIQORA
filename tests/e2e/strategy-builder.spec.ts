import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

async function assertZeroAxeViolations(page: Page, label: string) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(results.violations, `WCAG 2.2 AA violations in ${label}`).toEqual([]);
}

function envelope(data: unknown) {
  return {
    ok: true,
    data,
    meta: {
      requestId: 'req_01JEZ9W8R0A7V5T4Q3N2M1K0J9',
      serverTimeUtcMs: Date.UTC(2026, 2, 9, 14, 0, 0),
    },
  };
}

test.describe('LIQORA Slice 5C Strategy Builder E2E (Live Backend & WCAG 2.2 AA)', () => {
  test.beforeEach(async ({ page }) => {
    await page.request.put('/api/v1/settings/ui', {
      data: {
        theme: 'dark',
        colorBlindMode: false,
        timezone: 'America/New_York',
        privacyMask: false,
        zenModeDefault: false,
      },
    });
    const listRes = await page.request.get('/api/v1/strategies');
    if (listRes.ok()) {
      const body = (await listRes.json()) as {
        data?: Array<{ id: string; isDefault: boolean; isEnabled: boolean }>;
      };
      const items = body.data ?? [];
      const baseline = items.find((s) => s.isDefault);
      if (baseline && !baseline.isEnabled) {
        await page.request.post(`/api/v1/strategies/${baseline.id}/activate`, { data: {} });
      }
      for (const s of items) {
        if (!s.isDefault) {
          await page.request.delete(`/api/v1/strategies/${s.id}`);
        }
      }
    }
  });

  test('supports cloning protected baseline, AST validation, saving immutable v2, rejecting invalid AST, degraded NL fallback, activation across workspace, and Dark/Light/Color-Blind WCAG 2.2 AA', async ({
    page,
  }, testInfo) => {
    const errors: string[] = [];
    let allowExpected503 = false;
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        if (allowExpected503 && msg.text().includes('status of 503')) {
          return;
        }
        errors.push(`console.error: ${msg.text()}`);
      }
    });

    const isMobile = testInfo.project.name.includes('mobile');
    await page.goto('/');

    if (!isMobile) {
      await page.getByTestId('nav-rail-strategy').click();
    } else {
      await page.getByTestId('mobile-tab-more').click();
      await page.getByTestId('mobile-more-strategy').click();
    }

    await expect(page.getByTestId('strategy-builder-screen')).toBeVisible();
    await expect(page.getByTestId('strategy-phase-badge')).toHaveText('Phase 5');

    // Built-in baseline is protected and initially active
    await expect(page.getByTestId('strategy-card-smc-ict-baseline')).toBeVisible();
    await expect(page.getByTestId('strategy-protected-badge-smc-ict-baseline')).toHaveText(
      'Protected',
    );
    await expect(page.getByTestId('strategy-status-badge-smc-ict-baseline')).toHaveText('ACTIVE');
    await expect(page.getByTestId('strategy-edit-smc-ict-baseline')).toHaveCount(0);
    await expect(page.getByTestId('strategy-archive-smc-ict-baseline')).toHaveCount(0);

    await assertZeroAxeViolations(page, `${isMobile ? 'mobile' : 'desktop'}-dark-strategy-builder`);

    // Clone baseline -> disabled custom strategy
    const initialCount = await page.locator('[data-testid^="strategy-card-"]').count();
    await page.getByTestId('strategy-clone-smc-ict-baseline').click();
    await expect(page.locator('[data-testid^="strategy-card-"]')).toHaveCount(initialCount + 1);
    const clonedCard = page
      .locator(
        '[data-testid^="strategy-card-"]:not([data-testid="strategy-card-smc-ict-baseline"])',
      )
      .last();
    await expect(clonedCard).toBeVisible();
    const clonedSlug = (await clonedCard.getAttribute('data-testid'))!.replace(
      'strategy-card-',
      '',
    );
    await expect(page.getByTestId(`strategy-status-badge-${clonedSlug}`)).toHaveText('DISABLED');

    // Edit parameter & dry-run validate
    await page.getByTestId('param-swing-lookback').fill('6');
    await page.getByTestId('validate-draft-btn').click();
    await expect(page.getByTestId('strategy-validation-ok')).toBeVisible();
    await expect(page.getByTestId('validation-reverse-translation')).toContainText('Entry Gate:');

    // Save immutable v2
    await page.getByTestId('save-new-version-btn').click();
    await expect(page.getByTestId('version-item-v2')).toBeVisible();
    await expect(page.getByTestId(`strategy-status-badge-${clonedSlug}`)).toHaveText('DISABLED');

    // Invalid AST surfaces path-level validation errors without saving
    await page.getByTestId('ast-mode-json-btn').click();
    await page.getByTestId('ast-json-textarea').fill(
      JSON.stringify({
        dslVersion: 1,
        kind: 'strategy_rule_ast',
        root: { op: 'XOR', rules: [] },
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
      }),
    );
    await page.getByTestId('validate-draft-btn').click();
    await expect(page.getByTestId('strategy-validation-errors')).toBeVisible();
    await expect(page.getByTestId('validation-issue-0')).toBeVisible();
    await expect(page.getByTestId('version-item-v3')).toHaveCount(0);

    // Unconfigured NL-to-AST degrades cleanly (503) without crashing
    allowExpected503 = true;
    await page
      .getByTestId('nl-translate-input')
      .fill('Take long trades on 15m when 4h bias aligns and price overlaps FVG.');
    await page.getByTestId('nl-translate-btn').click();
    await expect(page.getByTestId('nl-translate-error')).toContainText(
      'AI Translation Unavailable',
    );
    allowExpected503 = false;

    // Activate cloned strategy v2 and verify reflection in Chart Workspace + Signal Details
    await page.getByTestId(`strategy-toggle-active-${clonedSlug}`).click();
    await expect(page.getByTestId(`strategy-status-badge-${clonedSlug}`)).toHaveText('ACTIVE');

    if (!isMobile) {
      await page.getByTestId('nav-rail-chart').click();
      await expect(page.getByTestId('chart-active-strategy-badge')).toContainText('v2');
      await expect(page.getByTestId('analysis-active-strategy')).toContainText('v2');

      await page.getByTestId('nav-rail-signals').click();
      await expect(page.getByTestId('signal-details-screen')).toBeVisible();
      await expect(page.getByTestId('signals-active-strategy-badge')).toContainText('v2');

      // Verify Light + Color-Blind WCAG 2.2 AA on Strategy Builder
      await page.getByTestId('nav-rail-settings').click();
      await page.getByTestId('theme-light-btn').click();
      await page.getByTestId('color-blind-toggle').click();
      await page.getByTestId('nav-rail-strategy').click();
      await assertZeroAxeViolations(page, 'desktop-light-colorblind-strategy-builder');
      // Restore baseline active & dark theme cleanly for subsequent tests
      await page.getByTestId(`strategy-toggle-active-${clonedSlug}`).click();
      await page.getByTestId('strategy-toggle-active-smc-ict-baseline').click();
      await page.getByTestId(`strategy-archive-${clonedSlug}`).click();
      await page.getByTestId('nav-rail-settings').click();
      await page.getByTestId('theme-dark-btn').click();
      await page.getByTestId('color-blind-toggle').click();
    } else {
      await page.getByTestId('mobile-tab-chart').click();
      await page.getByTestId('mobile-sheet-toggle-btn').click();
      await expect(
        page.getByTestId('mobile-bottom-sheet').getByTestId('analysis-active-strategy'),
      ).toContainText('v2');
      await page.getByTestId('mobile-sheet-toggle-btn').click();
      await page.getByTestId('mobile-tab-more').click();
      await page.getByTestId('mobile-more-strategy').click();
      await page.getByTestId(`strategy-toggle-active-${clonedSlug}`).click();
      await page.getByTestId('strategy-toggle-active-smc-ict-baseline').click();
      await page.getByTestId(`strategy-archive-${clonedSlug}`).click();
    }

    // Ensure uppercase LIVE never renders on MOCK data
    const bodyText = await page.locator('body').innerText();
    expect(bodyText).not.toMatch(/\bLIVE\b/);

    expect(errors).toEqual([]);
  });
});

test.describe('LIQORA Slice 5C NL-to-AST Provider Preview & Rate-Limit E2E (Mocked)', () => {
  test.use({ serviceWorkers: 'block' });

  test('handles GEMINI and OLLAMA LOCAL review-before-apply preview and 429 rate-limit feedback cleanly', async ({
    page,
  }, testInfo) => {
    const errors: string[] = [];
    let allowExpected429 = false;
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        if (allowExpected429 && msg.text().includes('status of 429')) {
          return;
        }
        errors.push(`console.error: ${msg.text()}`);
      }
    });

    const isMobile = testInfo.project.name.includes('mobile');
    const nowUtcMs = Date.UTC(2026, 2, 9, 14, 0, 0);
    let translateAttempt = 0;

    await page.routeWebSocket('/ws', (ws) => {
      ws.onMessage(() => {});
    });

    await page.route('**/api/v1/**', async (route) => {
      const url = new URL(route.request().url());
      const pathname = url.pathname;
      const method = route.request().method();

      if (pathname === '/api/v1/system/status') {
        return route.fulfill({
          json: envelope({
            mode: 'SIGNAL',
            liveTradingEnabled: false,
            autoTradingGate: false,
            emergencyStop: { engaged: false, closeOpenPositionsOnStop: false },
            watchdog: { status: 'OK', storageIntegrity: 'OK', aiStatus: 'GEMINI_READY' },
            feeds: {
              BTCUSDT: {
                source: 'mock-seeded',
                isMock: true,
                feedState: 'HEALTHY',
                asOfUtcMs: nowUtcMs,
              },
            },
            lanModeEnabled: false,
          }),
        });
      }
      if (pathname === '/api/v1/safety/state') {
        const risk = {
          scope: 'PAPER',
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
          updatedUtcMs: nowUtcMs,
        };
        return route.fulfill({
          json: envelope({
            mode: 'SIGNAL',
            liveTradingEnabled: false,
            autoTradingGate: false,
            paper: risk,
            live: { ...risk, scope: 'LIVE' },
          }),
        });
      }
      if (pathname === '/api/v1/settings') {
        return route.fulfill({
          json: envelope({
            settings: {
              ui: {
                theme: 'dark',
                colorBlindMode: false,
                timezone: 'America/New_York',
                privacyMask: false,
                zenModeDefault: false,
              },
              riskLimits: {
                maxRiskPerTradePct: 1,
                maxConcurrentRiskPct: 2.5,
                maxDailyLossPct: 3,
                maxWeeklyLossPct: 6,
                maxConcurrentPositions: 3,
                minRrRatio: 2,
                maxDailyTrades: 5,
              },
              alerts: {
                audioChimeEnabled: true,
                audioVolume: 0.5,
                browserNotificationsEnabled: false,
                telegramEnabled: false,
                minAlertGrade: 'B',
              },
              aiConfig: {
                primaryProvider: 'gemini',
                ollamaFallbackEnabled: true,
                ollamaModel: 'qwen2.5:7b-instruct',
                explainTimeoutMs: 12000,
              },
            },
            providers: {
              gemini: {
                configured: true,
                permissionScope: 'read-only',
                lastVerifiedUtcMs: nowUtcMs,
              },
              ollama: { configured: true, permissionScope: 'local', lastVerifiedUtcMs: nowUtcMs },
              binancePublic: {
                configured: false,
                permissionScope: 'none',
                lastVerifiedUtcMs: null,
              },
              exnessMt5: {
                configured: false,
                permissionScope: 'disabled',
                lastVerifiedUtcMs: null,
              },
              telegram: { configured: false, permissionScope: 'none', lastVerifiedUtcMs: null },
            },
          }),
        });
      }
      if (pathname === '/api/v1/watchlist') {
        return route.fulfill({ json: envelope([]) });
      }
      if (pathname === '/api/v1/market/candles') {
        return route.fulfill({
          json: envelope({
            symbol: 'BTCUSDT',
            tf: '15m',
            provenance: {
              source: 'mock-seeded',
              isMock: true,
              feedState: 'HEALTHY',
              asOfUtcMs: nowUtcMs,
            },
            candles: [],
          }),
        });
      }
      if (pathname === '/api/v1/analysis/latest') {
        return route.fulfill({
          json: envelope({
            symbol: 'BTCUSDT',
            tf: '15m',
            provenance: {
              source: 'mock-seeded',
              isMock: true,
              feedState: 'HEALTHY',
              asOfUtcMs: nowUtcMs,
            },
            strategyVersionId: '01J00000000000000000000001',
            evaluationNowUtc: nowUtcMs,
            inputHash: 'a'.repeat(64),
            explanationMode: 'DETERMINISTIC_ONLY',
            atrLatest: null,
            ltfBias: 'NEUTRAL',
            mtfConfluence: {
              htfBias: {
                overallBias: 'NEUTRAL',
                byTimeframe: { '1D': 'NEUTRAL', '4h': 'NEUTRAL', '1h': 'NEUTRAL' },
                confirmedCount: 0,
              },
              ltfBias: 'NEUTRAL',
              alignment: 'NEUTRAL',
              alignedTimeframes: [],
              conflictingTimeframes: [],
              htfStructureCount: 0,
              htfPoiCount: 0,
              confluenceScore: 0,
            },
            overlays: [],
            activeSignal: null,
            grades: [],
            referenceLevels: [],
          }),
        });
      }
      if (pathname === '/api/v1/strategies' && method === 'GET') {
        return route.fulfill({ json: envelope([]) });
      }
      if (pathname === '/api/v1/strategies/translate' && method === 'POST') {
        translateAttempt += 1;
        if (translateAttempt === 3) {
          return route.fulfill({
            status: 429,
            headers: { 'Retry-After': '30' },
            json: {
              ok: false,
              error: {
                code: 'RATE_LIMITED',
                message: 'AI strategy translation rate limit exceeded (10 requests/min).',
                details: { retryAfterSec: 30 },
                requestId: 'req_429',
              },
            },
          });
        }

        const provider = translateAttempt === 1 ? 'gemini' : 'ollama';
        const model = translateAttempt === 1 ? 'gemini-2.5-flash' : 'qwen2.5:7b-instruct';
        return route.fulfill({
          json: envelope({
            status: 'VALID',
            promptVersion: 'rule-translate-v1',
            provider,
            model,
            generatedUtcMs: nowUtcMs,
            latencyMs: 95,
            degradedReason: null,
            draftName: provider === 'gemini' ? 'Gemini Sweep FVG' : 'Ollama NY Killzone',
            draftDescription: 'Owner reviewed draft AST.',
            draftParams: {
              swingLookback: 5,
              atrPeriod: 14,
              bosBreak: 'body_close',
              chochBreak: 'body_close',
              minDisplacementBodyAtr: 1.5,
              minDisplacementBodyRatio: 0.65,
              minFvgAtrMultiple: 0.25,
              fvgMitigation: '50_pct_ce',
              obSelection: 'last_opposite_candle_before_displacement',
              liquidityEqualToleranceAtr: 0.1,
              maxActiveZonesPerType: 10,
              maxSetupAgeBars: 16,
            },
            draftRuleAst: {
              dslVersion: 1,
              kind: 'strategy_rule_ast',
              root: {
                op: 'ALL',
                rules: [
                  { predicate: 'htf_bias', tf: '4h', equals: 'ALIGNED' },
                  { predicate: 'rr_ratio', operator: '>=', value: 2.5 },
                ],
              },
              confluenceRules: [],
              invalidation: {
                mode: 'POI_DISTAL',
                atrBufferMultiple: 0.1,
                requireCloseInvalidation: true,
              },
              risk: {
                minRrRatio: 2.5,
                maxRiskPerTradePct: 1.0,
                allowedDirections: ['LONG'],
                allowedTimeframes: ['15m'],
              },
            },
            strategyHash: 'a'.repeat(64),
            reverseTranslationPlainEnglish:
              'Entry Gate: (4h HTF bias equals ALIGNED AND R:R >= 2.5). Risk Bounds: min R:R 2.5.',
            validationIssues: [],
            assumptions: ['Defaulted maxRiskPerTradePct to 1.0%.'],
            caveat: 'AI-generated strategy draft — verify before saving.',
          }),
        });
      }

      return route.fulfill({ json: envelope({}) });
    });

    await page.goto('/#/strategy');
    await expect(page.getByTestId('strategy-builder-screen')).toBeVisible();

    await page
      .getByTestId('nl-translate-input')
      .fill('Long 15m setups when 4h bias aligns and R:R is at least 2.5.');

    // 1. Gemini preview & Apply to Draft
    await page.getByTestId('nl-translate-btn').click();
    await expect(page.getByTestId('nl-provider-badge')).toHaveText('GEMINI');
    await expect(page.getByTestId('nl-reverse-translation')).toContainText('R:R >= 2.5');
    await page.getByTestId('nl-apply-draft-btn').click();
    await expect(page.getByTestId('draft-name-input')).toHaveValue('Gemini Sweep FVG');

    // 2. Ollama Local preview
    await page.getByTestId('nl-translate-btn').click();
    await expect(page.getByTestId('nl-provider-badge')).toHaveText('OLLAMA LOCAL');
    await assertZeroAxeViolations(
      page,
      `${isMobile ? 'mobile' : 'desktop'}-nl-preview-strategy-builder`,
    );

    // 3. 429 rate-limit handling
    allowExpected429 = true;
    await page.getByTestId('nl-translate-btn').click();
    await expect(page.getByTestId('nl-translate-error')).toContainText('retry in 30s');
    allowExpected429 = false;

    expect(errors).toEqual([]);
  });
});
