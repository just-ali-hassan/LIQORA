import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

async function assertZeroAxeViolations(page: Page, label: string) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(results.violations, `WCAG 2.2 AA violations in ${label}`).toEqual([]);
}

const HASH_STRATEGY = 'a'.repeat(64);
const HASH_POLICY_MOCK = 'b'.repeat(64);

function buildMockedTurboStatus(options: {
  status: 'DISARMED' | 'ARMED' | 'AUTO_DISARMED';
  disarmReason?: string | null;
  nowUtcMs: number;
}) {
  return {
    state: {
      status: options.status,
      armedAtUtc: options.status === 'ARMED' ? options.nowUtcMs - 30_000 : null,
      expiresAtUtc: options.status === 'ARMED' ? options.nowUtcMs + 14_370_000 : null,
      disarmedAtUtc: options.status === 'AUTO_DISARMED' ? options.nowUtcMs : null,
      disarmReason: options.disarmReason ?? null,
      pinnedPolicyHash: options.status === 'ARMED' ? HASH_POLICY_MOCK : null,
      dailyWindowDateUtc: '2026-12-15',
      ordersDispatchedToday: options.status === 'ARMED' ? 1 : 0,
      lastOrderAtUtcBySymbol: {},
      lastDispatchedClientOrderId:
        options.status === 'ARMED' ? 'lq-01J0000000000000000000TB99' : null,
      sequence: 5,
    },
    policy: {
      allowedSymbols: ['BTCUSDT', 'ETHUSDT'],
      allowedTimeframes: ['15m', '1h'],
      minGrade: 'A',
      pinnedStrategyId: 'smc-ict-baseline',
      pinnedStrategyVersion: 1,
      pinnedStrategyHash: HASH_STRATEGY,
      maxOrdersPerDay: 2,
      maxConsecutiveLosses: 2,
      cooldownMinutes: 30,
      maxRiskPerTradePct: 0.5,
      maxDailyLossPct: 2,
      executionTarget: 'testnet',
      armTtlMs: 14_400_000,
      soakGate: {
        soakDaysCompleted: 14.5,
        completedApprovalTrades: 21,
        unrecoveredUnknownOrders: 0,
        riskLimitBypasses: 0,
        auditChainFailures: 0,
        eStopInterruptionPassed: true,
        tiltAuditVerified: true,
        ownerAttestedAtUtc: options.nowUtcMs,
      },
      armingAttestation: {
        confirmationPhrase: options.status === 'ARMED' ? 'TURBO' : null,
        attestedByOwner: options.status === 'ARMED',
        attestedAtUtc: options.status === 'ARMED' ? options.nowUtcMs : null,
      },
    },
    policyHash: HASH_POLICY_MOCK,
    soakGate: {
      soakDaysCompleted: 14.5,
      minSoakDaysRequired: 14,
      completedApprovalTrades: 21,
      minApprovalTradesRequired: 20,
      earliestApprovalTradeUtcMs: options.nowUtcMs - 15 * 86_400_000,
      latestApprovalTradeUtcMs: options.nowUtcMs - 3_600_000,
      unrecoveredUnknownOrders: 0,
      riskLimitBypasses: 0,
      auditChainFailures: 0,
      eStopInterruptionPassed: true,
      tiltAuditVerified: true,
      ownerAttestedAtUtc: options.nowUtcMs,
      eligible: true,
      unmetReasons: [],
    },
    activeStrategy: {
      strategyId: 'smc-ict-baseline',
      strategyVersion: 1,
      strategyHash: HASH_STRATEGY,
      isEnabled: true,
    },
    liveTradingEnabled: false,
    binanceTestnetEnabled: true,
    turboFeatureFlagEnabled: true,
    recentEvaluations: [
      {
        id: '01J0000000000000000000TE99',
        idempotencyKey: 'lq-01J0000000000000000000TB99',
        dedupKey: 'BTCUSDT:15m:1765814400000',
        signalId: 'sig-e2e-1',
        symbol: 'BTCUSDT',
        timeframe: '15m',
        candleCloseTimeUtc: options.nowUtcMs - 60_000,
        strategyId: 'smc-ict-baseline',
        strategyVersion: 1,
        strategyHash: HASH_STRATEGY,
        policyHash: HASH_POLICY_MOCK,
        executionTarget: 'testnet',
        verdict: 'ALLOW_AUTO_DISPATCH',
        outcome: 'DISPATCHED',
        disarmReason: null,
        blockReasons: [],
        riskVetoes: [],
        liveOrderId: '01J0000000000000000000E099',
        brokerOrderId: '700099',
        detail: 'Broker FILLED (700099)',
        evaluatedAtUtc: options.nowUtcMs - 60_000,
        createdAtUtc: options.nowUtcMs - 60_000,
      },
    ],
  };
}

