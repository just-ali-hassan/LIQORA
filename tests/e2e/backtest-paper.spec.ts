import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

async function assertZeroAxeViolations(page: Page, label: string) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(results.violations, `WCAG 2.2 AA violations in ${label}`).toEqual([]);
}

test.describe('LIQORA Slice 6C Backtest, Bar-by-Bar Replay & Paper Trading E2E (Live Backend & WCAG 2.2 AA)', () => {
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
    await page.request.post('/api/v1/paper/account/reset', {
      data: {
        initialBalance: '10000.00',
        reason: 'E2E suite clean baseline',
      },
    });
  });

  test('runs historical backtest, steps Bar-by-Bar Replay, executes paper order lifecycle with PAPER / SIMULATED & EXEC LOCKED, and passes WCAG 2.2 AA across Dark, Light, and Color-Blind themes', async ({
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

    // 1. Navigate to Backtesting screen (desktop rail vs mobile More sheet)
    if (!isMobile) {
      await page.getByTestId('nav-rail-backtest').click();
    } else {
      await page.getByTestId('mobile-tab-more').click();
      await page.getByTestId('mobile-more-backtest').click();
    }

    await expect(page.getByTestId('backtesting-screen')).toBeVisible();
    await expect(page.getByTestId('backtest-phase-badge')).toHaveText('Phase 6');
    await expect(page.getByTestId('backtest-paper-simulated-badge')).toContainText(
      'PAPER / SIMULATED',
    );
    await expect(page.getByTestId('backtest-exec-lock-badge')).toContainText(
      'EXEC LOCKED · LIVE_TRADING_ENABLED=false',
    );
    await expect(page.getByTestId('status-lock-chip')).toHaveText(/EXEC LOCKED/);

    await assertZeroAxeViolations(page, `${isMobile ? 'mobile' : 'desktop'}-dark-backtesting`);

    // 2. Run a deterministic Historical Backtest (72h BTCUSDT 15m)
    await page.getByTestId('window-preset-72h').click();
    await page.getByTestId('run-backtest-btn').click();

    await expect(page.getByTestId('backtest-kpi-grid')).toBeVisible();
    await expect(page.getByTestId('kpi-total-trades')).toBeVisible();
    await expect(page.getByTestId('kpi-win-rate')).toBeVisible();
    await expect(page.getByTestId('kpi-profit-factor')).toBeVisible();
    await expect(page.getByTestId('kpi-expectancy')).toBeVisible();
    await expect(page.getByTestId('kpi-net-pnl')).toBeVisible();
    await expect(page.getByTestId('kpi-max-drawdown')).toBeVisible();
    await expect(page.getByTestId('backtest-equity-curve')).toBeVisible();
    await expect(page.getByTestId('backtest-run-hash')).toContainText('runHash:');
    await expect(page.getByTestId('backtest-strategy-hash')).toContainText('strategyHash:');
    await expect(page.getByTestId('backtest-trade-log')).toBeVisible();

    // 3. Switch to Bar-by-Bar Replay & step forward/backward deterministically
    await page.getByTestId('backtest-tab-replay').click();
    await page.getByTestId('replay-start-btn').click();

    await expect(page.getByTestId('replay-controls-bar')).toBeVisible();
    await expect(page.getByTestId('replay-bar-counter')).toContainText('Bar 1 /');
    await expect(page.getByTestId('replay-equity-curve')).toBeVisible();

    await page.getByTestId('replay-step-forward-btn').click();
    await expect(page.getByTestId('replay-bar-counter')).toContainText('Bar 2 /');

    await page.getByTestId('replay-step-back-btn').click();
    await expect(page.getByTestId('replay-bar-counter')).toContainText('Bar 1 /');

    await page.getByTestId('replay-play-pause-btn').click();
    await expect(page.getByTestId('replay-play-pause-btn')).toContainText('Pause');
    await page.getByTestId('replay-play-pause-btn').click();
    await expect(page.getByTestId('replay-play-pause-btn')).toContainText('Play');

    await page.getByTestId('replay-next-trade-btn').click();
    await expect(page.getByTestId('replay-bar-readout')).toBeVisible();

    // 4. Switch to Paper Trading Blotter
    await page.getByTestId('backtest-open-paper-btn').click();
    await expect(page.getByTestId('paper-trading-screen')).toBeVisible();
    await expect(page.getByTestId('paper-simulated-banner')).toContainText('PAPER / SIMULATED');
    await expect(page.getByTestId('paper-exec-lock-badge')).toContainText(
      'EXEC LOCKED · LIVE_TRADING_ENABLED=false',
    );
    await expect(page.getByTestId('paper-symbol-provenance-badge')).toContainText('MOCK DATA');

    await assertZeroAxeViolations(page, `${isMobile ? 'mobile' : 'desktop'}-dark-paper-trading`);

    // 5. Preview Risk & Submit LIMIT order -> Cancel LIMIT order
    await page.getByTestId('paper-autofill-btn').click();
    await page.getByTestId('paper-preview-risk-btn').click();
    await expect(page.getByTestId('paper-risk-preview-card')).toContainText('APPROVED');

    await page.getByTestId('paper-type-LIMIT').click();
    await page.getByTestId('paper-submit-order-btn').click();

    const cancelBtn = page.locator('[data-testid^="cancel-paper-order-"]').first();
    await expect(cancelBtn).toBeVisible();
    await cancelBtn.click();
    await expect(page.locator('[data-testid^="cancel-paper-order-"]')).toHaveCount(0);

    // 6. Submit MARKET order -> Open Position + Fill History -> Close Position
    await page.getByTestId('paper-type-MARKET').click();
    await page.getByTestId('paper-submit-order-btn').click();

    const closePosBtn = page.locator('[data-testid^="close-paper-position-"]').first();
    await expect(closePosBtn).toBeVisible();
    await expect(page.locator('[data-testid^="paper-fill-row-"]').first()).toBeVisible();
    await closePosBtn.click();
    await expect(page.locator('[data-testid^="close-paper-position-"]')).toHaveCount(0);

    // 7. Reset Paper Account with explicit confirmation dialog
    await page.getByTestId('paper-reset-account-btn').click();
    await expect(page.getByTestId('paper-reset-dialog')).toBeVisible();
    await page.getByTestId('paper-reset-balance-input').fill('15000.00');
    await page.getByTestId('paper-reset-confirm-btn').click();
    await expect(page.getByTestId('paper-reset-dialog')).toHaveCount(0);
    await expect(page.getByTestId('paper-kpi-balance')).toHaveText('$15000.00');

    // 8. Verify Light + Color-Blind WCAG 2.2 AA on both Backtesting & Paper Trading (Desktop)
    if (!isMobile) {
      await page.getByTestId('nav-rail-settings').click();
      await page.getByTestId('theme-light-btn').click();
      await page.getByTestId('color-blind-toggle').click();

      await page.getByTestId('nav-rail-backtest').click();
      await assertZeroAxeViolations(page, 'desktop-light-colorblind-backtesting');

      await page.getByTestId('nav-rail-paper').click();
      await assertZeroAxeViolations(page, 'desktop-light-colorblind-paper-trading');

      // Restore dark theme + default mode
      await page.getByTestId('nav-rail-settings').click();
      await page.getByTestId('theme-dark-btn').click();
      await page.getByTestId('color-blind-toggle').click();
    } else {
      // Mobile touch target verification (>= 44px)
      const resetBox = await page.getByTestId('paper-reset-account-btn').boundingBox();
      expect(resetBox?.height ?? 0).toBeGreaterThanOrEqual(44);
    }

    // Provenance honesty: standalone uppercase LIVE must never render in MOCK mode
    const bodyText = await page.locator('body').innerText();
    expect(bodyText).not.toMatch(/\bLIVE\b/);

    expect(errors).toEqual([]);
  });
});
