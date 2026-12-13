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
  const base = symbol === 'EURUSD' ? 1.0542 : symbol === 'XAUUSD' ? 2654 : 94100;
  const decimals = symbol === 'EURUSD' ? 5 : 2;
  const start = Date.UTC(2026, 2, 9, 6, 0, 0);
  const step = 15 * 60_000;
  return Array.from({ length: 32 }, (_, idx) => {
    const open = (base + idx * 12).toFixed(decimals);
    const close = (base + idx * 12 + (idx % 3 === 0 ? -4 : 18)).toFixed(decimals);
    const high = (base + idx * 12 + 24).toFixed(decimals);
    const low = (base + idx * 12 - 10).toFixed(decimals);
    return {
      openTimeUtcMs: start + idx * step,
      closeTimeUtcMs: start + (idx + 1) * step,
      open,
      high,
      low,
      close,
      volume: '140.0000',
      isClosed: idx < 31,
    };
  });
}

function makeSignalFixture(opts: {
  id: string;
  symbol: string;
  tf: '15m' | '1h' | '4h' | '1D';
  direction: 'LONG' | 'SHORT';
  grade: 'A+' | 'A' | 'B' | 'SKIP';
  rrRatio: number;
  passedRulesCount: number;
  isMock: boolean;
  feedState: 'HEALTHY' | 'STALE' | 'MARKET_CLOSED';
}) {
  const confirmedAt = Date.UTC(2026, 2, 9, 13, 45, 0);
  const prov = {
    source: opts.isMock ? 'mock-seeded' : 'binance-public',
    isMock: opts.isMock,
    feedState: opts.feedState,
    asOfUtcMs: confirmedAt,
  };
  return {
    id: opts.id,
    provider: prov.source,
    provenance: prov,
    symbol: opts.symbol,
    tf: opts.tf,
    candleOpenUtcMs: confirmedAt - 900_000,
    strategyVersionId: '01J00000000000000000000001',
    direction: opts.direction,
    grade: opts.grade,
    evidence: {
      poiId: `poi_${opts.id}`,
      poiKind: 'OB',
      poiHighPrice: '94320.00',
      poiLowPrice: '94180.00',
      checklist: [
        {
          ruleKey: 'HTF_BIAS_ALIGNED',
          gateType: 'MANDATORY',
          passed: opts.grade !== 'SKIP',
          reason:
            opts.grade === 'SKIP'
              ? '1D bearish vs 4h bullish conflict'
              : 'Aligned with 1D/4h BULLISH bias',
          evidenceRefIds: ['bos_4h_1'],
        },
        {
          ruleKey: 'LIQUIDITY_SWEEP',
          gateType: 'CONFLUENCE',
          passed: opts.passedRulesCount >= 5,
          reason: 'Swept PDL liquidity pool prior to displacement',
          evidenceRefIds: ['sweep_pdl_1'],
        },
        {
          ruleKey: 'DISPLACEMENT_STRUCTURE',
          gateType: 'CONFLUENCE',
          passed: true,
          reason: '1.9x ATR displacement + confirmed BOS',
          evidenceRefIds: ['bos_15m_1'],
        },
        {
          ruleKey: 'UNMITIGATED_POI',
          gateType: 'MANDATORY',
          passed: true,
          reason: 'Unmitigated Bull OB POI active',
          evidenceRefIds: ['ob_bull_1'],
        },
        {
          ruleKey: 'ACTIVE_KILLZONE',
          gateType: 'CONFLUENCE',
          passed: opts.passedRulesCount === 6,
          reason:
            opts.passedRulesCount === 6
              ? 'Confirmed inside NY AM Killzone (EDT)'
              : 'Outside NY AM / London Open Killzone',
          evidenceRefIds: opts.passedRulesCount === 6 ? ['kz_ny_am'] : [],
        },
        {
          ruleKey: 'MIN_RR_SATISFIED',
          gateType: 'MANDATORY',
          passed: opts.rrRatio >= 2.0,
          reason: `R:R ${opts.rrRatio.toFixed(2)} ${opts.rrRatio >= 2.0 ? '>=' : '<'} 2.00`,
          evidenceRefIds: ['ob_bull_1'],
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
        htfStructureCount: 4,
        htfPoiCount: 2,
        confluenceScore: 88,
      },
      invalidationRule: 'Setup invalid if 15m candle body closes below 94150.00',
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
    invalidationPrice: '94150.00',
    entryPrice: '94320.00',
    slPrice: '94150.00',
    tp1Price: '94830.00',
    tp2Price: '95000.00',
    rrRatio: opts.rrRatio,
    inputHash: 'a'.repeat(64),
    explanationMode: 'DETERMINISTIC_ONLY',
    aiRationale: null,
    aiProvider: null,
    aiGeneratedUtcMs: null,
    createdUtcMs: confirmedAt,
  };
}

test.describe('LIQORA Slice 3C Deterministic SMC Overlays & Signal Details E2E', () => {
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

  test('live backend: replaces PLACEHOLDER overlays with deterministic SMC structures and opens Signal Details cleanly', async ({
    page,
  }, testInfo) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        errors.push(`console.error: ${msg.text()}`);
      }
    });

    await page.goto('/');
    const isMobile = testInfo.project.name.includes('mobile');

    await expect(page.getByTestId('chart-workspace-slot')).toBeVisible();
    await expect(page.getByTestId('mock-watermark')).toHaveText(/MOCK DATA/);

    if (!isMobile) {
      await expect(page.getByTestId('deterministic-smc-badge')).toHaveText('DETERMINISTIC SMC');
      await expect(page.getByTestId('chart-overlay-summary')).toContainText(
        'visible deterministic overlays',
      );
      await expect(
        page.getByTestId('ai-analysis-panel').getByTestId('ai-provider-badge'),
      ).toHaveText('DETERMINISTIC ONLY');
      await expect(page.getByTestId('ai-analysis-panel')).toContainText('Phase 4');
      await expect(page.getByTestId('estop-button')).toBeVisible();
    } else {
      await expect(page.getByTestId('mobile-estop-button')).toBeVisible();
      await expect(page.getByTestId('mobile-sheet-peek-summary')).toBeVisible();
    }

    // Zero PLACEHOLDER strings in rendered UI
    expect(await page.locator('body').innerText()).not.toContain('PLACEHOLDER');

    // Navigate to Signal Details
    if (isMobile) {
      await page.getByTestId('mobile-tab-signals').click();
    } else {
      await page.getByTestId('nav-rail-signals').click();
    }
    await expect(page.getByTestId('signal-details-screen')).toBeVisible();
    await expect(page.getByTestId('signals-phase-badge')).toHaveText('Phase 3');
    await expect(page.getByTestId('signals-caveat-footer')).toBeVisible();

    await assertZeroAxeViolations(page, `${isMobile ? 'mobile' : 'desktop'}-signals-live-dark`);
    expect(errors).toEqual([]);
  });

  test('renders A+/A/B/Skip setups, mixed BINANCE PUBLIC vs MOCK DATA provenance, STALE banner, real OB/FVG/BOS/CHoCH/Liquidity/Killzone overlays, and passes WCAG 2.2 AA across Dark, Light, and Color-Blind themes', async ({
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
    const candles = buildCandleFixture('BTCUSDT');
    const firstOpen = candles[0]!.openTimeUtcMs;
    const lastClose = candles.at(-1)!.closeTimeUtcMs;

    const signalAPlus = makeSignalFixture({
      id: '01J00000000000000000000301',
      symbol: 'BTCUSDT',
      tf: '15m',
      direction: 'LONG',
      grade: 'A+',
      rrRatio: 3.0,
      passedRulesCount: 6,
      isMock: false,
      feedState: 'HEALTHY',
    });
    const signalA = makeSignalFixture({
      id: '01J00000000000000000000302',
      symbol: 'ETHUSDT',
      tf: '1h',
      direction: 'LONG',
      grade: 'A',
      rrRatio: 2.5,
      passedRulesCount: 5,
      isMock: false,
      feedState: 'STALE',
    });
    const signalB = makeSignalFixture({
      id: '01J00000000000000000000303',
      symbol: 'XAUUSD',
      tf: '4h',
      direction: 'SHORT',
      grade: 'B',
      rrRatio: 2.1,
      passedRulesCount: 4,
      isMock: true,
      feedState: 'HEALTHY',
    });
    const signalSkip = makeSignalFixture({
      id: '01J00000000000000000000304',
      symbol: 'EURUSD',
      tf: '15m',
      direction: 'SHORT',
      grade: 'SKIP',
      rrRatio: 1.4,
      passedRulesCount: 2,
      isMock: true,
      feedState: 'HEALTHY',
    });
    const allSignals = [signalAPlus, signalA, signalB, signalSkip];

    const feeds = {
      BTCUSDT: {
        source: 'binance-public',
        isMock: false,
        feedState: 'HEALTHY',
        asOfUtcMs: nowUtcMs,
      },
      ETHUSDT: { source: 'binance-public', isMock: false, feedState: 'STALE', asOfUtcMs: nowUtcMs },
      SOLUSDT: {
        source: 'binance-public',
        isMock: false,
        feedState: 'HEALTHY',
        asOfUtcMs: nowUtcMs,
      },
      XAUUSD: { source: 'mock-seeded', isMock: true, feedState: 'HEALTHY', asOfUtcMs: nowUtcMs },
      EURUSD: { source: 'mock-seeded', isMock: true, feedState: 'HEALTHY', asOfUtcMs: nowUtcMs },
      NAS100: { source: 'mock-seeded', isMock: true, feedState: 'HEALTHY', asOfUtcMs: nowUtcMs },
    } as const;

    let uiSettings = {
      theme: 'dark',
      colorBlindMode: false,
      timezone: 'America/New_York',
      privacyMask: false,
      zenModeDefault: false,
    };

    await page.routeWebSocket('/ws', (ws) => {
      ws.onMessage(() => {
        // Accept client frames
      });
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
            watchdog: {
              status: 'DEGRADED',
              storageIntegrity: 'OK',
              aiStatus: 'DETERMINISTIC_ONLY',
            },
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
              gemini: { configured: false, permissionScope: 'none', lastVerifiedUtcMs: null },
              ollama: { configured: false, permissionScope: 'local', lastVerifiedUtcMs: null },
              binancePublic: {
                configured: true,
                permissionScope: 'read',
                lastVerifiedUtcMs: nowUtcMs,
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
          json: envelope(
            Object.entries(feeds).map(([sym, prov]) => ({
              symbol: sym,
              assetClass: sym === 'XAUUSD' ? 'METAL' : sym === 'EURUSD' ? 'FOREX' : 'CRYPTO',
              lastPrice: '94320.00',
              change24hPct: 1.25,
              provenance: prov,
              readyTimeframes: ['15m', '1h', '4h', '1D'],
            })),
          ),
        });
      }

      if (pathname === '/api/v1/market/candles') {
        const symbol = (url.searchParams.get('symbol') ?? 'BTCUSDT') as keyof typeof feeds;
        const tf = url.searchParams.get('tf') ?? '15m';
        return route.fulfill({
          json: envelope({
            symbol,
            tf,
            provenance: feeds[symbol],
            candles: buildCandleFixture(symbol),
          }),
        });
      }

      if (pathname === '/api/v1/analysis/latest') {
        const symbol = (url.searchParams.get('symbol') ?? 'BTCUSDT') as keyof typeof feeds;
        const tf = url.searchParams.get('tf') ?? '15m';
        const prov = feeds[symbol];
        return route.fulfill({
          json: envelope({
            symbol,
            tf,
            provenance: prov,
            strategyVersionId: '01J00000000000000000000001',
            evaluationNowUtc: lastClose,
            inputHash: 'a'.repeat(64),
            explanationMode: 'DETERMINISTIC_ONLY',
            atrLatest: '42.00',
            ltfBias: 'BULLISH',
            mtfConfluence: signalAPlus.evidence.mtfConfluence,
            overlays: [
              {
                id: 'ob_bull_1',
                kind: 'OB',
                label: 'Bull OB',
                isPlaceholder: false,
                status: 'ACTIVE',
                startUtcMs: firstOpen + 3 * 900_000,
                endUtcMs: lastClose,
                highPrice: '94320.00',
                lowPrice: '94180.00',
              },
              {
                id: 'fvg_bull_1',
                kind: 'FVG',
                label: 'Bull FVG',
                isPlaceholder: false,
                status: 'ACTIVE',
                startUtcMs: firstOpen + 8 * 900_000,
                endUtcMs: lastClose,
                highPrice: '94440.00',
                lowPrice: '94360.00',
              },
              {
                id: 'liq_eqh_1',
                kind: 'LIQUIDITY',
                label: 'EQH (BSL)',
                isPlaceholder: false,
                status: 'ACTIVE',
                startUtcMs: firstOpen + 5 * 900_000,
                endUtcMs: lastClose,
                price: '94800.00',
              },
              {
                id: 'bos_bull_1',
                kind: 'BOS',
                label: 'BOS Bull',
                isPlaceholder: false,
                status: 'ACTIVE',
                startUtcMs: firstOpen + 10 * 900_000,
                endUtcMs: firstOpen + 18 * 900_000,
                price: '94560.00',
              },
              {
                id: 'choch_bull_1',
                kind: 'CHOCH',
                label: 'CHoCH Bull',
                isPlaceholder: false,
                status: 'ACTIVE',
                startUtcMs: firstOpen + 2 * 900_000,
                endUtcMs: firstOpen + 11 * 900_000,
                price: '94250.00',
              },
              {
                id: 'kz_ny_am',
                kind: 'KILLZONE',
                label: 'NY AM',
                isPlaceholder: false,
                status: 'ACTIVE',
                startUtcMs: firstOpen + 16 * 900_000,
                endUtcMs: firstOpen + 26 * 900_000,
              },
              {
                id: 'poi_1',
                kind: 'POI',
                label: 'POI (A+ LONG)',
                isPlaceholder: false,
                status: 'ACTIVE',
                startUtcMs: firstOpen + 18 * 900_000,
                endUtcMs: lastClose,
                highPrice: '94320.00',
                lowPrice: '94180.00',
              },
              {
                id: 'entry_1',
                kind: 'ENTRY_SL_TP',
                label: 'Entry LONG (A+)',
                isPlaceholder: false,
                status: 'ACTIVE',
                startUtcMs: firstOpen + 20 * 900_000,
                endUtcMs: lastClose,
                price: '94320.00',
              },
              {
                id: 'sl_1',
                kind: 'ENTRY_SL_TP',
                label: 'SL',
                isPlaceholder: false,
                status: 'ACTIVE',
                startUtcMs: firstOpen + 20 * 900_000,
                endUtcMs: lastClose,
                price: '94150.00',
              },
              {
                id: 'tp1_1',
                kind: 'ENTRY_SL_TP',
                label: 'TP1 (3.0R)',
                isPlaceholder: false,
                status: 'ACTIVE',
                startUtcMs: firstOpen + 20 * 900_000,
                endUtcMs: lastClose,
                price: '94830.00',
              },
            ],
            activeSignal: signalAPlus,
            grades: ['A+'],
            referenceLevels: [
              {
                id: 'ref_pdh',
                kind: 'PDH',
                price: '94900.00',
                periodKey: '2026-03-08',
                anchorTimeUtc: firstOpen,
                confirmedAtUtc: firstOpen + 900_000,
              },
            ],
          }),
        });
      }

      if (pathname.startsWith('/api/v1/signals/') && pathname.endsWith('/explain')) {
        const parts = pathname.split('/');
        const id = parts[parts.length - 2];
        const found = allSignals.find((s) => s.id === id) ?? signalAPlus;
        return route.fulfill({
          json: envelope({
            signalId: found.id,
            promptVersion: 'setup-explain-v1',
            inputHash: found.inputHash,
            explanationMode: 'DETERMINISTIC_ONLY',
            provider: 'deterministic-only',
            model: 'deterministic-engine',
            cached: false,
            generatedUtcMs: nowUtcMs,
            latencyMs: 3,
            degradedReason: 'gemini not configured; ollama not configured',
            explanation: {
              rationale: `Deterministic SMC analysis for ${found.symbol} ${found.tf}: ${found.direction} graded ${found.grade}.`,
              invalidationSummary: `Setup invalidates on close beyond ${found.invalidationPrice}.`,
              riskRewardSummary: `Entry ${found.entryPrice}, SL ${found.slPrice}, TP1 ${found.tp1Price} (R:R ${found.rrRatio.toFixed(2)}).`,
              qualifiedConfidence: {
                level: 'MODERATE',
                evidenceBasis: `${found.evidence.passedRulesCount}/6 deterministic rules confirmed.`,
              },
              evidenceChecklist: ['HTF_BIAS_ALIGNED: Deterministic baseline check'],
              caveat:
                'Analysis only — not financial advice. No outcome is guaranteed. Verify independently before acting.',
              groundedLevels: {
                direction: found.direction,
                grade: found.grade,
                entryPrice: found.entryPrice,
                slPrice: found.slPrice,
                tp1Price: found.tp1Price,
                tp2Price: found.tp2Price,
                invalidationPrice: found.invalidationPrice,
                rrRatio: found.rrRatio,
              },
            },
          }),
        });
      }

      if (pathname.startsWith('/api/v1/signals/')) {
        const id = pathname.split('/').pop();
        const found = allSignals.find((s) => s.id === id) ?? signalAPlus;
        return route.fulfill({ json: envelope(found) });
      }

      if (pathname === '/api/v1/signals') {
        return route.fulfill({
          json: envelope({
            items: allSignals,
            provenance: feeds.BTCUSDT,
          }),
        });
      }

      return route.fulfill({ json: envelope({}) });
    });

    await page.goto('/#/signals');
    await expect(page.getByTestId('signal-details-screen')).toBeVisible();

    // Verify all 4 grades (A+, A, B, Skip), STALE banner, provenance, and E-Stop
    await expect(page.getByTestId('signals-list')).toContainText('Grade: A+');
    await expect(page.getByTestId('signals-list')).toContainText('Grade: A');
    await expect(page.getByTestId('signals-list')).toContainText('Grade: B');
    await expect(page.getByTestId('signals-list')).toContainText('Grade: Skip');
    await expect(page.getByTestId('signals-list')).toContainText('BINANCE PUBLIC');
    await expect(page.getByTestId('signals-list')).toContainText('MOCK DATA');
    await expect(page.getByTestId('analysis-stale-banner')).toBeVisible();

    // Detail panel checks
    await expect(page.getByTestId('signal-detail-grade-badge')).toHaveText('Grade: A+');
    await expect(page.getByTestId('signal-detail-source-badge')).toHaveText('BINANCE PUBLIC');
    await expect(page.getByTestId('mtf-confluence-strip')).toContainText('ALIGNED BULLISH');
    await expect(page.getByTestId('deterministic-rule-checklist')).toContainText(
      'Confirmed inside NY AM Killzone (EDT)',
    );
    await expect(
      page.getByTestId('signal-detail-panel').getByTestId('ai-provider-badge'),
    ).toHaveText('DETERMINISTIC ONLY');
    await expect(page.getByTestId('signal-detail-panel')).toContainText(
      'AI explanation unavailable — deterministic analysis only',
    );

    // WCAG 2.2 AA on Dark, Light, and Color-Blind themes on Signal Details
    await assertZeroAxeViolations(page, `${isMobile ? 'mobile' : 'desktop'}-signals-dark`);

    await page.keyboard.press('Control+k');
    await page.getByTestId('command-palette-input').fill('Switch Theme');
    await page.getByTestId('palette-item-theme-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await assertZeroAxeViolations(page, `${isMobile ? 'mobile' : 'desktop'}-signals-light`);

    await page.keyboard.press('Control+k');
    await page.getByTestId('command-palette-input').fill('Color-Blind');
    await page.getByTestId('palette-item-color-blind-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('data-color-blind', 'true');
    await assertZeroAxeViolations(
      page,
      `${isMobile ? 'mobile' : 'desktop'}-signals-light-colorblind`,
    );

    // Open setup in Chart Workspace -> renders deterministic overlays & BINANCE PUBLIC provenance
    await page.getByTestId('open-signal-on-chart-btn').click();
    await expect(page.getByTestId('chart-workspace-slot')).toBeVisible();
    await expect(page.getByTestId('active-symbol-label')).toHaveText('BTCUSDT');
    await expect(page.getByTestId('chart-header-source-badge')).toHaveText('BINANCE PUBLIC');
    await expect(page.getByTestId('mock-watermark')).toHaveCount(0);
    await expect(page.getByTestId('chart-overlay-summary')).toContainText(
      '11 visible deterministic overlays',
    );
    expect(await page.locator('body').innerText()).not.toContain('PLACEHOLDER');

    if (!isMobile) {
      await expect(page.getByTestId('deterministic-smc-badge')).toHaveText('DETERMINISTIC SMC');
      await expect(page.getByTestId('analysis-panel-grade-badge')).toHaveText('Grade: A+');
      await expect(page.getByTestId('analysis-panel-rule-count')).toHaveText('6 of 6 confirmed');
      await expect(page.getByTestId('estop-button')).toBeVisible();
    } else {
      await expect(page.getByTestId('mobile-estop-button')).toBeVisible();
      await expect(page.getByTestId('mobile-sheet-peek-summary')).toContainText('Grade: A+');
    }

    await assertZeroAxeViolations(
      page,
      `${isMobile ? 'mobile' : 'desktop'}-chart-deterministic-light-colorblind`,
    );
    expect(errors).toEqual([]);
  });
});
