import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

// Valid 1x1 PNG image (passes backend PNG magic-byte verification and browser <img> decode)
const VALID_1X1_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

async function assertZeroAxeViolations(page: Page, label: string) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(results.violations, `WCAG 2.2 AA violations in ${label}`).toEqual([]);
}

test.describe('LIQORA Phase 7 Exit Gate: Trade Journal, Attachments, AI Review & Alerts E2E (WCAG 2.2 AA)', () => {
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
        reason: 'Phase 7 E2E clean baseline',
      },
    });
  });

  test('executes full Trade Journal, PNG attachment, AI review, Alert Rules, Telegram diagnostics, and WCAG 2.2 AA audits across Dark, Light, and Color-Blind themes', async ({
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

    // 1. Open a Paper Position so we can link a real persisted paperPositionId to our Journal entry
    if (!isMobile) {
      await page.getByTestId('nav-rail-paper').click();
    } else {
      await page.getByTestId('mobile-tab-more').click();
      await page.getByTestId('mobile-more-paper').click();
    }
    await expect(page.getByTestId('paper-trading-screen')).toBeVisible();
    await page.getByTestId('paper-autofill-btn').click();
    await page.getByTestId('paper-type-MARKET').click();
    await page.getByTestId('paper-submit-order-btn').click();
    await expect(page.locator('[data-testid^="close-paper-position-"]').first()).toBeVisible();

    const posRes = await page.request.get('/api/v1/paper/positions?status=OPEN');
    expect(posRes.ok()).toBe(true);
    const posBody = (await posRes.json()) as {
      ok: boolean;
      data: { items: Array<{ id: string }> };
    };
    const paperPositionId = posBody.data.items[0]?.id ?? '';
    expect(paperPositionId).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);

    // 2. Navigate to Trade Journal
    if (!isMobile) {
      await page.getByTestId('nav-rail-journal').click();
    } else {
      await page.getByTestId('mobile-tab-journal').click();
    }
    await expect(page.getByTestId('journal-screen')).toBeVisible();
    await assertZeroAxeViolations(page, `${scopeLabel}-dark-journal`);

    // 3. Create a Paper-linked Journal entry via drawer
    await page.getByTestId('journal-new-entry-btn').click();
    await expect(page.getByTestId('journal-form-drawer')).toBeVisible();

    await page.locator('#jf-env').selectOption('PAPER');
    await page.locator('#jf-symbol').fill('BTCUSDT');
    await page.getByTestId('journal-link-type-select').selectOption('PAPER');
    await page.getByTestId('journal-link-id-input').fill(paperPositionId);
    await page.locator('#jf-planned-entry').fill('94200.00');
    await page.locator('#jf-planned-sl').fill('93950.00');
    await page.locator('#jf-actual-entry').fill('94205.00');
    await page.locator('#jf-actual-pnl').fill('124.00');
    await page.locator('#jf-tags').fill('e2e-phase7, ny-am');
    await page.locator('#jf-owner').fill(`E2E ${scopeLabel} linked paper setup`);
    await page.getByTestId('journal-form-submit').click();

    await expect(page.getByTestId('journal-form-drawer')).toHaveCount(0);
    await expect(page.getByTestId('journal-linked-ref')).toContainText(
      `Linked Paper Position: ${paperPositionId}`,
    );

    // 4. Filter/Search Journal entries
    await page.getByTestId('journal-search-input').fill(`E2E ${scopeLabel} linked paper setup`);
    await expect(page.locator('[data-testid^="journal-entry-card-"]')).toHaveCount(1);
    await page.getByTestId('journal-search-input').fill('');

    // 5. Upload PNG screenshot attachment, verify preview <img> loads, then delete cleanly
    await page.getByTestId('journal-attachment-caption-input').fill('15m OB entry chart');
    await page.getByTestId('journal-attachment-input').setInputFiles({
      name: 'chart-entry.png',
      mimeType: 'image/png',
      buffer: VALID_1X1_PNG,
    });

    const attCard = page.locator('[data-testid^="journal-attachment-card-"]').first();
    await expect(attCard).toBeVisible();
    const attImg = attCard.locator('img');
    await expect(attImg).toBeVisible();
    await expect
      .poll(async () => attImg.evaluate((el: HTMLImageElement) => el.naturalWidth))
      .toBeGreaterThan(0);

    await attCard.locator('[data-testid^="journal-attachment-delete-"]').click();
    await expect(page.locator('[data-testid^="journal-attachment-card-"]')).toHaveCount(0);

    // 6. Request AI post-trade review -> verifies DETERMINISTIC ONLY provenance + caveat footer
    await page.getByTestId('journal-ai-review-btn').click();
    await expect(page.getByTestId('journal-ai-provider-badge')).toHaveText('DETERMINISTIC ONLY');
    await expect(page.getByTestId('journal-ai-caveat-footer')).toContainText(
      'Analysis only — not financial advice',
    );

    // 7. Navigate to Alerts via Header Indicator
    if (!isMobile) {
      await page.getByTestId('header-alerts-indicator').click();
    } else {
      await page.getByTestId('mobile-alerts-indicator').click();
    }
    await expect(page.getByTestId('alerts-screen')).toBeVisible();
    await assertZeroAxeViolations(page, `${scopeLabel}-dark-alerts`);

    // Verify Telegram outbound diagnostics (no secrets exposed)
    await expect(page.getByTestId('alerts-telegram-status')).toContainText('outbound-only-phase7');

    // 8. Create an Alert Rule, dispatch a test alert, verify unread badge & acknowledge
    const ruleName = `E2E Setup Alert ${scopeLabel}`;
    await page.getByTestId('alert-rule-name-input').fill(ruleName);
    await page.getByTestId('alert-rule-event-select').selectOption('SETUP_DETECTED');
    await page.getByTestId('alert-rule-symbols-input').fill('BTCUSDT');
    await page.getByTestId('alert-rule-cooldown-input').fill('0');
    await page.getByTestId('alert-rule-submit-btn').click();

    const createdRuleItem = page
      .locator('[data-testid^="alert-rule-item-"]')
      .filter({ hasText: ruleName })
      .first();
    await expect(createdRuleItem).toBeVisible();

    await page.getByTestId('alerts-test-btn').click();
    await expect(page.getByTestId('alerts-test-result')).toContainText('Dispatched to local feed');

    if (!isMobile) {
      await expect(page.getByTestId('header-alerts-unread-badge')).toBeVisible();
    } else {
      await expect(page.getByTestId('mobile-alerts-unread-badge')).toBeVisible();
    }

    // Toggle the created alert rule off and back on
    const ruleToggle = createdRuleItem.locator('[data-testid^="alert-rule-toggle-"]');
    await expect(ruleToggle).toHaveAttribute('aria-checked', 'true');
    await ruleToggle.click();
    await expect(ruleToggle).toHaveAttribute('aria-checked', 'false');
    await ruleToggle.click();
    await expect(ruleToggle).toHaveAttribute('aria-checked', 'true');

    // Acknowledge all unread alerts in feed so unread badge clears cleanly
    while ((await page.locator('[data-testid^="alert-ack-btn-"]').count()) > 0) {
      const nextAckBtn = page.locator('[data-testid^="alert-ack-btn-"]').first();
      const ackTestId = await nextAckBtn.getAttribute('data-testid');
      await nextAckBtn.click();
      if (ackTestId) {
        await expect(page.getByTestId(ackTestId)).toHaveCount(0);
      }
    }
    await expect(page.getByTestId('alerts-unread-summary')).toHaveText('0 Unread');
    if (!isMobile) {
      await expect(page.getByTestId('header-alerts-unread-badge')).toHaveCount(0);
    } else {
      await expect(page.getByTestId('mobile-alerts-unread-badge')).toHaveCount(0);
    }

    // Clean up created alert rule so repeated runs remain deterministic
    await createdRuleItem.locator('[data-testid^="alert-rule-delete-"]').click();

    // 9. Verify Light + Color-Blind WCAG 2.2 AA on Journal & Alerts (Desktop) & Safety invariants
    if (!isMobile) {
      await page.getByTestId('nav-rail-settings').click();
      await expect(page.getByTestId('settings-alerts-card')).toBeVisible();
      await page.getByTestId('theme-light-btn').click();
      await page.getByTestId('color-blind-toggle').click();

      await page.getByTestId('nav-rail-journal').click();
      await assertZeroAxeViolations(page, 'desktop-light-colorblind-journal');

      await page.getByTestId('nav-rail-alerts').click();
      await assertZeroAxeViolations(page, 'desktop-light-colorblind-alerts');

      await page.getByTestId('nav-rail-settings').click();
      await page.getByTestId('theme-dark-btn').click();
      await page.getByTestId('color-blind-toggle').click();

      await expect(page.getByTestId('estop-button')).toBeVisible();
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
