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

function buildCandleFixture(symbol: string) {
  const start = Date.UTC(2026, 2, 9, 6, 0, 0);
  const step = 15 * 60_000;
  const base = symbol === 'XAUUSD' ? 2654 : 94100;
  return Array.from({ length: 24 }, (_, idx) => ({
    openTimeUtcMs: start + idx * step,
    closeTimeUtcMs: start + (idx + 1) * step,
    open: (base + idx * 10).toFixed(2),
    high: (base + idx * 10 + 22).toFixed(2),
    low: (base + idx * 10 - 8).toFixed(2),
    close: (base + idx * 10 + 14).toFixed(2),
    volume: '140.0000',
    isClosed: idx < 23,
  }));
}

function makeSignalFixture() {
  const confirmedAt = Date.UTC(2026, 2, 9, 13, 45, 0);
  return {
    id: '01J00000000000000000000401',
    provider: 'mock-seeded',
    provenance: {
      source: 'mock-seeded',
      isMock: true,
      feedState: 'HEALTHY' as const,
      asOfUtcMs: confirmedAt,
    },
    symbol: 'BTCUSDT',
    tf: '15m' as const,
    candleOpenUtcMs: confirmedAt - 900_000,
    strategyVersionId: '01J00000000000000000000001',
    direction: 'LONG' as const,
    grade: 'A+' as const,
    evidence: {
      poiId: 'poi_01J00000000000000000000401',
      poiKind: 'OB' as const,
      poiHighPrice: '94320.00',
      poiLowPrice: '94180.00',
      checklist: [
        {
          ruleKey: 'HTF_BIAS_ALIGNED' as const,
          gateType: 'MANDATORY' as const,
          passed: true,
          reason: 'Aligned with 1D/4h BULLISH bias',
          evidenceRefIds: ['bos_4h_1'],
        },
        {
          ruleKey: 'LIQUIDITY_SWEEP' as const,
          gateType: 'CONFLUENCE' as const,
          passed: true,
          reason: 'Swept PDL prior to displacement',
          evidenceRefIds: ['sweep_pdl_1'],
        },
        {
          ruleKey: 'DISPLACEMENT_STRUCTURE' as const,
          gateType: 'CONFLUENCE' as const,
          passed: true,
          reason: '1.9x ATR displacement + BOS',
          evidenceRefIds: ['bos_15m_1'],
        },
        {
          ruleKey: 'UNMITIGATED_POI' as const,
          gateType: 'MANDATORY' as const,
          passed: true,
          reason: 'Active unmitigated Bull OB POI',
          evidenceRefIds: ['ob_bull_1'],
        },
        {
          ruleKey: 'ACTIVE_KILLZONE' as const,
          gateType: 'CONFLUENCE' as const,
          passed: true,
          reason: 'Inside NY AM Killzone (EDT)',
          evidenceRefIds: ['kz_ny_am'],
        },
        {
          ruleKey: 'MIN_RR_SATISFIED' as const,
          gateType: 'MANDATORY' as const,
          passed: true,
          reason: 'R:R 3.00 >= 2.00',
          evidenceRefIds: ['ob_bull_1'],
        },
      ],
      passedRulesCount: 6,
      mandatoryPassed: true,
      mtfConfluence: {
        htfBias: {
          overallBias: 'BULLISH' as const,
          byTimeframe: {
            '1D': 'BULLISH' as const,
            '4h': 'BULLISH' as const,
            '1h': 'NEUTRAL' as const,
          },
          confirmedCount: 2,
        },
        ltfBias: 'BULLISH' as const,
        alignment: 'ALIGNED_BULLISH' as const,
        alignedTimeframes: ['1D' as const, '4h' as const],
        conflictingTimeframes: [],
        htfStructureCount: 4,
        htfPoiCount: 2,
        confluenceScore: 88,
      },
      invalidationRule: 'Setup invalid if 15m candle body closes below 94150.00',
      explanationMode: 'DETERMINISTIC_ONLY' as const,
      status: 'PENDING_ENTRY' as const,
      outcome: null,
      anchorTimeUtc: confirmedAt - 1_800_000,
      confirmedAtUtc: confirmedAt,
      activatedAtUtc: null,
      completedAtUtc: null,
      invalidatedAtUtc: null,
      expiredAtUtc: null,
      activeKillzones: ['NY_AM'],
    },
    invalidationPrice: '94150.00',
    entryPrice: '94320.00',
    slPrice: '94150.00',
    tp1Price: '94830.00',
    tp2Price: '95000.00',
    rrRatio: 3.0,
    inputHash: 'd'.repeat(64),
    explanationMode: 'DETERMINISTIC_ONLY' as const,
    aiRationale: null,
    aiProvider: null,
    aiGeneratedUtcMs: null,
    createdUtcMs: confirmedAt,
  };
}

