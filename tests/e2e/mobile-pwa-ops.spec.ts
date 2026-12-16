import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

async function assertZeroAxeViolations(page: Page, label: string) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(results.violations, `WCAG 2.2 AA violations in ${label}`).toEqual([]);
}

async function assertNoHorizontalOverflow(page: Page, screenLabel: string) {
  const dims = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    dims.scrollWidth,
    `Horizontal overflow detected on ${screenLabel}: scrollWidth=${dims.scrollWidth} > innerWidth=${dims.innerWidth}`,
  ).toBeLessThanOrEqual(dims.innerWidth);
}

async function assertMinTouchTarget(page: Page, testId: string) {
  const locator = page.getByTestId(testId);
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  expect(box, `Missing boundingBox for ${testId}`).not.toBeNull();
  expect(box!.width, `${testId} width < 44px`).toBeGreaterThanOrEqual(44);
  expect(box!.height, `${testId} height < 44px`).toBeGreaterThanOrEqual(44);
}

test.describe('LIQORA Slice 10C Mobile PWA Ergonomics, System Ops & Remote Auth E2E', () => {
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

  test('renders System Ops integrity & triggers verified hot backup, checks PWA manifest, and passes WCAG 2.2 AA across all 3 themes', async ({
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
    await page.goto('/#/settings');
    await expect(page.getByTestId('settings-screen')).toBeVisible();
    await expect(page.getByTestId('settings-phase-badge')).toHaveText('Phase 10');
    await expect(page.getByTestId('settings-system-ops-card')).toBeVisible();
    await expect(page.getByTestId('system-integrity-badge')).toHaveText('INTACT');
    await expect(page.getByTestId('system-wal-integrity-summary')).toContainText('WAL · ok');
    await expect(page.getByTestId('system-security-posture-summary')).toContainText(
      'LIVE_TRADING_ENABLED=false',
    );

    // Trigger on-demand verified hot backup via real backend
    const backupResponsePromise = page.waitForResponse(
      (res) => res.url().includes('/api/v1/system/backups') && res.request().method() === 'POST',
    );
    await page.getByTestId('create-verified-backup-btn').click();
    const backupRes = await backupResponsePromise;
    expect(backupRes.status()).toBe(201);
    const backupBody = (await backupRes.json()) as {
      ok: boolean;
      data: { backup: { backupId: string } };
    };
    const createdId = backupBody.data.backup.backupId;
    await expect(page.getByTestId(`backup-manifest-${createdId}`)).toBeVisible();

    // Verify PWA manifest & icons
    const manifestRes = await page.request.get('/manifest.webmanifest');
    expect(manifestRes.ok()).toBe(true);
    const manifest = (await manifestRes.json()) as {
      name: string;
      short_name: string;
      display: string;
      theme_color: string;
      background_color: string;
      icons: Array<{ src: string; sizes: string; purpose?: string }>;
    };
    expect(manifest.name).toBe('LIQORA');
    expect(manifest.display).toBe('standalone');
    expect(manifest.theme_color).toBe('#0B1117');
    expect(manifest.background_color).toBe('#0B1117');
    expect(manifest.icons.some((i) => i.sizes === '192x192')).toBe(true);
    expect(manifest.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable')).toBe(
      true,
    );

    // WCAG 2.2 AA across Dark, Light, and Color-Blind themes on Settings Ops
    await assertZeroAxeViolations(page, `${isMobile ? 'mobile' : 'desktop'}-dark-settings-ops`);

    await page.getByTestId('theme-light-btn').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await assertZeroAxeViolations(page, `${isMobile ? 'mobile' : 'desktop'}-light-settings-ops`);

    await page.getByTestId('color-blind-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('data-color-blind', 'true');
    await assertZeroAxeViolations(
      page,
      `${isMobile ? 'mobile' : 'desktop'}-light-colorblind-settings-ops`,
    );

    await page.getByTestId('theme-dark-btn').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await assertZeroAxeViolations(
      page,
      `${isMobile ? 'mobile' : 'desktop'}-dark-colorblind-settings-ops`,
    );

    await page.getByTestId('color-blind-toggle').click();
    expect(errors).toEqual([]);
  });

  test('audits 390x844 mobile viewport across all active screens for zero horizontal overflow and >= 44px touch targets', async ({
    page,
  }, testInfo) => {
    test.skip(!testInfo.project.name.includes('mobile'), 'Mobile viewport sweep only');

    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        errors.push(`console.error: ${msg.text()}`);
      }
    });

    await page.goto('/#/chart');
    await expect(page.getByTestId('mobile-bottom-tab-bar')).toBeVisible();

    // Primary mobile touch target audit (>= 44x44px)
    await assertMinTouchTarget(page, 'mobile-estop-button');
    await assertMinTouchTarget(page, 'mobile-tab-overview');
    await assertMinTouchTarget(page, 'mobile-tab-chart');
    await assertMinTouchTarget(page, 'mobile-tab-signals');
    await assertMinTouchTarget(page, 'mobile-tab-journal');
    await assertMinTouchTarget(page, 'mobile-tab-more');
    await assertNoHorizontalOverflow(page, 'chart');

    // Primary tabs
    const primaryTabs: Array<{ tab: string; testId: string; label: string }> = [
      { tab: 'mobile-tab-overview', testId: 'overview-screen', label: 'overview' },
      { tab: 'mobile-tab-signals', testId: 'signal-details-screen', label: 'signals' },
      { tab: 'mobile-tab-journal', testId: 'journal-screen', label: 'journal' },
    ];

    for (const item of primaryTabs) {
      await page.getByTestId(item.tab).click();
      await expect(page.getByTestId(item.testId)).toBeVisible();
      await assertNoHorizontalOverflow(page, item.label);
    }

    // More sheet screens
    const moreScreens: Array<{ item: string; testId: string; label: string }> = [
      { item: 'mobile-more-alerts', testId: 'alerts-screen', label: 'alerts' },
      { item: 'mobile-more-strategy', testId: 'strategy-builder-screen', label: 'strategy' },
      { item: 'mobile-more-backtest', testId: 'backtesting-screen', label: 'backtest' },
      { item: 'mobile-more-paper', testId: 'paper-trading-screen', label: 'paper' },
      { item: 'mobile-more-execution', testId: 'execution-controls-screen', label: 'execution' },
      { item: 'mobile-more-settings', testId: 'settings-screen', label: 'settings' },
    ];

    for (const entry of moreScreens) {
      await page.getByTestId('mobile-tab-more').click();
      await expect(page.getByTestId('mobile-more-sheet')).toBeVisible();
      await page.getByTestId(entry.item).click();
      await expect(page.getByTestId(entry.testId)).toBeVisible();
      await assertNoHorizontalOverflow(page, entry.label);
      if (entry.label === 'execution') {
        await page.getByTestId('execution-workspace-tab-turbo').click();
        await expect(page.getByTestId('turbo-controls-panel')).toBeVisible();
        await assertNoHorizontalOverflow(page, 'execution-turbo');
      }
    }

    await assertMinTouchTarget(page, 'create-verified-backup-btn');
    await assertMinTouchTarget(page, 'refresh-system-ops-btn');
    expect(errors).toEqual([]);
  });

  test('shows offline read-only banner when context goes offline and disables mutating actions cleanly', async ({
    context,
    page,
  }) => {
    const errors: string[] = [];
    let allowOfflineNetworkErrors = false;
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        if (
          allowOfflineNetworkErrors &&
          (msg.text().includes('ERR_INTERNET_DISCONNECTED') ||
            msg.text().includes('Failed to fetch'))
        ) {
          return;
        }
        errors.push(`console.error: ${msg.text()}`);
      }
    });

    await page.goto('/#/settings');
    await expect(page.getByTestId('settings-screen')).toBeVisible();
    await expect(page.getByTestId('create-verified-backup-btn')).toBeEnabled();

    allowOfflineNetworkErrors = true;
    await context.setOffline(true);

    await expect(page.getByTestId('offline-readonly-banner')).toBeVisible();
    await expect(page.getByTestId('create-verified-backup-btn')).toBeDisabled();
    await expect(page.getByTestId('settings-system-ops-card')).toBeVisible();

    await context.setOffline(false);
    await expect(page.getByTestId('offline-readonly-banner')).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});

