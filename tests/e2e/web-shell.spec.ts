import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

async function assertZeroAxeViolations(page: Page, label: string) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(results.violations, `WCAG 2.2 AA violations in ${label}`).toEqual([]);
}

test.describe('LIQORA Slice 1C Web Shell E2E & WCAG 2.2 AA', () => {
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

  test('renders SafetyStatusBar, navigates screens, verifies E-Stop persistence, Settings, Command Palette, and WCAG 2.2 AA', async ({
    page,
  }, testInfo) => {
    const errors: string[] = [];
    let allowExpected400 = false;
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        if (allowExpected400 && msg.text().includes('status of 400')) {
          return;
        }
        errors.push(`console.error: ${msg.text()}`);
      }
    });

    await page.goto('/');
    await expect(page.getByTestId('safety-status-bar')).toBeVisible();
    await expect(page.getByTestId('chart-workspace-slot')).toBeVisible();

    const isMobile = testInfo.project.name.includes('mobile');

    if (!isMobile) {
      await expect(page.getByTestId('status-mode-chip')).toHaveText(/SIGNAL MODE/);
      await expect(page.getByTestId('status-source-badge')).toHaveText(/MOCK DATA/);
      await expect(page.getByTestId('status-feed-chip')).toHaveText(/HEALTHY/);
      await expect(page.getByTestId('status-lock-chip')).toHaveText(/EXEC LOCKED/);

      // Ensure uppercase LIVE never appears when provenance === MOCK
      const bodyText = await page.locator('body').innerText();
      expect(bodyText).not.toMatch(/\bLIVE\b/);

      await assertZeroAxeViolations(page, 'desktop-dark-chart');

      // Test Zen mode keeps SafetyStatusBar visible
      await page.keyboard.press('z');
      await expect(page.getByTestId('desktop-nav-rail')).toHaveCount(0);
      await expect(page.getByTestId('safety-status-bar')).toBeVisible();
      await assertZeroAxeViolations(page, 'desktop-zen-mode');
      await page.keyboard.press('z');
      await expect(page.getByTestId('desktop-nav-rail')).toBeVisible();

      // Test 1-click Emergency Stop + reload persistence + DISARM typed modal
      await page.getByTestId('estop-button').click();
      await expect(page.getByTestId('estop-banner')).toContainText(
        'EMERGENCY STOP ACTIVE — new orders blocked',
      );
      await page.reload();
      await expect(page.getByTestId('estop-banner')).toBeVisible();

      await page.getByTestId('estop-disarm-trigger').click();
      await expect(page.getByTestId('disarm-dialog')).toBeVisible();
      allowExpected400 = true;
      await page.getByTestId('disarm-phrase-input').fill('WRONG');
      await page.getByTestId('disarm-reason-input').fill('Wrong phrase check');
      await page.getByTestId('disarm-submit-btn').click();
      await expect(page.getByTestId('disarm-error-message')).toContainText('DISARM');
      allowExpected400 = false;

      await page.getByTestId('disarm-phrase-input').fill('DISARM');
      await page.getByTestId('disarm-reason-input').fill('Verified Slice 1C E2E check');
      await page.getByTestId('disarm-submit-btn').click();
      await expect(page.getByTestId('estop-banner')).toHaveCount(0);

      // Test active Overview, active Signal Details & active Execution Controls screen
      await page.getByTestId('nav-rail-overview').click();
      await expect(page.getByTestId('overview-screen')).toBeVisible();
      await page.getByTestId('nav-rail-signals').click();
      await expect(page.getByTestId('signal-details-screen')).toBeVisible();
      await expect(page.getByTestId('signals-phase-badge')).toHaveText('Phase 3');
      await page.getByTestId('nav-rail-execution').click();
      await expect(page.getByTestId('execution-controls-screen')).toBeVisible();
      await expect(page.getByTestId('execution-phase-badge')).toHaveText('Phase 8');
      await page.getByTestId('nav-rail-chart').click();
      await expect(page.getByTestId('chart-workspace-slot')).toBeVisible();

      // Test Command Palette Ctrl+K -> Settings
      await page.keyboard.press('Control+k');
      await expect(page.getByTestId('command-palette')).toBeVisible();
      await page.getByTestId('command-palette-input').fill('Settings');
      await page.getByTestId('palette-item-nav-settings').click();
      await expect(page.getByTestId('settings-screen')).toBeVisible();
      await expect(page.getByTestId('about-licenses-card')).toContainText(
        'TradingView Lightweight Charts',
      );
      await expect(page.getByTestId('about-licenses-card')).toContainText('Apache License 2.0');

      // Test Light theme + Color-Blind toggle + Timezone selector + WCAG 2.2 AA
      await page.getByTestId('theme-light-btn').click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      await page.getByTestId('color-blind-toggle').click();
      await expect(page.locator('html')).toHaveAttribute('data-color-blind', 'true');
      await page.getByTestId('timezone-select').selectOption('Asia/Karachi');
      await expect(page.getByTestId('status-clock')).toContainText('KHI ');
      await assertZeroAxeViolations(page, 'desktop-light-colorblind-settings');

      // Reset theme back to dark for cleanliness
      await page.getByTestId('theme-dark-btn').click();
      await page.getByTestId('color-blind-toggle').click();

      // Verify PWA manifest & service worker NetworkOnly safety boundary
      const manifestRes = await page.request.get('/manifest.webmanifest');
      expect(manifestRes.ok()).toBe(true);
      const swText = await (await page.request.get('/sw.js')).text();
      expect(swText).toContain('NetworkOnly');
      expect(swText).toContain('denylist');
    } else {
      // Mobile checks
      await expect(page.getByTestId('mobile-bottom-tab-bar')).toBeVisible();
      await expect(page.getByTestId('mobile-estop-button')).toBeVisible();
      const box = await page.getByTestId('mobile-estop-button').boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);

      await assertZeroAxeViolations(page, 'mobile-dark-chart');

      await page.getByTestId('mobile-tab-more').click();
      await expect(page.getByTestId('mobile-more-sheet')).toBeVisible();
      await page.getByTestId('mobile-more-settings').click();
      await expect(page.getByTestId('settings-screen')).toBeVisible();
      await assertZeroAxeViolations(page, 'mobile-settings');
    }

    expect(errors).toEqual([]);
  });
});