test.describe('LIQORA Slice 4B AI Narrative UI, Provenance Badges & WCAG 2.2 AA', () => {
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
  });

  test('live backend: degrades honestly to DETERMINISTIC ONLY with non-collapsible caveat and accessible E-Stop', async ({
    page,
  }, testInfo) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        errors.push(`console.error: ${msg.text()}`);
      }
    });

    const isMobile = testInfo.project.name.includes('mobile');
    await page.goto('/');

    if (!isMobile) {
      await expect(page.getByTestId('ai-analysis-panel')).toBeVisible();
      await expect(page.getByTestId('ai-provider-badge')).toHaveText('DETERMINISTIC ONLY');
      await expect(page.getByTestId('ai-caveat-footer')).toContainText(
        'Analysis only — not financial advice. No outcome is guaranteed.',
      );
      await expect(page.getByTestId('estop-button')).toBeVisible();
    } else {
      const sheet = page.getByTestId('mobile-bottom-sheet');
      await expect(sheet).toBeVisible();
      await expect(page.getByTestId('mobile-sheet-peek-ai-badge')).toHaveText('DETERMINISTIC ONLY');
      await page.getByTestId('mobile-sheet-toggle-btn').click();
      await expect(sheet.getByTestId('ai-provider-badge')).toHaveText('DETERMINISTIC ONLY');
      await expect(sheet.getByTestId('ai-caveat-footer')).toBeVisible();
      await expect(page.getByTestId('mobile-estop-button')).toBeVisible();
    }

    await assertZeroAxeViolations(page, `${isMobile ? 'mobile' : 'desktop'}-live-ai-degraded`);
    expect(errors).toEqual([]);
  });
});

