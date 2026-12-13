import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';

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
      serverTimeUtcMs: 1_765_480_000_000,
    },
  };
}

function buildCandleFixture(symbol: string) {
  const base = symbol === 'EURUSD' ? 1.0542 : symbol === 'XAUUSD' ? 2654 : 94210;
  const decimals = symbol === 'EURUSD' ? 5 : 2;
  const start = Date.UTC(2026, 11, 13, 0, 0, 0);
  const step = 15 * 60_000;
  return Array.from({ length: 12 }, (_, idx) => {
    const open = (base + idx * 0.5).toFixed(decimals);
    const close = (base + idx * 0.5 + 0.25).toFixed(decimals);
    const high = (base + idx * 0.5 + 0.75).toFixed(decimals);
    const low = (base + idx * 0.5 - 0.25).toFixed(decimals);
    return {
      openTimeUtcMs: start + idx * step,
      closeTimeUtcMs: start + (idx + 1) * step,
      open,
      high,
      low,
      close,
      volume: '125.0000',
      isClosed: idx < 11,
    };
  });
}

test.describe('LIQORA Slice 2B Overview Screen, Mixed Provenance & FeedHealth E2E', () => {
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

  test('renders live Overview dashboard against backend on Desktop & Mobile and passes WCAG 2.2 AA', async ({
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

    if (isMobile) {
      await page.getByTestId('mobile-tab-overview').click();
    } else {
      await page.getByTestId('nav-rail-overview').click();
    }

    await expect(page.getByTestId('overview-screen')).toBeVisible();
    await expect(page.getByTestId('overview-mode-value')).toHaveText('SIGNAL MODE');
    await expect(page.getByTestId('overview-estop-value')).toHaveText('DISARMED');
    await expect(page.getByTestId('overview-livelock-value')).toHaveText('EXEC LOCKED');
    await expect(page.getByTestId('overview-safety-posture')).toContainText(
      'LIVE_TRADING_ENABLED=false',
    );

    // All 6 starter watchlist cards visible with MOCK DATA & HEALTHY badges in default mock mode
    for (const sym of ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XAUUSD', 'EURUSD', 'NAS100']) {
      await expect(page.getByTestId(`overview-card-${sym}`)).toBeVisible();
      await expect(page.getByTestId(`overview-source-${sym}`)).toHaveText('MOCK DATA');
      await expect(page.getByTestId(`overview-health-${sym}`)).toHaveText('HEALTHY');
      await expect(page.getByTestId(`overview-tf-readiness-${sym}`)).toContainText('15m');
      await expect(page.getByTestId(`overview-tf-readiness-${sym}`)).toContainText('1D');
    }

    await expect(page.getByTestId('overview-diagnostics-card')).toBeVisible();
    await expect(page.getByTestId('diagnostics-candles-cache')).toContainText('ok');
    await expect(page.getByTestId('diagnostics-throttler-headroom')).toContainText('100.0%');

    // Mock mode honesty: uppercase LIVE must never appear
    const bodyText = await page.locator('body').innerText();
    expect(bodyText).not.toMatch(/\bLIVE\b/);

    await assertZeroAxeViolations(page, `${isMobile ? 'mobile' : 'desktop'}-overview-dark`);

    // Check Light + Color-Blind WCAG 2.2 AA on Overview
    await page.request.put('/api/v1/settings/ui', {
      data: {
        theme: 'light',
        colorBlindMode: true,
        timezone: 'America/New_York',
        privacyMask: false,
        zenModeDefault: false,
      },
    });
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(page.locator('html')).toHaveAttribute('data-color-blind', 'true');
    await expect(page.getByTestId('overview-screen')).toBeVisible();
    await assertZeroAxeViolations(
      page,
      `${isMobile ? 'mobile' : 'desktop'}-overview-light-colorblind`,
    );

    // Restore dark theme
    await page.request.put('/api/v1/settings/ui', {
      data: {
        theme: 'dark',
        colorBlindMode: false,
        timezone: 'America/New_York',
        privacyMask: false,
        zenModeDefault: false,
      },
    });
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.getByTestId('overview-screen')).toBeVisible();

    // Clicking ETHUSDT card opens ETHUSDT in Chart Workspace
    await page.getByTestId('overview-card-ETHUSDT').click();
    await expect(page.getByTestId('chart-workspace-slot')).toBeVisible();
    await expect(page.getByTestId('active-symbol-label')).toHaveText('ETHUSDT');

    expect(errors).toEqual([]);
  });

  test('displays mixed BINANCE PUBLIC vs MOCK DATA badges, MARKET_CLOSED, and trips STALE cleanly on disconnect', async ({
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
    const nowUtcMs = Date.UTC(2026, 11, 13, 12, 0, 0);

    const feeds: Record<
      string,
      {
        source: string;
        isMock: boolean;
        feedState: 'HEALTHY' | 'STALE' | 'MARKET_CLOSED';
        asOfUtcMs: number;
      }
    > = {
      BTCUSDT: {
        source: 'binance-public',
        isMock: false,
        feedState: 'HEALTHY',
        asOfUtcMs: nowUtcMs,
      },
      ETHUSDT: {
        source: 'binance-public',
        isMock: false,
        feedState: 'HEALTHY',
        asOfUtcMs: nowUtcMs,
      },
      SOLUSDT: {
        source: 'binance-public',
        isMock: false,
        feedState: 'HEALTHY',
        asOfUtcMs: nowUtcMs,
      },
      XAUUSD: { source: 'mock-seeded', isMock: true, feedState: 'HEALTHY', asOfUtcMs: nowUtcMs },
      EURUSD: { source: 'mock-seeded', isMock: true, feedState: 'HEALTHY', asOfUtcMs: nowUtcMs },
      NAS100: {
        source: 'mock-seeded',
        isMock: true,
        feedState: 'MARKET_CLOSED',
        asOfUtcMs: nowUtcMs,
      },
    };

    const prices: Record<string, string> = {
      BTCUSDT: '94210.50',
      ETHUSDT: '3421.25',
      SOLUSDT: '214.80',
      XAUUSD: '2654.10',
      EURUSD: '1.05420',
      NAS100: '21452.00',
    };

    let activeWsRoute: WebSocketRoute | null = null;
    await page.routeWebSocket('/ws', (ws) => {
      activeWsRoute = ws;
      ws.onMessage(() => {
        // Accept subscribe/pong frames cleanly
      });
    });

    await page.route('**/api/v1/**', async (route) => {
      const url = new URL(route.request().url());
      const pathname = url.pathname;

      if (pathname === '/api/v1/system/status') {
        const hasStale = Object.values(feeds).some((f) => f.feedState === 'STALE');
        return route.fulfill({
          json: envelope({
            mode: 'SIGNAL',
            liveTradingEnabled: false,
            autoTradingGate: false,
            emergencyStop: { engaged: false, closeOpenPositionsOnStop: false },
            watchdog: {
              status: hasStale ? 'DEGRADED' : 'OK',
              storageIntegrity: 'OK',
              aiStatus: 'DETERMINISTIC_ONLY',
            },
            feeds,
            lanModeEnabled: false,
          }),
        });
      }

      if (pathname === '/api/v1/system/health') {
        const hasStale = Object.values(feeds).some((f) => f.feedState === 'STALE');
        return route.fulfill({
          json: envelope({
            status: hasStale ? 'DEGRADED' : 'OK',
            sqliteQuickCheck: 'ok',
            auditChainValid: true,
            auditCheckedRows: 6,
            auditLastSeq: 6,
            ringBufferKeys: 12,
            uptimeSec: 120,
            candleCache: {
              totalVerifiedCandles: 360,
              lastIngestedUtcMs: nowUtcMs,
              bySymbol: { BTCUSDT: 120, ETHUSDT: 120, SOLUSDT: 120 },
            },
            binanceThrottler: {
              enabled: true,
              connected: !hasStale,
              usedWeight1m: 120,
              weightLimit1m: 6000,
              utilizationPct: 2.0,
              headroomPct: 98.0,
              backgroundPaused: false,
              retryAfterUntilUtcMs: null,
              queuedBackgroundCount: 0,
              lastBackfillUtcMs: nowUtcMs,
            },
          }),
        });
      }

      if (pathname === '/api/v1/market/providers') {
        return route.fulfill({
          json: envelope([
            {
              id: 'mock-seeded',
              provenance: 'MOCK',
              feedState: 'HEALTHY',
              configured: true,
              symbols: ['XAUUSD', 'EURUSD', 'NAS100'],
              capabilities: {
                supportedTimeframes: ['15m', '1h', '4h', '1D'],
                supportsLiveStream: true,
                hasScheduledClosures: true,
              },
            },
            {
              id: 'binance-public',
              provenance: 'VERIFIED',
              feedState: feeds['BTCUSDT']!.feedState,
              configured: true,
              symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'],
              lastBackfillUtcMs: nowUtcMs,
              capabilities: {
                supportedTimeframes: ['15m', '1h', '4h', '1D'],
                supportsLiveStream: true,
                hasScheduledClosures: false,
              },
            },
          ]),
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
          dailyWindowDateUtc: '2026-12-13',
          weeklyRealizedPnl: '0.00',
          weeklyLossPct: 0,
          weeklyWindowStartUtc: '2026-12-07',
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
                configured: false,
                permissionScope: 'none-phase1',
                lastVerifiedUtcMs: null,
              },
              ollama: {
                configured: false,
                permissionScope: 'local-read-only',
                lastVerifiedUtcMs: null,
              },
              binancePublic: {
                configured: true,
                permissionScope: 'public-read-only-phase2',
                lastVerifiedUtcMs: nowUtcMs,
              },
              exnessMt5: {
                configured: false,
                permissionScope: 'disabled',
                lastVerifiedUtcMs: null,
              },
              telegram: {
                configured: false,
                permissionScope: 'outbound-only-phase7',
                lastVerifiedUtcMs: null,
              },
            },
          }),
        });
      }

      if (pathname === '/api/v1/watchlist') {
        return route.fulfill({
          json: envelope(
            Object.keys(feeds).map((symbol, idx) => ({
              symbol,
              assetClass:
                symbol === 'XAUUSD'
                  ? 'METAL'
                  : symbol === 'EURUSD'
                    ? 'FOREX'
                    : symbol === 'NAS100'
                      ? 'INDEX'
                      : 'CRYPTO',
              lastPrice: prices[symbol] ?? '100.00',
              change24hPct: Number(((idx - 1) * 0.5).toFixed(2)),
              provenance: feeds[symbol]!,
              readyTimeframes: ['15m', '1h', '4h', '1D'],
            })),
          ),
        });
      }

      if (pathname === '/api/v1/market/candles' || pathname === '/api/v1/snapshots/market') {
        const symbol = (url.searchParams.get('symbol') ?? 'BTCUSDT').toUpperCase();
        const tf = url.searchParams.get('tf') ?? '15m';
        const baseData = {
          symbol,
          tf,
          provenance: feeds[symbol]!,
          candles: buildCandleFixture(symbol),
        };
        if (pathname === '/api/v1/snapshots/market') {
          return route.fulfill({
            json: envelope({
              snapshotVersion: 1,
              seq: 1,
              ...baseData,
              overlays: [],
              activeSignal: null,
            }),
          });
        }
        return route.fulfill({ json: envelope(baseData) });
      }

      if (pathname === '/api/v1/analysis/latest') {
        const symbol = (url.searchParams.get('symbol') ?? 'BTCUSDT').toUpperCase();
        const tf = url.searchParams.get('tf') ?? '15m';
        return route.fulfill({
          json: envelope({
            symbol,
            tf,
            provenance: feeds[symbol]!,
            strategyVersionId: '01J00000000000000000000001',
            evaluationNowUtc: nowUtcMs,
            inputHash: 'a'.repeat(64),
            explanationMode: 'DETERMINISTIC_ONLY',
            atrLatest: '120.00',
            ltfBias: 'BULLISH',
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
            overlays: [],
            activeSignal: null,
            grades: [],
            referenceLevels: [],
          }),
        });
      }

      if (pathname === '/api/v1/signals') {
        return route.fulfill({
          json: envelope({
            items: [],
            provenance: feeds['BTCUSDT']!,
          }),
        });
      }

      return route.fulfill({ json: envelope({}) });
    });

    await page.goto('/#/overview');
    await expect(page.getByTestId('overview-screen')).toBeVisible();
    await expect(page.getByTestId('overview-feed-summary')).toHaveText(
      '3 BINANCE PUBLIC · 3 MOCK DATA',
    );

    // Mixed provenance + MARKET_CLOSED assertions
    for (const sym of ['BTCUSDT', 'ETHUSDT', 'SOLUSDT']) {
      await expect(page.getByTestId(`overview-source-${sym}`)).toHaveText('BINANCE PUBLIC');
      await expect(page.getByTestId(`overview-health-${sym}`)).toHaveText('HEALTHY');
    }
    for (const sym of ['XAUUSD', 'EURUSD', 'NAS100']) {
      await expect(page.getByTestId(`overview-source-${sym}`)).toHaveText('MOCK DATA');
    }
    await expect(page.getByTestId('overview-health-NAS100')).toHaveText('MARKET_CLOSED');
    await expect(page.getByTestId('diagnostics-candles-cache')).toContainText('360');
    await expect(page.getByTestId('diagnostics-throttler-headroom')).toContainText('98.0%');

    await assertZeroAxeViolations(
      page,
      `${isMobile ? 'mobile' : 'desktop'}-overview-mixed-provenance`,
    );

    // Click BTCUSDT -> Chart Workspace shows BINANCE PUBLIC (no MOCK DATA watermark)
    await page.getByTestId('overview-card-BTCUSDT').click();
    await expect(page.getByTestId('chart-workspace-slot')).toBeVisible();
    await expect(page.getByTestId('chart-header-source-badge')).toHaveText('BINANCE PUBLIC');
    await expect(page.getByTestId('mock-watermark')).toHaveCount(0);
    if (!isMobile) {
      await expect(page.getByTestId('status-source-badge')).toHaveText('BINANCE PUBLIC');
      await expect(page.getByTestId('watchlist-source-BTCUSDT')).toHaveText('BINANCE PUBLIC');
      await expect(page.getByTestId('watchlist-source-XAUUSD')).toHaveText('MOCK DATA');
    }

    // Emit /ws STALE transition for BTCUSDT on simulated disconnect
    feeds['BTCUSDT'] = {
      source: 'binance-public',
      isMock: false,
      feedState: 'STALE',
      asOfUtcMs: nowUtcMs,
    };
    activeWsRoute?.send(
      JSON.stringify({
        v: 1,
        kind: 'delta',
        topic: 'system_health',
        seq: 2,
        snapshotVersion: 1,
        sentAtUtcMs: nowUtcMs + 16_000,
        data: {
          status: 'DEGRADED',
          feeds,
        },
      }),
    );

    await expect(page.getByTestId('stale-feed-band')).toContainText(
      'STALE — data may be outdated, orders blocked',
    );
    if (!isMobile) {
      await expect(page.getByTestId('status-feed-chip')).toHaveText('STALE');
    }

    // Auto-recover BTCUSDT back to HEALTHY
    feeds['BTCUSDT'] = {
      source: 'binance-public',
      isMock: false,
      feedState: 'HEALTHY',
      asOfUtcMs: nowUtcMs + 20_000,
    };
    activeWsRoute?.send(
      JSON.stringify({
        v: 1,
        kind: 'delta',
        topic: 'system_health',
        seq: 3,
        snapshotVersion: 1,
        sentAtUtcMs: nowUtcMs + 20_000,
        data: {
          status: 'OK',
          feeds,
        },
      }),
    );

    await expect(page.getByTestId('stale-feed-band')).toHaveCount(0);
    if (!isMobile) {
      await expect(page.getByTestId('status-feed-chip')).toHaveText('HEALTHY');

      // Switch to XAUUSD -> MOCK DATA watermark & badge must appear
      await page.getByTestId('watchlist-row-XAUUSD').click();
      await expect(page.getByTestId('active-symbol-label')).toHaveText('XAUUSD');
      await expect(page.getByTestId('status-source-badge')).toHaveText('MOCK DATA');
      await expect(page.getByTestId('chart-header-source-badge')).toHaveText('MOCK DATA');
      await expect(page.getByTestId('mock-watermark')).toHaveText(/MOCK DATA/);
    }

    expect(errors).toEqual([]);
  });
});