test.describe('LIQORA Slice 10C Remote Owner Auth E2E (Mocked Auth Routes)', () => {
  test.use({ serviceWorkers: 'block' });

  test('renders 401 remote-auth Sign In gate and unlocks cleanly without leaking secrets', async ({
    page,
  }) => {
    const errors: string[] = [];
    let allowExpected401 = true;
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        if (allowExpected401 && msg.text().includes('status of 401')) {
          return;
        }
        errors.push(`console.error: ${msg.text()}`);
      }
    });

    let authenticated = false;
    const ownerPassphrase = 'liqora-e2e-owner-passphrase';

    await page.route('**/api/v1/auth/session', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          data: {
            authenticated,
            authRequired: true,
            lanModeEnabled: true,
            trustProxyTls: true,
            allowInsecureLanHttp: false,
            pinConfigured: true,
            bindingAddress: '0.0.0.0:8787',
            sessionId: authenticated ? 'ses_e2e_remote' : null,
            expiresUtcMs: authenticated ? Date.now() + 3_600_000 : null,
          },
          meta: {
            requestId: 'req_01JEZ9W8R0A7V5T4Q3N2M1K0J9',
            serverTimeUtcMs: Date.now(),
          },
        }),
      });
    });

    await page.route('**/api/v1/auth/pin', async (route) => {
      const payload = route.request().postDataJSON() as { passphrase?: string };
      if (payload?.passphrase !== ownerPassphrase) {
        await route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: false,
            error: {
              code: 'UNAUTHORIZED',
              message: 'Invalid PIN or passphrase.',
              requestId: 'req_01JEZ9W8R0A7V5T4Q3N2M1K0J9',
            },
          }),
        });
        return;
      }
      authenticated = true;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          data: {
            authenticated: true,
            sessionId: 'ses_e2e_remote',
            expiresUtcMs: Date.now() + 3_600_000,
          },
          meta: {
            requestId: 'req_01JEZ9W8R0A7V5T4Q3N2M1K0J9',
            serverTimeUtcMs: Date.now(),
          },
        }),
      });
    });

    await page.route('**/api/v1/auth/logout', async (route) => {
      authenticated = false;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          data: { revoked: true },
          meta: {
            requestId: 'req_01JEZ9W8R0A7V5T4Q3N2M1K0J9',
            serverTimeUtcMs: Date.now(),
          },
        }),
      });
    });

    await page.goto('/#/settings');
    await expect(page.getByTestId('owner-auth-gate')).toBeVisible();
    await assertZeroAxeViolations(page, 'remote-auth-gate');

    // Wrong passphrase triggers 401 error message
    await page.getByTestId('owner-passphrase-input').fill('wrong-secret');
    await page.getByTestId('owner-sign-in-btn').click();
    await expect(page.getByTestId('owner-auth-error')).toContainText('Invalid PIN or passphrase');

    allowExpected401 = false;
    await page.getByTestId('owner-passphrase-input').fill(ownerPassphrase);
    await page.getByTestId('owner-sign-in-btn').click();

    await expect(page.getByTestId('settings-screen')).toBeVisible();
    await expect(page.getByTestId('remote-session-controls')).toContainText('ses_e2e_remote');

    // Ensure passphrase never leaked into localStorage or sessionStorage
    const storageDump = await page.evaluate(() => ({
      local: JSON.stringify(window.localStorage),
      session: JSON.stringify(window.sessionStorage),
    }));
    expect(storageDump.local).not.toContain(ownerPassphrase);
    expect(storageDump.session).not.toContain(ownerPassphrase);

    // Sign out re-locks gate
    await page.getByTestId('auth-sign-out-btn').click();
    await expect(page.getByTestId('owner-auth-gate')).toBeVisible();
    expect(errors).toEqual([]);
  });
});
