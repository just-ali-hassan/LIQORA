import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

async function assertZeroAxeViolations(page: Page, label: string) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(results.violations, `WCAG 2.2 AA violations in ${label}`).toEqual([]);
}

test.describe('LIQORA Phase 8 Exit Gate: Approval & Execution UI E2E (WCAG 2.2 AA)', () => {
  test.beforeEach(async ({ page }) => {
    // Ensure clean baseline: dark theme, E-Stop disarmed if needed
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
            reason: 'Phase 8 E2E clean baseline',
          },
        });
      }
    }
    const pendingRes = await page.request.get('/api/v1/approvals?status=PENDING');
    if (pendingRes.ok()) {
      const pendingJson = (await pendingRes.json()) as {
        data?: { items?: Array<{ id: string }> };
      };
      for (const item of pendingJson.data?.items ?? []) {
        await page.request.post(`/api/v1/approvals/${item.id}/reject`, {
          data: { reason: 'Phase 8 E2E baseline cleanup' },
        });
      }
    }
  });

  test('completes risk preview, reject, two-step approval modal, E-Stop preemption, and WCAG 2.2 AA across Dark, Light, and Color-Blind themes', async ({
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
    const scopeLabel = isMobile ? 'mobile' : 'desktop';

    await page.goto('/');
    await expect(page.getByTestId('safety-status-bar')).toBeVisible();
    await expect(page.getByTestId('status-lock-chip')).toHaveText(/EXEC LOCKED/);

    // 1. Navigate to Execution & Approvals
    if (!isMobile) {
      await page.getByTestId('nav-rail-execution').click();
    } else {
      await page.getByTestId('mobile-tab-more').click();
      await page.getByTestId('mobile-more-execution').click();
    }

    await expect(page.getByTestId('execution-controls-screen')).toBeVisible();
    await expect(page.getByTestId('execution-phase-badge')).toHaveText('Phase 8');
    await expect(page.getByTestId('execution-live-lock-badge')).toContainText(
      'EXEC LOCKED · LIVE_TRADING_ENABLED=false',
    );
    await expect(page.getByTestId('execution-testnet-badge')).toContainText(
      'TESTNET / SANDBOX · ACTIVE',
    );
    await expect(page.getByTestId('execution-provenance-badge')).toContainText('MOCK DATA');

    await assertZeroAxeViolations(page, `${scopeLabel}-dark-execution`);

    // 2. Verify locked production target guard never unlocks
    await page.getByTestId('execution-target-locked-prod').click();
    await expect(page.getByTestId('execution-action-error')).toContainText('403 LIVE_LOCKED');

    // 3. Risk Engine preview veto on MIN_RR_VIOLATION
    await page.getByTestId('execution-symbol-select').selectOption('BTCUSDT');
    await page.getByTestId('execution-side-BUY').click();
    await page.getByTestId('execution-type-LIMIT').click();
    await page.getByTestId('execution-entry-input').fill('90000.00');
    await page.getByTestId('execution-sl-input').fill('88000.00');
    await page.getByTestId('execution-tp-input').fill('91000.00');
    await page.getByTestId('execution-preview-risk-btn').click();
    await expect(page.getByTestId('execution-risk-verdict-badge')).toHaveText('VETOED');
    await expect(page.getByTestId('execution-risk-veto-codes')).toContainText('MIN_RR_VIOLATION');

    // 4. Preview valid setup (ALLOWED) and create Pending Ticket #1 -> Reject with reason
    await page.getByTestId('execution-tp-input').fill('95000.00');
    await page.getByTestId('execution-preview-risk-btn').click();
    await expect(page.getByTestId('execution-risk-verdict-badge')).toHaveText('ALLOWED');
    await expect(page.getByTestId('execution-risk-veto-codes')).toHaveCount(0);

    await page.getByTestId('execution-create-ticket-btn').click();
    const firstTicketCard = page.locator('[data-testid^="approval-ticket-card-"]').first();
    await expect(firstTicketCard).toBeVisible();
    await expect(firstTicketCard).toContainText('TESTNET / SANDBOX');
    await expect(firstTicketCard).toContainText(/TTL/);

    await firstTicketCard
      .locator('[data-testid^="approval-reject-reason-"]')
      .fill(`E2E ${scopeLabel} manual reject`);
    await firstTicketCard.locator('[data-testid^="approval-reject-btn-"]').click();
    await expect(page.getByTestId('execution-pending-empty')).toBeVisible();

    await page.getByTestId('execution-tab-history').click();
    await expect(page.getByTestId('execution-ticket-history')).toContainText('REJECTED');
    await page.getByTestId('execution-tab-pending').click();

    // 5. Draft Ticket #2 -> Mandatory Two-Step Human Confirmation Modal -> Mocked Testnet Dispatch
    await page.getByTestId('execution-create-ticket-btn').click();
    const secondTicketCard = page.locator('[data-testid^="approval-ticket-card-"]').first();
    await expect(secondTicketCard).toBeVisible();

    await secondTicketCard.locator('[data-testid^="approval-review-btn-"]').click();
    const modal = page.getByTestId('approval-confirm-modal');
    await expect(modal).toBeVisible();
    await expect(modal.getByTestId('approval-confirm-target-badge')).toContainText(
      'TESTNET / SANDBOX',
    );
    await expect(modal.getByTestId('approval-confirm-lock-badge')).toContainText(
      'EXEC LOCKED · LIVE_TRADING_ENABLED=false',
    );
    await expect(modal.getByTestId('approval-confirm-hash')).toHaveText(/^[0-9a-f]{64}$/);
    await expect(modal.getByTestId('approval-confirm-idempotency')).toHaveText(/^lq-/);

    // Intercept ONLY the Testnet broker dispatch endpoint so CI performs zero live network calls
    await page.route('**/api/v1/approvals/*/approve', async (route) => {
      const url = route.request().url();
      const match = /\/api\/v1\/approvals\/([0-9A-HJKMNP-TV-Z]{26})\/approve/.exec(url);
      const ticketId = match?.[1] ?? '01J0000000000000000000AT01';
      const idempKey =
        route.request().headers()['idempotency-key'] ?? 'lq-01J0000000000000000000TK01';
      const reqBody = JSON.parse(route.request().postData() ?? '{}') as { approvalHash?: string };
      const now = Date.now();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          data: {
            idempotentReplay: false,
            ticket: {
              id: ticketId,
              idempotencyKey: idempKey,
              signalId: null,
              strategyId: 'smc-ict-baseline',
              symbol: 'BTCUSDT',
              side: 'BUY',
              orderType: 'LIMIT',
              entryPrice: '90000.00',
              stopLoss: '88000.00',
              takeProfit: '95000.00',
              quantity: '0.0450',
              riskAmount: '90.00',
              riskPercent: 0.9,
              executionTarget: 'testnet',
              status: 'FILLED',
              createdAtUtc: now - 2000,
              expiresAtUtc: now + 28000,
              approvedAtUtc: now,
              dispatchedAtUtc: now,
              terminalAtUtc: now,
              decisionReason: null,
              filledQuantity: '0.0450',
              brokerOrderId: '400999',
              riskSnapshot: {
                equity: '10000.00',
                openRiskPercent: 0,
                dailyLossPercent: 0,
                drawdownPercent: 0,
                openPositionsCount: 0,
                symbolExposurePercent: 40.5,
                worstCaseLossAmount: '90.00',
                notionalExposure: '4050.00',
                rrRatio: 2.5,
                feedState: 'HEALTHY',
                evaluatedAtUtc: now,
              },
              approvalHash: reqBody.approvalHash ?? 'a'.repeat(64),
            },
            order: {
              id: '01J0000000000000000000E099',
              accountId: '01J0000000000000000000EA99',
              approvalRequestId: ticketId,
              clientOrderId: idempKey,
              brokerOrderId: '400999',
              executionTarget: 'testnet',
              provider: 'binance-spot-testnet',
              strategyId: 'smc-ict-baseline',
              symbol: 'BTCUSDT',
              side: 'BUY',
              orderType: 'LIMIT',
              qty: '0.0450',
              entryPrice: '90000.00',
              slPrice: '88000.00',
              tpPrice: '95000.00',
              filledQty: '0.0450',
              avgFillPrice: '90000.00',
              payloadHash: reqBody.approvalHash ?? 'a'.repeat(64),
              mode: 'APPROVAL',
              status: 'FILLED',
              rejectReason: null,
              reconciliationNote: null,
              createdUtcMs: now,
              updatedUtcMs: now,
            },
            fills: [
              {
                id: '01J0000000000000000000EF99',
                orderId: '01J0000000000000000000E099',
                brokerFillId: '9009991',
                executionTarget: 'testnet',
                symbol: 'BTCUSDT',
                side: 'BUY',
                price: '90000.00',
                qty: '0.0450',
                fee: '0.0450',
                feeAsset: 'USDT',
                filledUtcMs: now,
              },
            ],
          },
          meta: {
            requestId: 'req_01JEZ9W8R0A7V5T4Q3N2M1K0J9',
            serverTimeUtcMs: now,
          },
        }),
      });
    });

    await modal.getByTestId('approval-confirm-submit-btn').click();
    await expect(modal).toHaveCount(0);
    await expect(page.getByTestId('execution-orders-table')).toContainText('FILLED');
    await expect(page.getByTestId('execution-fills-table')).toContainText('9009991');
    await page.unroute('**/api/v1/approvals/*/approve');

    // 6. Draft Ticket #3, then trigger 1-click Emergency Stop -> atomically cancels pending ticket & locks creation
    await page.getByTestId('execution-create-ticket-btn').click();
    await expect(page.locator('[data-testid^="approval-ticket-card-"]')).toHaveCount(1);

    await page.getByTestId('execution-estop-btn').click();
    await expect(page.getByTestId('execution-estop-alert')).toBeVisible();
    await expect(page.getByTestId('estop-banner')).toBeVisible();
    await expect(page.getByTestId('execution-pending-empty')).toBeVisible();
    await expect(page.getByTestId('execution-create-ticket-btn')).toBeDisabled();

    // Disarm via typed confirmation modal
    await page.getByTestId('execution-disarm-btn').click();
    await expect(page.getByTestId('disarm-dialog')).toBeVisible();
    await page.getByTestId('disarm-phrase-input').fill('DISARM');
    await page.getByTestId('disarm-reason-input').fill(`Verified Phase 8 E2E ${scopeLabel}`);
    await page.getByTestId('disarm-submit-btn').click();
    await expect(page.getByTestId('estop-banner')).toHaveCount(0);
    await expect(page.getByTestId('execution-create-ticket-btn')).toBeEnabled();

    // 7. Verify Light + Color-Blind WCAG 2.2 AA on Desktop, and touch target >= 44px on Mobile
    if (!isMobile) {
      await page.getByTestId('nav-rail-settings').click();
      await page.getByTestId('theme-light-btn').click();
      await page.getByTestId('nav-rail-execution').click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      await assertZeroAxeViolations(page, 'desktop-light-execution');

      await page.getByTestId('nav-rail-settings').click();
      await page.getByTestId('color-blind-toggle').click();
      await page.getByTestId('nav-rail-execution').click();
      await expect(page.locator('html')).toHaveAttribute('data-color-blind', 'true');
      await assertZeroAxeViolations(page, 'desktop-light-colorblind-execution');

      // Reset back to dark + default palette
      await page.getByTestId('nav-rail-settings').click();
      await page.getByTestId('theme-dark-btn').click();
      await page.getByTestId('color-blind-toggle').click();
    } else {
      const estopBox = await page.getByTestId('mobile-estop-button').boundingBox();
      expect(estopBox?.height ?? 0).toBeGreaterThanOrEqual(44);
      expect(estopBox?.width ?? 0).toBeGreaterThanOrEqual(44);
    }

    const bodyText = await page.locator('body').innerText();
    expect(bodyText).not.toMatch(/\bLIVE\b/);
    expect(errors).toEqual([]);
  });
});
