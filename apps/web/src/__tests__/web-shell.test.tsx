// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type SafetyStateResponse, type SystemStatus } from '@liqora/contracts';
import { App } from '../App.js';

function createMockSystemStatus(engaged = false): SystemStatus {
  return {
    mode: 'SIGNAL',
    liveTradingEnabled: false,
    autoTradingGate: false,
    emergencyStop: {
      engaged,
      closeOpenPositionsOnStop: false,
    },
    watchdog: {
      status: 'OK',
      storageIntegrity: 'OK',
      aiStatus: 'DETERMINISTIC_ONLY',
    },
    feeds: {
      BTCUSDT: {
        source: 'mock-seeded',
        isMock: true,
        feedState: 'HEALTHY',
        asOfUtcMs: 1_765_480_000_000,
      },
    },
    lanModeEnabled: false,
  };
}

function createMockSafetyState(engaged = false): SafetyStateResponse {
  const baseRisk = {
    scope: 'PAPER' as const,
    emergencyStopEngaged: engaged,
    emergencyStopReason: engaged ? 'Owner triggered 1-click Emergency Stop' : null,
    emergencyStopAtUtcMs: engaged ? 1_765_480_000_000 : null,
    closeOpenPositionsOnStop: false,
    dailyRealizedPnl: '0.00',
    dailyLossPct: 0,
    dailyTradeCount: 0,
    dailyWindowDateUtc: '2026-12-12',
    weeklyRealizedPnl: '0.00',
    weeklyLossPct: 0,
    weeklyWindowStartUtc: '2026-12-07',
    consecutiveLosses: 0,
    tiltLocked: false,
    tiltLockReason: null,
    tiltCooldownUntilUtcMs: null,
    updatedUtcMs: 1_765_480_000_000,
  };

  return {
    mode: 'SIGNAL',
    liveTradingEnabled: false,
    autoTradingGate: false,
    paper: baseRisk,
    live: { ...baseRisk, scope: 'LIVE' },
  };
}

function okJson(data: unknown) {
  return new Response(
    JSON.stringify({
      ok: true,
      data,
      meta: {
        requestId: 'req_01JEZ9W8R0A7V5T4Q3N2M1K0J9',
        serverTimeUtcMs: 1_765_480_000_000,
      },
    }),
    {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    },
  );
}