test.describe('LIQORA Slice 4B AI Narrative UI (Mocked Provider Chain & WCAG 2.2 AA)', () => {
  test.use({ serviceWorkers: 'block' });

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
  });

  test('renders GEMINI, CACHED, OLLAMA LOCAL, and DETERMINISTIC ONLY narratives across AnalysisPanel, SignalDetailsScreen, BottomSheet, and Dark/Light/Color-Blind themes', async ({
    page,
  }, testInfo) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        errors.push(`console.error: ${msg.text()}`);
      }
    });

    const isMobile = testInfo.project.name.includes('mobile');
    const nowUtcMs = Date.UTC(2026, 2, 9, 13, 45, 0);
    const signal = makeSignalFixture();
    const candles = buildCandleFixture('BTCUSDT');
    const lastClose = candles.at(-1)!.closeTimeUtcMs;
    const feeds = {
      BTCUSDT: { source: 'mock-seeded', isMock: true, feedState: 'HEALTHY', asOfUtcMs: nowUtcMs },
    };

    let uiSettings = {
      theme: 'dark',
      colorBlindMode: false,
      timezone: 'America/New_York',
      privacyMask: false,
      zenModeDefault: false,
    };

    let explainCallCount = 0;

    await page.routeWebSocket('/ws', (ws) => {
      ws.onMessage(() => {});
    });

    await page.route('**/api/v1/**', async (route) => {
      const url = new URL(route.request().url());
      const pathname = url.pathname;

      if (pathname === '/api/v1/system/status') {
        return route.fulfill({
          json: envelope({
            mode: 'SIGNAL',
            liveTradingEnabled: false,
            autoTradingGate: false,
            emergencyStop: { engaged: false, closeOpenPositionsOnStop: false },
            watchdog: { status: 'OK', storageIntegrity: 'OK', aiStatus: 'GEMINI_READY' },
            feeds,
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
              ui: uiSettings,
              risk_limits: {
                maxRiskPerTradePct: 1,
                maxConcurrentOpenRiskPct: 2.5,
                maxDailyLossPct: 3,
                maxWeeklyLossPct: 6,
                maxConcurrentOpenPositions: 3,
                minRiskRewardRatio: 2,
                maxDailyTrades: 5,
                tiltConsecutiveLosses: 3,
              },
              alerts: {
                inAppToasts: true,
                audioChime: true,
                browserNotifications: false,
                telegramEnabled: false,
                minGradeForAlert: 'A',
              },
              ai_config: {
                primaryProvider: 'gemini',
                fallbackProvider: 'ollama',
                requestTimeoutMs: 15000,
                dailyCallCap: 200,
              },
              security_lan: {
                sessionIdleMinutes: 720,
                sessionMaxDays: 7,
                closeOpenPositionsOnStop: false,
              },
            },
            providers: {
              gemini: {
                configured: true,
                permissionScope: 'narrative-explanation-only',
                lastVerifiedUtcMs: nowUtcMs,
              },
              ollama: {
                configured: true,
                permissionScope: 'local-read-only',
                lastVerifiedUtcMs: nowUtcMs,
              },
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

      if (pathname === '/api/v1/settings/ui' && route.request().method() === 'PUT') {
        uiSettings = route.request().postDataJSON() as typeof uiSettings;
        return route.fulfill({
          json: envelope({
            key: 'ui',
            schemaVersion: 1,
            value: uiSettings,
            updatedUtcMs: nowUtcMs,
          }),
        });
      }

      if (pathname === '/api/v1/watchlist') {
        return route.fulfill({
          json: envelope([
            {
              symbol: 'BTCUSDT',
              assetClass: 'CRYPTO',
              lastPrice: '94320.00',
              change24hPct: 1.2,
              provenance: feeds.BTCUSDT,
              readyTimeframes: ['15m', '1h', '4h', '1D'],
            },
          ]),
        });
      }

      if (pathname === '/api/v1/market/candles') {
        return route.fulfill({
          json: envelope({ symbol: 'BTCUSDT', tf: '15m', provenance: feeds.BTCUSDT, candles }),
        });
      }

      if (pathname === '/api/v1/analysis/latest') {
        return route.fulfill({
          json: envelope({
            symbol: 'BTCUSDT',
            tf: '15m',
            provenance: feeds.BTCUSDT,
            strategyVersionId: '01J00000000000000000000001',
            evaluationNowUtc: lastClose,
            inputHash: signal.inputHash,
            explanationMode: 'DETERMINISTIC_ONLY',
            atrLatest: '42.00',
            ltfBias: 'BULLISH',
            mtfConfluence: signal.evidence.mtfConfluence,
            overlays: [],
            activeSignal: signal,
            grades: ['A+'],
            referenceLevels: [],
          }),
        });
      }

      if (pathname === `/api/v1/signals/${signal.id}/explain`) {
        explainCallCount += 1;
        const step = explainCallCount;
        const provider =
          step === 1 || step === 2 ? 'gemini' : step === 3 ? 'ollama' : 'deterministic-only';
        const isDegraded = provider === 'deterministic-only';
        return route.fulfill({
          json: envelope({
            signalId: signal.id,
            promptVersion: 'setup-explain-v1',
            inputHash: signal.inputHash,
            explanationMode: isDegraded ? 'DETERMINISTIC_ONLY' : 'AI_ENRICHED',
            provider,
            model:
              provider === 'gemini'
                ? 'gemini-2.5-flash'
                : provider === 'ollama'
                  ? 'qwen2.5:7b'
                  : 'deterministic-engine',
            cached: step === 2,
            generatedUtcMs: nowUtcMs + step * 1000,
            latencyMs: isDegraded ? 4 : 95,
            degradedReason: isDegraded ? 'gemini circuit breaker OPEN; ollama ECONNREFUSED' : null,
            explanation: {
              rationale:
                provider === 'gemini'
                  ? 'Gemini narrative: Bullish 1D/4h alignment with swept PDL and unmitigated OB POI.'
                  : provider === 'ollama'
                    ? 'Ollama local narrative: Bullish HTF alignment confirms OB entry inside NY AM.'
                    : 'Deterministic SMC summary: LONG setup graded A+ with 6/6 rules confirmed.',
              invalidationSummary: 'Setup invalidates if a 15m candle body closes below 94150.00.',
              riskRewardSummary: 'Entry 94320.00, SL 94150.00, TP1 94830.00 (R:R 3.00).',
              qualifiedConfidence: {
                level: 'HIGH',
                evidenceBasis:
                  '6/6 deterministic rules confirmed with ALIGNED_BULLISH MTF confluence.',
              },
              evidenceChecklist: [
                'HTF_BIAS_ALIGNED: Aligned with 1D/4h BULLISH bias',
                'UNMITIGATED_POI: Active unmitigated Bull OB POI',
              ],
              caveat:
                'Analysis only — not financial advice. No outcome is guaranteed. Verify independently before acting.',
              groundedLevels: {
                direction: signal.direction,
                grade: signal.grade,
                entryPrice: signal.entryPrice,
                slPrice: signal.slPrice,
                tp1Price: signal.tp1Price,
                tp2Price: signal.tp2Price,
                invalidationPrice: signal.invalidationPrice,
                rrRatio: signal.rrRatio,
              },
            },
          }),
        });
      }

      if (pathname === `/api/v1/signals/${signal.id}`) {
        return route.fulfill({ json: envelope(signal) });
      }

      if (pathname === '/api/v1/signals') {
        return route.fulfill({
          json: envelope({ items: [signal], provenance: feeds.BTCUSDT }),
        });
      }

      return route.fulfill({ json: envelope({}) });
    });

    await page.goto('/');

    if (!isMobile) {
      // 1. Auto-loaded GEMINI narrative in AnalysisPanel
      const panel = page.getByTestId('ai-analysis-panel');
      await expect(panel.getByTestId('ai-provider-badge')).toHaveText('GEMINI');
      await expect(panel.getByTestId('ai-rationale-text')).toContainText('Gemini narrative');
      await expect(panel.getByTestId('ai-qualified-confidence')).toContainText(
        'Model estimate: High',
      );
      await expect(page.getByTestId('ai-caveat-footer')).toBeVisible();

      // 2. Refresh AI -> CACHED GEMINI badge
      await panel.getByTestId('explain-setup-btn').click();
      await expect(panel.getByTestId('ai-cache-badge')).toHaveText('CACHED');

      // 3. Refresh AI -> OLLAMA LOCAL failover
      await panel.getByTestId('explain-setup-btn').click();
      await expect(panel.getByTestId('ai-provider-badge')).toHaveText('OLLAMA LOCAL');
      await expect(panel.getByTestId('ai-rationale-text')).toContainText('Ollama local narrative');

      // 4. Refresh AI -> DETERMINISTIC ONLY graceful degradation
      await panel.getByTestId('explain-setup-btn').click();
      await expect(panel.getByTestId('ai-provider-badge')).toHaveText('DETERMINISTIC ONLY');
      await expect(panel.getByTestId('ai-degraded-notice')).toContainText(
        'AI explanation unavailable — deterministic analysis only',
      );
      await expect(page.getByTestId('estop-button')).toBeVisible();

      // WCAG 2.2 AA across Dark, Light, and Color-Blind themes on Chart + Signal Details
      await assertZeroAxeViolations(page, 'desktop-ai-dark');

      await page.getByTestId('nav-rail-signals').click();
      await expect(page.getByTestId('signal-details-screen')).toBeVisible();
      await expect(page.getByTestId('signals-caveat-footer')).toBeVisible();
      await assertZeroAxeViolations(page, 'desktop-signals-ai-dark');

      await page.keyboard.press('Control+k');
      await page.getByTestId('command-palette-input').fill('Switch Theme');
      await page.getByTestId('palette-item-theme-toggle').click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      await assertZeroAxeViolations(page, 'desktop-signals-ai-light');

      await page.keyboard.press('Control+k');
      await page.getByTestId('command-palette-input').fill('Color-Blind');
      await page.getByTestId('palette-item-color-blind-toggle').click();
      await expect(page.locator('html')).toHaveAttribute('data-color-blind', 'true');
      await assertZeroAxeViolations(page, 'desktop-signals-ai-light-colorblind');
    } else {
      const sheet = page.getByTestId('mobile-bottom-sheet');
      await expect(page.getByTestId('mobile-sheet-peek-ai-badge')).toHaveText('GEMINI');
      await page.getByTestId('mobile-sheet-toggle-btn').click();
      await expect(sheet).toHaveAttribute('data-snap', 'half');
      await expect(sheet.getByTestId('ai-provider-badge')).toHaveText('GEMINI');
      await expect(sheet.getByTestId('ai-rationale-text')).toContainText('Gemini narrative');
      await expect(sheet.getByTestId('ai-caveat-footer')).toBeVisible();

      // Refresh in mobile BottomSheet -> CACHED -> OLLAMA LOCAL -> DETERMINISTIC ONLY
      await sheet.getByTestId('explain-setup-btn').click();
      await expect(sheet.getByTestId('ai-cache-badge')).toHaveText('CACHED');
      await sheet.getByTestId('explain-setup-btn').click();
      await expect(sheet.getByTestId('ai-provider-badge')).toHaveText('OLLAMA LOCAL');
      await sheet.getByTestId('explain-setup-btn').click();
      await expect(sheet.getByTestId('ai-provider-badge')).toHaveText('DETERMINISTIC ONLY');
      await expect(page.getByTestId('mobile-estop-button')).toBeVisible();

      await assertZeroAxeViolations(page, 'mobile-sheet-ai-dark');
    }

    expect(errors).toEqual([]);
  });
});