test.describe('LIQORA Phase 9 Exit Gate: Turbo Execution Controls E2E (WCAG 2.2 AA)', () => {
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
    const safetyRes = await page.request.get('/api/v1/safety/state');
    if (safetyRes.ok()) {
      const safetyJson = (await safetyRes.json()) as {
        data?: {
          paper?: { emergencyStopEngaged?: boolean };
          live?: { emergencyStopEngaged?: boolean };
        };
      };
      if (
        safetyJson.data?.paper?.emergencyStopEngaged ||
        safetyJson.data?.live?.emergencyStopEngaged
      ) {
        await page.request.post('/api/v1/safety/emergency-stop/disarm', {
          data: {
            confirmationPhrase: 'DISARM',
            reason: 'Phase 9 E2E clean baseline',
          },
        });
      }
    }
    await page.request.post('/api/v1/turbo/disarm', {
      data: { reason: 'Phase 9 E2E baseline disarm' },
    });
    await page.request.put('/api/v1/turbo/policy', {
      data: {
        allowedSymbols: ['BTCUSDT', 'ETHUSDT'],
        allowedTimeframes: ['15m', '1h'],
        minGrade: 'A',
        maxOrdersPerDay: 3,
        maxConsecutiveLosses: 2,
        cooldownMinutes: 30,
        maxRiskPerTradePct: 0.5,
        maxDailyLossPct: 2.0,
        executionTarget: 'testnet',
        armTtlMs: 14_400_000,
      },
    });
  });

  test('verifies soak-gate refusal, policyHash update, two-step Arm modal, instant Disarm, E-Stop AUTO_DISARMED, and WCAG 2.2 AA across Dark, Light, and Color-Blind themes', async ({
    page,
  }, testInfo) => {
    const errors: string[] = [];
    let allowExpected422 = false;
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        if (allowExpected422 && msg.text().includes('status of 422')) {
          return;
        }
        errors.push(`console.error: ${msg.text()}`);
      }
    });

    const isMobile = testInfo.project.name.includes('mobile');
    const scopeLabel = isMobile ? 'mobile' : 'desktop';

    await page.goto('/');
    await expect(page.getByTestId('safety-status-bar')).toBeVisible();
    await expect(page.getByTestId('status-lock-chip')).toHaveText(/EXEC LOCKED/);

    // 1. Navigate to Execution Controls -> Turbo Execution tab
    if (!isMobile) {
      await page.getByTestId('nav-rail-execution').click();
    } else {
      await page.getByTestId('mobile-tab-more').click();
      await page.getByTestId('mobile-more-execution').click();
    }

    await expect(page.getByTestId('execution-controls-screen')).toBeVisible();
    await page.getByTestId('execution-workspace-tab-turbo').click();
    await expect(page.getByTestId('turbo-controls-panel')).toBeVisible();
    await expect(page.getByTestId('turbo-phase-badge')).toHaveText('Phase 9');
    await expect(page.getByTestId('turbo-status-badge')).toContainText('DISARMED');
    await expect(page.getByTestId('turbo-live-lock-badge')).toContainText(
      'EXEC LOCKED · LIVE_TRADING_ENABLED=false',
    );
    await expect(page.getByTestId('turbo-soak-gate-status')).toHaveText('SOAK GATE UNMET');
    await expect(page.getByTestId('turbo-soak-trades-count')).toHaveText('0 / 20');

    await assertZeroAxeViolations(page, `${scopeLabel}-dark-turbo`);

    // 2. Verify PROD LOCKED guard stays locked (403 LIVE_LOCKED)
    await page.getByTestId('turbo-target-live-locked-btn').click();
    await expect(page.getByTestId('turbo-action-error')).toContainText('403 LIVE_LOCKED');

    // 3. Unmet soak gate rejects arming cleanly via Two-Step Modal (Cancel focused first)
    await page.getByTestId('turbo-arm-open-btn').click();
    const unmetModal = page.getByTestId('arm-turbo-confirm-modal');
    await expect(unmetModal).toBeVisible();
    await expect(unmetModal.getByTestId('arm-turbo-cancel-btn')).toBeFocused();
    await expect(unmetModal.getByTestId('arm-turbo-soak-warning')).toContainText('SOAK GATE UNMET');
    await unmetModal.getByTestId('arm-turbo-phrase-input').fill('TURBO');
    allowExpected422 = true;
    await unmetModal.getByTestId('arm-turbo-submit-btn').click();
    await expect(unmetModal.getByTestId('arm-turbo-error')).toContainText('SOAK_GATE_UNMET');
    allowExpected422 = false;
    await unmetModal.getByTestId('arm-turbo-cancel-btn').click();
    await expect(unmetModal).toHaveCount(0);

    // 4. Save bounded policy edits and confirm policyHash updates cleanly
    let mockEligible = false;
    let mockStatus: 'DISARMED' | 'ARMED' | 'AUTO_DISARMED' = 'DISARMED';
    let mockDisarmReason: string | null = null;

    await page.route('**/api/v1/turbo/**', async (route) => {
      if (!mockEligible) {
        await route.continue();
        return;
      }
      const url = route.request().url();
      const method = route.request().method().toUpperCase();
      const now = Date.now();

      if (url.includes('/api/v1/turbo/status') && method === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            data: buildMockedTurboStatus({
              status: mockStatus,
              disarmReason: mockDisarmReason,
              nowUtcMs: now,
            }),
            meta: { requestId: 'req_01JEZ9W8R0A7V5T4Q3N2M1K0J9', serverTimeUtcMs: now },
          }),
        });
        return;
      }

      if (url.includes('/api/v1/turbo/evaluations') && method === 'GET') {
        const snapshot = buildMockedTurboStatus({
          status: mockStatus,
          disarmReason: mockDisarmReason,
          nowUtcMs: now,
        });
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            data: { items: snapshot.recentEvaluations },
            meta: { requestId: 'req_01JEZ9W8R0A7V5T4Q3N2M1K0J9', serverTimeUtcMs: now },
          }),
        });
        return;
      }

      if (url.includes('/api/v1/turbo/arm') && method === 'POST') {
        mockStatus = 'ARMED';
        mockDisarmReason = null;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            data: buildMockedTurboStatus({ status: 'ARMED', nowUtcMs: now }),
            meta: { requestId: 'req_01JEZ9W8R0A7V5T4Q3N2M1K0J9', serverTimeUtcMs: now },
          }),
        });
        return;
      }

      if (url.includes('/api/v1/turbo/disarm') && method === 'POST') {
        mockStatus = 'DISARMED';
        mockDisarmReason = 'MANUAL_DISARM';
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            data: buildMockedTurboStatus({
              status: 'DISARMED',
              disarmReason: 'MANUAL_DISARM',
              nowUtcMs: now,
            }),
            meta: { requestId: 'req_01JEZ9W8R0A7V5T4Q3N2M1K0J9', serverTimeUtcMs: now },
          }),
        });
        return;
      }

      await route.continue();
    });

    const initialPolicyHashText = await page.getByTestId('turbo-policy-hash').innerText();
    await page.getByTestId('turbo-max-orders-input').fill('2');
    const postPolicyRefreshPromise = page.waitForResponse(
      (res) => res.url().includes('/api/v1/turbo/status') && res.request().method() === 'GET',
    );
    await page.getByTestId('turbo-save-policy-btn').click();
    await expect(page.getByTestId('turbo-policy-hash')).not.toHaveText(initialPolicyHashText);
    await postPolicyRefreshPromise;
    await expect(page.getByTestId('turbo-refresh-btn')).toBeEnabled();

    // 5. With deterministic mocked eligible soak-gate / arming responses (zero live network):
    //    complete Two-Step Arm modal -> ARMED + instant Disarm -> re-arm -> E-Stop -> AUTO_DISARMED
    mockEligible = true;

    page.on('response', (res) => {
      if (
        res.url().includes('/api/v1/safety/emergency-stop') &&
        res.request().method().toUpperCase() === 'POST' &&
        !res.url().includes('/disarm')
      ) {
        mockStatus = 'AUTO_DISARMED';
        mockDisarmReason = 'E_STOP_ACTIVE';
      }
    });

    await page.getByTestId('turbo-refresh-btn').click();
    await expect(page.getByTestId('turbo-soak-gate-status')).toHaveText('SOAK GATE MET');
    await expect(page.getByTestId('turbo-evaluations-log')).toContainText('ALLOW_AUTO_DISPATCH');
    await expect(page.getByTestId('turbo-evaluations-log')).toContainText(
      'lq-01J0000000000000000000TB99',
    );

    // Arm via two-step modal -> ARMED + instant Disarm
    await page.getByTestId('turbo-arm-open-btn').click();
    const armedModal = page.getByTestId('arm-turbo-confirm-modal');
    await expect(armedModal.getByTestId('arm-turbo-cancel-btn')).toBeFocused();
    await armedModal.getByTestId('arm-turbo-phrase-input').fill('TURBO');
    await armedModal.getByTestId('arm-turbo-submit-btn').click();
    await expect(armedModal).toHaveCount(0);

    await expect(page.getByTestId('turbo-status-badge')).toContainText('ARMED');
    await expect(page.getByTestId('turbo-ttl-countdown')).toBeVisible();
    await expect(page.getByTestId('turbo-disarm-btn')).toBeVisible();
    if (!isMobile) {
      await expect(page.getByTestId('status-turbo-badge')).toContainText('TURBO ARMED');
    }

    // Instant 1-tap Disarm
    await page.getByTestId('turbo-disarm-btn').click();
    await expect(page.getByTestId('turbo-status-badge')).toContainText('DISARMED');

    // Re-arm and trigger 1-click Emergency Stop -> AUTO_DISARMED (E_STOP_ACTIVE)
    await page.getByTestId('turbo-arm-open-btn').click();
    const rearmModal = page.getByTestId('arm-turbo-confirm-modal');
    await rearmModal.getByTestId('arm-turbo-phrase-input').fill('TURBO');
    await rearmModal.getByTestId('arm-turbo-submit-btn').click();
    await expect(rearmModal).toHaveCount(0);
    await expect(page.getByTestId('turbo-status-badge')).toContainText('ARMED');

    await page.getByTestId('turbo-estop-btn').click();
    await expect(page.getByTestId('estop-banner')).toBeVisible();
    await expect(page.getByTestId('turbo-status-badge')).toContainText('AUTO_DISARMED');
    await expect(page.getByTestId('turbo-auto-disarmed-banner')).toContainText('E_STOP_ACTIVE');

    // Disarm Emergency Stop cleanly
    await page.getByTestId('turbo-estop-disarm-btn').click();
    await page.getByTestId('disarm-phrase-input').fill('DISARM');
    await page.getByTestId('disarm-reason-input').fill(`Verified Phase 9 E2E ${scopeLabel}`);
    await page.getByTestId('disarm-submit-btn').click();
    await expect(page.getByTestId('estop-banner')).toHaveCount(0);

    await page.unroute('**/api/v1/turbo/**');

    // 6. Verify Light + Color-Blind WCAG 2.2 AA on Desktop, and touch target >= 44px on Mobile
    if (!isMobile) {
      await page.getByTestId('nav-rail-settings').click();
      await page.getByTestId('theme-light-btn').click();
      await page.getByTestId('nav-rail-execution').click();
      await page.getByTestId('execution-workspace-tab-turbo').click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      await assertZeroAxeViolations(page, 'desktop-light-turbo');

      await page.getByTestId('nav-rail-settings').click();
      await page.getByTestId('color-blind-toggle').click();
      await page.getByTestId('nav-rail-execution').click();
      await page.getByTestId('execution-workspace-tab-turbo').click();
      await expect(page.locator('html')).toHaveAttribute('data-color-blind', 'true');
      await assertZeroAxeViolations(page, 'desktop-light-colorblind-turbo');

      // Reset back to dark + default palette
      await page.getByTestId('nav-rail-settings').click();
      await page.getByTestId('theme-dark-btn').click();
      await page.getByTestId('color-blind-toggle').click();
    } else {
      const estopBox = await page.getByTestId('turbo-estop-btn').boundingBox();
      expect(estopBox?.height ?? 0).toBeGreaterThanOrEqual(44);
      expect(estopBox?.width ?? 0).toBeGreaterThanOrEqual(44);
    }

    const bodyText = await page.locator('body').innerText();
    expect(bodyText).not.toMatch(/\bLIVE\b/);
    expect(errors).toEqual([]);
  });
});