describe('LIQORA Slice 1C Web Shell', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState(null, '', '#/');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders SafetyStatusBar with SIGNAL MODE, MOCK DATA, HEALTHY feed, and never renders uppercase LIVE', () => {
    render(
      <App
        disableNetworkBootstrap
        initialSystemStatus={createMockSystemStatus(false)}
        initialSafetyState={createMockSafetyState(false)}
      />,
    );

    expect(screen.getByTestId('safety-status-bar')).toBeInTheDocument();
    expect(screen.getByTestId('status-mode-chip')).toHaveTextContent('SIGNAL MODE');
    expect(screen.getByTestId('status-source-badge')).toHaveTextContent('MOCK DATA');
    expect(screen.getByTestId('status-feed-chip')).toHaveTextContent('HEALTHY');
    expect(screen.getByTestId('status-lock-chip')).toHaveTextContent('EXEC LOCKED');
    expect(screen.getByTestId('chart-workspace-slot')).toBeInTheDocument();

    // Provenance honesty: uppercase "LIVE" must never appear in MOCK mode
    expect(document.body.textContent).not.toMatch(/\bLIVE\b/);
  });

  it('navigates all screens, renders active Execution Controls, and honors approvalExecutionEnabled=false placeholder', async () => {
    const user = userEvent.setup();
    render(
      <App
        disableNetworkBootstrap
        initialSystemStatus={createMockSystemStatus(false)}
        initialSafetyState={createMockSafetyState(false)}
      />,
    );

    await user.click(screen.getByTestId('nav-rail-overview'));
    expect(screen.getByTestId('overview-screen')).toBeInTheDocument();

    await user.click(screen.getByTestId('nav-rail-signals'));
    expect(screen.getByTestId('signal-details-screen')).toBeInTheDocument();
    expect(screen.getByTestId('signals-phase-badge')).toHaveTextContent('Phase 3');

    await user.click(screen.getByTestId('nav-rail-execution'));
    expect(screen.getByTestId('execution-controls-screen')).toBeInTheDocument();
    expect(screen.getByTestId('execution-phase-badge')).toHaveTextContent('Phase 8');

    cleanup();
    render(
      <App
        disableNetworkBootstrap
        approvalExecutionEnabled={false}
        initialSystemStatus={createMockSystemStatus(false)}
        initialSafetyState={createMockSafetyState(false)}
      />,
    );

    await user.click(screen.getByTestId('nav-rail-execution'));
    expect(screen.getByTestId('placeholder-screen-execution')).toBeInTheDocument();
    expect(screen.getByTestId('planned-badge-execution')).toHaveTextContent('Planned — Phase 8');

    await user.click(screen.getByTestId('back-to-chart-btn'));
    expect(screen.getByTestId('chart-workspace-slot')).toBeInTheDocument();
  });

  it('supports Settings theme, color-blind toggle, timezone selector, and TradingView Apache 2.0 attribution', async () => {
    const user = userEvent.setup();
    render(
      <App
        disableNetworkBootstrap
        initialSystemStatus={createMockSystemStatus(false)}
        initialSafetyState={createMockSafetyState(false)}
      />,
    );

    await user.click(screen.getByTestId('nav-rail-settings'));
    expect(screen.getByTestId('settings-screen')).toBeInTheDocument();
    expect(screen.getByTestId('about-licenses-card')).toHaveTextContent(
      'TradingView Lightweight Charts',
    );
    expect(screen.getByTestId('about-licenses-card')).toHaveTextContent('Apache License 2.0');

    await user.click(screen.getByTestId('theme-light-btn'));
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');

    await user.click(screen.getByTestId('color-blind-toggle'));
    expect(document.documentElement.getAttribute('data-color-blind')).toBe('true');

    await user.selectOptions(screen.getByTestId('timezone-select'), 'Asia/Karachi');
    expect(screen.getByTestId('status-clock')).toHaveTextContent(/^KHI /);
  });

  it('wires 1-click Emergency Stop and DISARM confirmation dialog to backend endpoints', async () => {
    const user = userEvent.setup();
    let engaged = false;

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/v1/system/status') {
        return okJson(createMockSystemStatus(engaged));
      }
      if (url === '/api/v1/safety/state') {
        return okJson(createMockSafetyState(engaged));
      }
      if (url === '/api/v1/settings') {
        return okJson({
          settings: DEFAULT_SETTINGS,
          providers: {
            gemini: { configured: false, permissionScope: 'none-phase1', lastVerifiedUtcMs: null },
            ollama: {
              configured: false,
              permissionScope: 'local-read-only',
              lastVerifiedUtcMs: null,
            },
            binancePublic: {
              configured: false,
              permissionScope: 'public-read-only-phase2',
              lastVerifiedUtcMs: null,
            },
            exnessMt5: { configured: false, permissionScope: 'disabled', lastVerifiedUtcMs: null },
            telegram: {
              configured: false,
              permissionScope: 'outbound-only-phase7',
              lastVerifiedUtcMs: null,
            },
          },
        });
      }
      if (url === '/api/v1/watchlist') {
        return okJson([]);
      }
      if (url === '/api/v1/safety/emergency-stop' && init?.method === 'POST') {
        engaged = true;
        return okJson(createMockSafetyState(true));
      }
      if (url === '/api/v1/safety/emergency-stop/disarm' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { confirmationPhrase?: string };
        if (body.confirmationPhrase !== 'DISARM') {
          return new Response(
            JSON.stringify({
              ok: false,
              error: {
                code: 'CONFIRMATION_REQUIRED',
                message: "Disarming Emergency Stop requires exact confirmationPhrase 'DISARM'.",
                requestId: 'req_01JEZ9W8R0A7V5T4Q3N2M1K0J9',
              },
            }),
            { status: 400, headers: { 'Content-Type': 'application/json' } },
          );
        }
        engaged = false;
        return okJson(createMockSafetyState(false));
      }
      return okJson({});
    });

    render(<App />);
    await waitFor(() => expect(screen.getByTestId('estop-button')).toBeInTheDocument());

    // 1-click engage (zero confirm modal)
    await user.click(screen.getByTestId('estop-button'));
    expect(await screen.findByTestId('estop-banner')).toHaveTextContent(
      'EMERGENCY STOP ACTIVE — new orders blocked',
    );

    // Open Disarm dialog: safety-reducing submit button must NOT have initial focus
    await user.click(screen.getByTestId('estop-disarm-trigger'));
    expect(screen.getByTestId('disarm-dialog')).toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByTestId('disarm-cancel-btn'));

    // Wrong phrase triggers CONFIRMATION_REQUIRED error
    await user.type(screen.getByTestId('disarm-phrase-input'), 'NOPE');
    await user.type(screen.getByTestId('disarm-reason-input'), 'Testing wrong phrase');
    await user.click(screen.getByTestId('disarm-submit-btn'));
    expect(await screen.findByTestId('disarm-error-message')).toHaveTextContent(/DISARM/);

    // Correct phrase disarms
    await user.clear(screen.getByTestId('disarm-phrase-input'));
    await user.type(screen.getByTestId('disarm-phrase-input'), 'DISARM');
    await user.click(screen.getByTestId('disarm-submit-btn'));

    await waitFor(() => expect(screen.queryByTestId('estop-banner')).not.toBeInTheDocument());
    expect(fetchSpy).toHaveBeenCalled();
  });

  it('opens Command Palette with Ctrl+K, toggles Zen Mode with Z keeping SafetyStatusBar visible, and suppresses keys inside inputs', async () => {
    const user = userEvent.setup();
    render(
      <App
        disableNetworkBootstrap
        initialSystemStatus={createMockSystemStatus(false)}
        initialSafetyState={createMockSafetyState(false)}
      />,
    );

    // Z toggles Zen mode while keeping SafetyStatusBar mounted
    fireEvent.keyDown(window, { key: 'z' });
    expect(screen.queryByTestId('desktop-nav-rail')).not.toBeInTheDocument();
    expect(screen.getByTestId('safety-status-bar')).toBeInTheDocument();

    // Ctrl+K opens Command Palette; typing 'z' inside palette input must NOT exit Zen mode
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const paletteInput = screen.getByTestId('command-palette-input');
    expect(paletteInput).toBeInTheDocument();

    await user.type(paletteInput, 'timezone');
    expect(screen.queryByTestId('desktop-nav-rail')).not.toBeInTheDocument();
    expect(screen.getByTestId('palette-item-tz-UTC')).toBeInTheDocument();

    await user.click(screen.getByTestId('palette-item-tz-UTC'));
    expect(screen.getByTestId('status-clock')).toHaveTextContent(/^UTC /);

    // Exit Zen mode via Z
    fireEvent.keyDown(window, { key: 'z' });
    expect(screen.getByTestId('desktop-nav-rail')).toBeInTheDocument();
  });
});
