import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

async function assertZeroAxeViolations(page: Page, label: string) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(results.violations, `WCAG 2.2 AA violations in ${label}`).toEqual([]);
}

test.describe('LIQORA Slice 3C Chart Workspace, Deterministic Overlays & Honest AI Panel E2E', () => {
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

  test('renders interactive Lightweight Charts canvas, watchlist, overlays, honest AI panel, mobile sheet, and passes WCAG 2.2 AA', async ({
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
    await expect(page.getByTestId('chart-workspace-slot')).toBeVisible();
    await expect(page.getByTestId('mock-watermark')).toHaveText(/MOCK DATA/);

    // Verify TradingView Lightweight Charts canvas actually mounted with non-zero geometry
    const chartContainer = page.getByTestId('chart-canvas-container');
    await expect(chartContainer).toBeVisible();
    const canvasLocator = chartContainer.locator('canvas').first();
    await expect(canvasLocator).toBeVisible();
    const canvasBox = await canvasLocator.boundingBox();
    expect(canvasBox?.width ?? 0).toBeGreaterThan(200);
    expect(canvasBox?.height ?? 0).toBeGreaterThan(150);

    // Verify TradingView Apache 2.0 attribution logo is present in chart container
    await expect(chartContainer.locator('a[href*="tradingview.com"]').first()).toBeVisible();

    // Verify OHLCV HUD has live mock candle prices
    await expect(page.getByTestId('ohlcv-hud')).toContainText('O ');
    await expect(page.getByTestId('ohlcv-hud')).toContainText('C ');

    // Provenance honesty: uppercase LIVE never renders when mock
    const bodyText = await page.locator('body').innerText();
    expect(bodyText).not.toMatch(/\bLIVE\b/);

    const isMobile = testInfo.project.name.includes('mobile');

    if (!isMobile) {
      // 6 starter watchlist rows visible with MOCK DATA badges
      for (const sym of ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XAUUSD', 'EURUSD', 'NAS100']) {
        await expect(page.getByTestId(`watchlist-row-${sym}`)).toBeVisible();
      }

      // Switch symbol to EURUSD
      await page.getByTestId('watchlist-row-EURUSD').click();
      await expect(page.getByTestId('active-symbol-label')).toHaveText('EURUSD');

      // Timeframe switching (4h button + keyboard 1..4)
      await page.getByTestId('tf-btn-4h').click();
      await expect(page.getByTestId('tf-btn-4h')).toHaveAttribute('aria-pressed', 'true');
      await page.keyboard.press('4');
      await expect(page.getByTestId('tf-btn-1D')).toHaveAttribute('aria-pressed', 'true');
      await page.keyboard.press('1');
      await expect(page.getByTestId('tf-btn-15m')).toHaveAttribute('aria-pressed', 'true');

      // Verify all 7 deterministic SMC overlay toggles + Hide All (O) + Active Only
      await expect(page.getByTestId('deterministic-smc-badge')).toHaveText('DETERMINISTIC SMC');
      await expect(page.getByTestId('chart-overlay-summary')).toContainText(
        'visible deterministic overlays',
      );
      expect(await page.locator('body').innerText()).not.toContain('PLACEHOLDER');

      for (const key of [
        'OB',
        'FVG',
        'LIQUIDITY',
        'BOS_CHOCH',
        'POI',
        'ENTRY_SL_TP',
        'KILLZONES',
      ]) {
        await expect(page.getByTestId(`overlay-toggle-${key}`)).toBeVisible();
      }

      await page.getByTestId('overlay-toggle-OB').click();
      await expect(page.getByTestId('overlay-toggle-OB')).toHaveAttribute('aria-pressed', 'false');

      await page.keyboard.press('o');
      await expect(page.getByTestId('overlay-hide-all-btn')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(page.getByTestId('chart-overlay-summary')).toContainText('0 visible');

      await page.keyboard.press('o');
      await expect(page.getByTestId('overlay-hide-all-btn')).toHaveAttribute(
        'aria-pressed',
        'false',
      );
      await expect(page.getByTestId('overlay-toggle-OB')).toHaveAttribute('aria-pressed', 'false');

      await page.getByTestId('overlay-active-only-btn').click();
      await expect(page.getByTestId('overlay-active-only-btn')).toHaveAttribute(
        'aria-pressed',
        'true',
      );

      // Honest AI Analysis side panel checks (`DETERMINISTIC ONLY` / `Phase 4`)
      const aiPanel = page.getByTestId('ai-analysis-panel');
      await expect(aiPanel).toBeVisible();
      await expect(aiPanel.getByTestId('ai-provider-badge')).toHaveText('DETERMINISTIC ONLY');
      await expect(aiPanel).toContainText('Phase 4');
      await expect(aiPanel).toContainText('of 6 confirmed');
      await expect(aiPanel).toContainText('MOCK DATA — deterministic SMC analysis');
      await expect(page.getByTestId('ai-caveat-footer')).toContainText(
        'Analysis only — not financial advice. No outcome is guaranteed.',
      );

      // Timezone toggle updates HUD & AI panel header without altering prices
      await page.getByTestId('chart-tz-toggle').click();
      await expect(page.getByTestId('ohlcv-hud')).toContainText('KHI ');
      await expect(aiPanel).toContainText('KHI ');
      await page.getByTestId('chart-tz-toggle').click();
      await expect(page.getByTestId('ohlcv-hud')).toContainText('UTC ');
      await page.getByTestId('chart-tz-toggle').click();
      await expect(page.getByTestId('ohlcv-hud')).toContainText('NY ');

      // E-Stop remains reachable from chart workspace
      await expect(page.getByTestId('estop-button')).toBeVisible();

      await assertZeroAxeViolations(page, 'desktop-1d-dark');

      // Switch to Light + Color-Blind via Command Palette and verify chart theme WCAG AA
      await page.keyboard.press('Control+k');
      await page.getByTestId('command-palette-input').fill('Switch Theme');
      await page.getByTestId('palette-item-theme-toggle').click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      await assertZeroAxeViolations(page, 'desktop-1d-light');

      // Restore dark theme
      await page.keyboard.press('Control+k');
      await page.getByTestId('command-palette-input').fill('Switch Theme');
      await page.getByTestId('palette-item-theme-toggle').click();
    } else {
      // Mobile checks: SafetyStatusBar + E-Stop + BottomSheet (Analysis & Watchlist) + Layers
      await expect(page.getByTestId('safety-status-bar')).toBeVisible();
      await expect(page.getByTestId('mobile-estop-button')).toBeVisible();

      const sheet = page.getByTestId('mobile-bottom-sheet');
      await expect(sheet).toBeVisible();
      await expect(sheet).toHaveAttribute('data-snap', 'peek');

      // Expand to half, check AI Analysis + caveat, switch to Watchlist tab and pick ETHUSDT
      await page.getByTestId('mobile-sheet-toggle-btn').click();
      await expect(sheet).toHaveAttribute('data-snap', 'half');
      await expect(sheet.getByTestId('ai-analysis-panel')).toContainText('Phase 4');
      await expect(sheet.getByTestId('ai-caveat-footer')).toBeVisible();

      await page.getByTestId('mobile-sheet-tab-watchlist').click();
      await expect(sheet.getByTestId('watchlist-row-ETHUSDT')).toBeVisible();
      await sheet.getByTestId('watchlist-row-ETHUSDT').click();
      await expect(page.getByTestId('active-symbol-label')).toHaveText('ETHUSDT');
      await expect(sheet).toHaveAttribute('data-snap', 'peek');

      // SafetyStatusBar stays completely unblocked even when sheet is at full snap
      await page.getByTestId('mobile-sheet-toggle-btn').click();
      await page.getByTestId('mobile-sheet-toggle-btn').click();
      await expect(sheet).toHaveAttribute('data-snap', 'full');
      const statusBox = await page.getByTestId('safety-status-bar').boundingBox();
      const sheetBox = await sheet.boundingBox();
      expect((sheetBox?.y ?? 0) >= (statusBox?.y ?? 0) + (statusBox?.height ?? 0) - 1).toBe(true);
      await expect(page.getByTestId('mobile-estop-button')).toBeVisible();

      await page.getByTestId('mobile-sheet-toggle-btn').click();
      await expect(sheet).toHaveAttribute('data-snap', 'peek');

      // Mobile Layers modal touch target check
      await page.getByTestId('mobile-layers-btn').click();
      await expect(page.getByTestId('mobile-layers-sheet')).toBeVisible();
      const layerBtnBox = await page
        .getByTestId('mobile-layers-sheet')
        .getByRole('button', { name: 'Order Blocks' })
        .or(page.getByTestId('mobile-layers-sheet').getByRole('button', { name: 'OB' }))
        .first()
        .boundingBox();
      expect(layerBtnBox?.height ?? 0).toBeGreaterThanOrEqual(44);
      await page.getByRole('button', { name: 'Close overlay layers' }).click();

      await assertZeroAxeViolations(page, 'mobile-1d-dark');
    }

    expect(errors).toEqual([]);
  });
});
