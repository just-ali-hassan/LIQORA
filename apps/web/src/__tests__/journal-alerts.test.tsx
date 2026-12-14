// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  FEATURE_FLAGS,
  type AlertEvent,
  type AlertRule,
  type JournalEntry,
  type SafetyStateResponse,
  type SystemStatus,
  type TelegramStatusResponse,
} from '@liqora/contracts';
import { App } from '../App.js';

const NOW_UTC = Date.UTC(2026, 11, 14, 13, 0, 0);
const ENTRY_ID_1 = '01J0000000000000000000JE01';
const ENTRY_ID_2 = '01J0000000000000000000JE02';
const ENTRY_ID_3 = '01J0000000000000000000JE03';
const ALERT_ID_1 = '01J0000000000000000000AE01';
const ALERT_ID_2 = '01J0000000000000000000AE02';
const ALERT_ID_3 = '01J0000000000000000000AE03';
const RULE_ID_1 = '01J0000000000000000000AR01';
const RULE_ID_2 = '01J0000000000000000000AR02';

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.CONNECTING;
  readonly sentFrames: string[] = [];
  readonly #listeners = new Map<string, Set<(event: unknown) => void>>();

  constructor(public readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    let set = this.#listeners.get(type);
    if (!set) {
      set = new Set();
      this.#listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.#listeners.get(type)?.delete(listener);
  }

  send(data: string): void {
    this.sentFrames.push(data);
  }

  close(): void {
    this.readyState = FakeWebSocket.CLOSED;
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.dispatch('open', {});
  }

  receive(payload: unknown): void {
    this.dispatch('message', { data: JSON.stringify(payload) });
  }

  dispatch(type: string, event: unknown): void {
    for (const listener of this.#listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

function okJson(data: unknown, status = 200) {
  return new Response(
    JSON.stringify({
      ok: true,
      data,
      meta: {
        requestId: 'req_01JEZ9W8R0A7V5T4Q3N2M1K0J9',
        serverTimeUtcMs: NOW_UTC,
      },
    }),
    { status, headers: { 'Content-Type': 'application/json' } },
  );
}

function errorJson(
  code: string,
  message: string,
  status: number,
  details?: Record<string, unknown>,
) {
  return new Response(
    JSON.stringify({
      ok: false,
      error: {
        code,
        message,
        requestId: 'req_01JEZ9W8R0A7V5T4Q3N2M1K0J9',
        ...(details ? { details } : {}),
      },
    }),
    { status, headers: { 'Content-Type': 'application/json' } },
  );
}

function createSystemStatus(): SystemStatus {
  return {
    mode: 'SIGNAL',
    liveTradingEnabled: false,
    autoTradingGate: false,
    emergencyStop: { engaged: false, closeOpenPositionsOnStop: false },
    watchdog: { status: 'OK', storageIntegrity: 'OK', aiStatus: 'DETERMINISTIC_ONLY' },
    feeds: {
      BTCUSDT: { source: 'mock-seeded', isMock: true, feedState: 'HEALTHY', asOfUtcMs: NOW_UTC },
    },
    lanModeEnabled: false,
  };
}

function createSafetyState(): SafetyStateResponse {
  const base = {
    scope: 'PAPER' as const,
    emergencyStopEngaged: false,
    emergencyStopReason: null,
    emergencyStopAtUtcMs: null,
    closeOpenPositionsOnStop: false,
    dailyRealizedPnl: '0.00',
    dailyLossPct: 0,
    dailyTradeCount: 0,
    dailyWindowDateUtc: '2026-12-14',
    weeklyRealizedPnl: '0.00',
    weeklyLossPct: 0,
    weeklyWindowStartUtc: '2026-12-14',
    consecutiveLosses: 0,
    tiltLocked: false,
    tiltLockReason: null,
    tiltCooldownUntilUtcMs: null,
    updatedUtcMs: NOW_UTC,
  };
  return {
    mode: 'SIGNAL',
    liveTradingEnabled: false,
    autoTradingGate: false,
    paper: base,
    live: { ...base, scope: 'LIVE' },
  };
}

function createJournalEntry(overrides: Partial<JournalEntry> = {}): JournalEntry {
  return {
    id: ENTRY_ID_1,
    environment: 'PAPER',
    signalId: null,
    paperPositionId: null,
    backtestTradeId: null,
    livePositionId: null,
    strategyVersionId: null,
    symbol: 'BTCUSDT',
    tf: '15m',
    side: 'LONG',
    setupGrade: 'A+',
    planned: {
      entryPrice: '94200.00',
      slPrice: '93950.00',
      tp1Price: '94825.00',
      tp2Price: null,
      invalidationPrice: null,
      rrRatio: 2.5,
    },
    actual: {
      entryPrice: '94205.00',
      exitPrice: '94825.00',
      qty: '0.2000',
      pnl: '124.00',
      realizedRr: 2.48,
      closeReason: 'TP',
    },
    ruleContext: {
      strategyName: 'SMC-ICT Baseline',
      passedRulesCount: 6,
      checklist: [],
      notes: null,
    },
    tags: ['ny-am', 'liquidity-sweep'],
    emotionNotes: 'Calm execution, waited for candle close.',
    ownerNotes: 'Followed 6/6 checklist cleanly.',
    aiReview: null,
    attachments: [],
    openedUtcMs: NOW_UTC - 3_600_000,
    closedUtcMs: NOW_UTC - 1_800_000,
    createdUtcMs: NOW_UTC - 3_600_000,
    updatedUtcMs: NOW_UTC - 1_800_000,
    ...overrides,
  };
}

function createAlertEvent(overrides: Partial<AlertEvent> = {}): AlertEvent {
  return {
    id: ALERT_ID_1,
    ruleId: RULE_ID_1,
    eventType: 'SETUP_DETECTED',
    severity: 'INFO',
    symbol: 'BTCUSDT',
    tf: '15m',
    dedupKey: `sig:${ALERT_ID_1}`,
    title: 'A+ LONG setup on BTCUSDT 15m',
    message: 'All 6 SMC rules aligned inside NY AM killzone.',
    screenRef: '/signals',
    payload: { grade: 'A+' },
    acknowledged: false,
    acknowledgedUtcMs: null,
    occurredUtcMs: NOW_UTC - 120_000,
    createdUtcMs: NOW_UTC - 120_000,
    ...overrides,
  };
}

function createAlertRule(overrides: Partial<AlertRule> = {}): AlertRule {
  return {
    id: RULE_ID_1,
    name: 'High-grade BTC setups',
    eventType: 'SETUP_DETECTED',
    isEnabled: true,
    minGrade: 'A',
    symbols: ['BTCUSDT'],
    channels: {
      inAppToast: true,
      audioChime: true,
      browserNotification: false,
      telegram: false,
    },
    cooldownMs: 60_000,
    createdUtcMs: NOW_UTC - 86_400_000,
    updatedUtcMs: NOW_UTC - 86_400_000,
    ...overrides,
  };
}

function createTelegramStatus(): TelegramStatusResponse {
  return {
    configured: false,
    enabled: false,
    chatIdConfigured: false,
    permissionScope: 'outbound-only-phase7',
    cooldownDefaultMs: 60_000,
    rateLimit: { maxPerWindow: 15, windowMs: 60_000 },
  };
}

function createBaseSettingsResponse() {
  return {
    settings: DEFAULT_SETTINGS,
    providers: {
      gemini: { configured: false, permissionScope: 'none-phase1', lastVerifiedUtcMs: null },
      ollama: { configured: false, permissionScope: 'local-read-only', lastVerifiedUtcMs: null },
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
  };
}

describe('LIQORA Slice 7C: Feature-Flagged Journal & Alerts UI', () => {
  const originalWebSocket = window.WebSocket;
  const originalOnLineDescriptor = Object.getOwnPropertyDescriptor(window.navigator, 'onLine');

  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState(null, '', '/#/chart');
    FakeWebSocket.instances = [];
    Object.defineProperty(window, 'WebSocket', {
      configurable: true,
      writable: true,
      value: FakeWebSocket,
    });
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      get: () => true,
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    Object.defineProperty(window, 'WebSocket', {
      configurable: true,
      writable: true,
      value: originalWebSocket,
    });
    if (originalOnLineDescriptor) {
      Object.defineProperty(window.navigator, 'onLine', originalOnLineDescriptor);
    }
  });

  // ==========================================================================
  // (a) Feature Flag Gating: false vs. true
  // ==========================================================================

  it('hides Journal & Alerts nav, header badge, guards /journal & /alerts routes, and fires zero API calls when FEATURE_FLAGS.JOURNAL_AND_ALERTS is false', async () => {
    expect(FEATURE_FLAGS.JOURNAL_AND_ALERTS.enabled).toBe(true);

    const calledUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      calledUrls.push(url);
      if (url === '/api/v1/system/status') return okJson(createSystemStatus());
      if (url === '/api/v1/safety/state') return okJson(createSafetyState());
      if (url === '/api/v1/settings') return okJson(createBaseSettingsResponse());
      if (url === '/api/v1/watchlist') return okJson([]);
      if (url === '/api/v1/system/health') return okJson({ status: 'OK', feeds: {} });
      if (url === '/api/v1/market/providers') return okJson([]);
      if (url === '/api/v1/strategies') return okJson([]);
      if (url.startsWith('/api/v1/market/candles')) {
        return okJson({
          symbol: 'BTCUSDT',
          tf: '15m',
          provenance: createSystemStatus().feeds['BTCUSDT'],
          candles: [],
        });
      }
      if (url.startsWith('/api/v1/analysis/latest')) {
        return errorJson('NOT_FOUND', 'No snapshot', 404);
      }
      return okJson({});
    });

    // Attempt to land directly on #/journal while flag override is false
    window.history.replaceState(null, '', '#/journal');
    render(<App journalAndAlertsEnabled={false} />);

    await waitFor(() => expect(screen.getByTestId('chart-workspace-slot')).toBeInTheDocument());

    // Guarded redirect away from /journal
    expect(screen.queryByTestId('journal-screen')).not.toBeInTheDocument();
    expect(screen.queryByTestId('alerts-screen')).not.toBeInTheDocument();
    expect(window.location.hash).toBe('#/chart');

    // Nav items & header alert indicator are hidden
    expect(screen.queryByTestId('nav-rail-journal')).not.toBeInTheDocument();
    expect(screen.queryByTestId('nav-rail-alerts')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mobile-tab-journal')).not.toBeInTheDocument();
    expect(screen.queryByTestId('header-alerts-indicator')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mobile-alerts-indicator')).not.toBeInTheDocument();

    // Command palette omits Journal and Alerts entries
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(screen.getByTestId('command-palette')).toBeInTheDocument();
    expect(screen.queryByTestId('palette-item-nav-journal')).not.toBeInTheDocument();
    expect(screen.queryByTestId('palette-item-nav-alerts')).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });

    // Attempting hashchange to #/alerts redirects cleanly back to #/chart
    act(() => {
      window.location.hash = '#/alerts';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(screen.queryByTestId('alerts-screen')).not.toBeInTheDocument();
    expect(screen.getByTestId('chart-workspace-slot')).toBeInTheDocument();

    // WS subscribes without 'alerts' topic and ignores incoming alert deltas when disabled
    const ws = FakeWebSocket.instances[0];
    expect(ws).toBeDefined();
    act(() => {
      ws!.open();
    });
    const subscribeFrame = JSON.parse(ws!.sentFrames[0]!) as { topics: string[] };
    expect(subscribeFrame.topics).not.toContain('alerts');
    act(() => {
      ws!.receive({
        v: 1,
        kind: 'delta',
        topic: 'alerts',
        seq: 1,
        snapshotVersion: 1,
        sentAtUtcMs: NOW_UTC,
        data: { alert: createAlertEvent() },
      });
    });
    expect(screen.queryByTestId('header-alerts-unread-badge')).not.toBeInTheDocument();

    // Zero network calls to /journal, /alerts, or /alert-rules
    const forbiddenCalls = calledUrls.filter(
      (u) =>
        u.includes('/api/v1/journal') ||
        u.includes('/api/v1/alerts') ||
        u.includes('/api/v1/alert-rules'),
    );
    expect(forbiddenCalls).toEqual([]);
  });

  it('guards pathname /alerts when flag is false and exposes nav, header indicator, and routes when flag is true', async () => {
    const user = userEvent.setup();

    // First verify pathname /alerts redirects when false
    window.history.replaceState(null, '', '/alerts');
    const { unmount } = render(
      <App
        disableNetworkBootstrap
        journalAndAlertsEnabled={false}
        initialSystemStatus={createSystemStatus()}
        initialSafetyState={createSafetyState()}
      />,
    );
    expect(screen.getByTestId('chart-workspace-slot')).toBeInTheDocument();
    expect(screen.queryByTestId('alerts-screen')).not.toBeInTheDocument();
    unmount();

    // Now render with flag enabled = true
    window.history.replaceState(null, '', '#/chart');
    render(
      <App
        disableNetworkBootstrap
        journalAndAlertsEnabled
        initialSystemStatus={createSystemStatus()}
        initialSafetyState={createSafetyState()}
        initialJournalEntries={[createJournalEntry()]}
        initialAlerts={[createAlertEvent()]}
        initialAlertRules={[createAlertRule()]}
      />,
    );

    expect(screen.getByTestId('nav-rail-journal')).toBeInTheDocument();
    expect(screen.getByTestId('nav-rail-alerts')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-tab-journal')).toBeInTheDocument();
    expect(screen.getByTestId('header-alerts-indicator')).toBeInTheDocument();
    expect(screen.getByTestId('header-alerts-unread-badge')).toHaveTextContent('1');

    // Navigate via NavRail to Journal
    await user.click(screen.getByTestId('nav-rail-journal'));
    expect(screen.getByTestId('journal-screen')).toBeInTheDocument();

    // Navigate via Header Alert indicator to Alerts
    await user.click(screen.getByTestId('header-alerts-indicator'));
    expect(screen.getByTestId('alerts-screen')).toBeInTheDocument();

    // Command palette exposes both Journal and Alerts
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(screen.getByTestId('palette-item-nav-journal')).toBeInTheDocument();
    expect(screen.getByTestId('palette-item-nav-alerts')).toBeInTheDocument();
  });

  // ==========================================================================
  // (b) Journal Feed, Empty/Error/Offline States, Create/Edit/Delete Flows
  // ==========================================================================

  it('renders Journal chronological feed, filtering/search, and 5xx retry recovery', async () => {
    const user = userEvent.setup({ delay: null });

    const journalStore: JournalEntry[] = [
      createJournalEntry({
        id: ENTRY_ID_1,
        symbol: 'BTCUSDT',
        environment: 'PAPER',
        setupGrade: 'A+',
        actual: {
          entryPrice: '94205.00',
          exitPrice: '94825.00',
          qty: '0.2000',
          pnl: '124.00',
          realizedRr: 2.48,
          closeReason: 'TP',
        },
        ownerNotes: 'Clean NY AM sweep',
        openedUtcMs: NOW_UTC - 7_200_000,
      }),
      createJournalEntry({
        id: ENTRY_ID_2,
        symbol: 'ETHUSDT',
        environment: 'MANUAL',
        setupGrade: 'B',
        actual: {
          entryPrice: '3200.00',
          exitPrice: '3150.00',
          qty: '1.0',
          pnl: '-50.00',
          realizedRr: -1.0,
          closeReason: 'SL',
        },
        tags: ['london'],
        ownerNotes: 'Stopped out in chop',
        openedUtcMs: NOW_UTC - 1_800_000,
      }),
    ];

    let failJournalGet = true;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';

      if (url === '/api/v1/system/status') return okJson(createSystemStatus());
      if (url === '/api/v1/safety/state') return okJson(createSafetyState());
      if (url === '/api/v1/settings') return okJson(createBaseSettingsResponse());
      if (url === '/api/v1/watchlist') return okJson([]);
      if (url === '/api/v1/system/health') return okJson({ status: 'OK', feeds: {} });
      if (url === '/api/v1/market/providers') return okJson([]);
      if (url === '/api/v1/strategies') return okJson([]);
      if (url.startsWith('/api/v1/market/candles')) {
        return okJson({
          symbol: 'BTCUSDT',
          tf: '15m',
          provenance: createSystemStatus().feeds['BTCUSDT'],
          candles: [],
        });
      }
      if (url.startsWith('/api/v1/analysis/latest')) {
        return errorJson('NOT_FOUND', 'No snapshot', 404);
      }
      if (url.startsWith('/api/v1/alerts/telegram/status')) {
        return okJson(createTelegramStatus());
      }
      if (url.startsWith('/api/v1/alerts')) return okJson({ items: [] });
      if (url.startsWith('/api/v1/alert-rules')) return okJson({ items: [] });

      if (url.startsWith('/api/v1/journal') && method === 'GET') {
        if (failJournalGet) {
          return errorJson('STORAGE_CRITICAL', 'Temporary SQLite busy error', 503);
        }
        return okJson({ items: journalStore });
      }

      return okJson({});
    });

    window.history.replaceState(null, '', '#/journal');
    render(<App journalAndAlertsEnabled />);

    // 5xx error banner appears with Retry button
    expect(await screen.findByTestId('journal-error-banner')).toHaveTextContent(
      /Temporary SQLite busy error/,
    );
    failJournalGet = false;
    await user.click(screen.getByTestId('journal-retry-btn'));

    // Chronological order: ENTRY_ID_2 (more recent) appears before ENTRY_ID_1
    const feed = await screen.findByTestId('journal-feed-list');
    const cards = within(feed).getAllByRole('article');
    expect(cards).toHaveLength(2);
    expect(cards[0]).toHaveAttribute('data-testid', `journal-entry-card-${ENTRY_ID_2}`);
    expect(cards[1]).toHaveAttribute('data-testid', `journal-entry-card-${ENTRY_ID_1}`);

    // Search & filter
    await user.type(screen.getByTestId('journal-search-input'), 'sweep');
    expect(within(screen.getByTestId('journal-feed-list')).getAllByRole('article')).toHaveLength(1);
    expect(screen.getByTestId(`journal-entry-card-${ENTRY_ID_1}`)).toBeInTheDocument();

    // Non-matching filter shows empty state + clear button
    await user.type(screen.getByTestId('journal-search-input'), 'nonexistent-xyz');
    expect(screen.getByTestId('journal-empty-state')).toBeInTheDocument();
    await user.click(screen.getByTestId('journal-clear-filters-btn'));
    expect(within(screen.getByTestId('journal-feed-list')).getAllByRole('article')).toHaveLength(2);
  });

  it('supports Journal 400 validation errors, double-submit guard, and create/edit/delete flows', async () => {
    const user = userEvent.setup({ delay: null });

    let journalStore: JournalEntry[] = [
      createJournalEntry({
        id: ENTRY_ID_1,
        symbol: 'BTCUSDT',
        openedUtcMs: NOW_UTC - 7_200_000,
      }),
    ];

    let postCallCount = 0;
    let resolvePendingPost: ((res: Response) => void) | null = null;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';

      if (url === '/api/v1/system/status') return okJson(createSystemStatus());
      if (url === '/api/v1/safety/state') return okJson(createSafetyState());
      if (url === '/api/v1/settings') return okJson(createBaseSettingsResponse());
      if (url === '/api/v1/watchlist') return okJson([]);
      if (url === '/api/v1/system/health') return okJson({ status: 'OK', feeds: {} });
      if (url === '/api/v1/market/providers') return okJson([]);
      if (url === '/api/v1/strategies') return okJson([]);
      if (url.startsWith('/api/v1/market/candles')) {
        return okJson({
          symbol: 'BTCUSDT',
          tf: '15m',
          provenance: createSystemStatus().feeds['BTCUSDT'],
          candles: [],
        });
      }
      if (url.startsWith('/api/v1/analysis/latest')) {
        return errorJson('NOT_FOUND', 'No snapshot', 404);
      }
      if (url.startsWith('/api/v1/alerts/telegram/status')) {
        return okJson(createTelegramStatus());
      }
      if (url.startsWith('/api/v1/alerts')) return okJson({ items: [] });
      if (url.startsWith('/api/v1/alert-rules')) return okJson({ items: [] });

      if (url.startsWith('/api/v1/journal') && method === 'GET') {
        return okJson({ items: journalStore });
      }

      if (url === '/api/v1/journal' && method === 'POST') {
        postCallCount += 1;
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        if (body['symbol'] === 'BAD400') {
          return errorJson('VALIDATION_ERROR', 'Invalid journal entry payload.', 400, {
            issues: [{ path: ['symbol'], message: 'Unsupported symbol BAD400' }],
          });
        }
        const created = createJournalEntry({
          id: ENTRY_ID_3,
          symbol: String(body['symbol'] ?? 'SOLUSDT'),
          tf: '15m',
          environment: 'MANUAL',
          ownerNotes: String(body['ownerNotes'] ?? ''),
          openedUtcMs: NOW_UTC - 60_000,
        });
        journalStore = [created, ...journalStore];
        return new Promise<Response>((resolve) => {
          resolvePendingPost = resolve;
        }).then(() => okJson(created, 201));
      }

      if (url === `/api/v1/journal/${ENTRY_ID_3}` && method === 'PATCH') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        journalStore = journalStore.map((item) =>
          item.id === ENTRY_ID_3
            ? { ...item, ownerNotes: String(body['ownerNotes'] ?? item.ownerNotes) }
            : item,
        );
        return okJson(journalStore.find((item) => item.id === ENTRY_ID_3)!);
      }

      if (url === `/api/v1/journal/${ENTRY_ID_3}` && method === 'DELETE') {
        journalStore = journalStore.filter((item) => item.id !== ENTRY_ID_3);
        return okJson({ id: ENTRY_ID_3, deleted: true, removedAttachments: 0 });
      }

      return okJson({});
    });

    window.history.replaceState(null, '', '#/journal');
    render(<App journalAndAlertsEnabled />);
    await screen.findByTestId(`journal-entry-card-${ENTRY_ID_1}`);

    // Create flow: test 400 validation error first
    await user.click(screen.getByTestId('journal-new-entry-btn'));
    expect(screen.getByTestId('journal-form-drawer')).toBeInTheDocument();
    const symInput = screen.getByLabelText('Symbol');
    await user.clear(symInput);
    await user.type(symInput, 'BAD400');
    await user.click(screen.getByTestId('journal-form-submit'));
    expect(await screen.findByTestId('journal-form-error')).toHaveTextContent(
      /Unsupported symbol BAD400/,
    );

    // Create flow: valid payload + double-submit prevention
    await user.clear(symInput);
    await user.type(symInput, 'SOLUSDT');
    await user.type(screen.getByLabelText('Owner Notes'), 'Initial SOL entry');

    const submitBtn = screen.getByTestId('journal-form-submit');
    fireEvent.click(submitBtn);
    fireEvent.click(submitBtn); // rapid second click while in-flight
    expect(postCallCount).toBe(2); // 1 for BAD400 + 1 for SOLUSDT (second click blocked!)
    expect(submitBtn).toBeDisabled();

    await act(async () => {
      resolvePendingPost?.(okJson({}));
    });

    await waitFor(() =>
      expect(screen.queryByTestId('journal-form-drawer')).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId(`journal-entry-card-${ENTRY_ID_3}`)).toBeInTheDocument();

    // Edit flow
    await user.click(screen.getByTestId(`journal-edit-btn-${ENTRY_ID_3}`));
    expect(screen.getByTestId('journal-form-drawer')).toBeInTheDocument();
    const ownerNotesInput = screen.getByLabelText('Owner Notes');
    await user.clear(ownerNotesInput);
    await user.type(ownerNotesInput, 'Updated SOL execution review');
    await user.click(screen.getByTestId('journal-form-submit'));
    await waitFor(() =>
      expect(screen.queryByTestId('journal-form-drawer')).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId('journal-detail-panel')).toHaveTextContent(
      'Updated SOL execution review',
    );

    // Delete flow
    await user.click(screen.getByTestId(`journal-delete-btn-${ENTRY_ID_3}`));
    expect(screen.getByTestId('journal-delete-confirm')).toBeInTheDocument();
    await user.click(screen.getByTestId('journal-delete-confirm-btn'));
    await waitFor(() =>
      expect(screen.queryByTestId(`journal-entry-card-${ENTRY_ID_3}`)).not.toBeInTheDocument(),
    );
  });

  it('shows Journal empty state CTA when no entries exist and supports offline PWA read-only fallback', async () => {
    const user = userEvent.setup();
    const { unmount } = render(
      <App
        disableNetworkBootstrap
        journalAndAlertsEnabled
        initialScreen="journal"
        initialSystemStatus={createSystemStatus()}
        initialSafetyState={createSafetyState()}
        initialJournalEntries={[]}
      />,
    );

    expect(screen.getByTestId('journal-empty-state')).toBeInTheDocument();
    await user.click(screen.getByTestId('journal-empty-cta'));
    expect(screen.getByTestId('journal-form-drawer')).toBeInTheDocument();
    unmount();

    // Offline read-only fallback with cached entries
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      get: () => false,
    });
    render(
      <App
        disableNetworkBootstrap
        journalAndAlertsEnabled
        initialScreen="journal"
        initialSystemStatus={createSystemStatus()}
        initialSafetyState={createSafetyState()}
        initialJournalEntries={[createJournalEntry()]}
      />,
    );

    expect(screen.getByTestId('journal-offline-banner')).toBeInTheDocument();
    expect(screen.getByTestId(`journal-entry-card-${ENTRY_ID_1}`)).toBeInTheDocument();
    expect(screen.getByTestId('journal-new-entry-btn')).toBeDisabled();
    expect(screen.getByTestId(`journal-edit-btn-${ENTRY_ID_1}`)).toBeDisabled();
    expect(screen.getByTestId(`journal-delete-btn-${ENTRY_ID_1}`)).toBeDisabled();
  });

  // ==========================================================================
  // (c) Alerts Unread Badge, Acknowledge/Dismiss, WS Delta, and Rule Config
  // ==========================================================================

  it('renders Alerts unread badge, handles WS alert deltas, acknowledge/dismiss actions, 5xx retry, and alert rule CRUD', async () => {
    const user = userEvent.setup({ delay: null });

    let alertsStore: AlertEvent[] = [
      createAlertEvent({
        id: ALERT_ID_1,
        title: 'A+ LONG setup on BTCUSDT 15m',
        severity: 'INFO',
        acknowledged: false,
      }),
      createAlertEvent({
        id: ALERT_ID_2,
        eventType: 'FEED_STALE',
        severity: 'WARNING',
        symbol: 'ETHUSDT',
        title: 'ETHUSDT feed stale > 5s',
        acknowledged: false,
        occurredUtcMs: NOW_UTC - 60_000,
      }),
    ];

    let rulesStore: AlertRule[] = [
      createAlertRule({ id: RULE_ID_1, name: 'High-grade BTC setups', isEnabled: true }),
    ];

    let failAlertsGet = false;
    let rulePostCount = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';

      if (url === '/api/v1/system/status') return okJson(createSystemStatus());
      if (url === '/api/v1/safety/state') return okJson(createSafetyState());
      if (url === '/api/v1/settings') return okJson(createBaseSettingsResponse());
      if (url === '/api/v1/watchlist') return okJson([]);
      if (url === '/api/v1/system/health') return okJson({ status: 'OK', feeds: {} });
      if (url === '/api/v1/market/providers') return okJson([]);
      if (url === '/api/v1/strategies') return okJson([]);
      if (url.startsWith('/api/v1/market/candles')) {
        return okJson({
          symbol: 'BTCUSDT',
          tf: '15m',
          provenance: createSystemStatus().feeds['BTCUSDT'],
          candles: [],
        });
      }
      if (url.startsWith('/api/v1/analysis/latest')) {
        return errorJson('NOT_FOUND', 'No snapshot', 404);
      }

      if (url === '/api/v1/alerts/telegram/status') {
        return okJson(createTelegramStatus());
      }
      if (url.startsWith('/api/v1/alerts') && method === 'GET') {
        if (failAlertsGet) {
          return errorJson('STORAGE_CRITICAL', 'Alerts query timeout', 500);
        }
        return okJson({ items: alertsStore });
      }
      if (url === `/api/v1/alerts/${ALERT_ID_1}/acknowledge` && method === 'POST') {
        alertsStore = alertsStore.map((a) =>
          a.id === ALERT_ID_1 ? { ...a, acknowledged: true, acknowledgedUtcMs: NOW_UTC } : a,
        );
        return okJson(alertsStore.find((a) => a.id === ALERT_ID_1)!);
      }
      if (url === `/api/v1/alerts/${ALERT_ID_2}/dismiss` && method === 'POST') {
        alertsStore = alertsStore.filter((a) => a.id !== ALERT_ID_2);
        return okJson({ id: ALERT_ID_2, dismissed: true });
      }

      if (url.startsWith('/api/v1/alert-rules') && method === 'GET') {
        return okJson({ items: rulesStore });
      }
      if (url === '/api/v1/alert-rules' && method === 'POST') {
        rulePostCount += 1;
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        if (body['name'] === 'BAD_RULE') {
          return errorJson('VALIDATION_ERROR', 'Invalid alert rule payload.', 400, {
            issues: [{ path: ['name'], message: 'Reserved rule name BAD_RULE' }],
          });
        }
        const created = createAlertRule({
          id: RULE_ID_2,
          name: String(body['name']),
          eventType: 'EMERGENCY_STOP_ENGAGED',
          isEnabled: true,
          symbols: [],
        });
        rulesStore = [created, ...rulesStore];
        return okJson(created, 201);
      }
      if (url === `/api/v1/alert-rules/${RULE_ID_1}` && method === 'PATCH') {
        const body = JSON.parse(String(init?.body)) as { isEnabled?: boolean };
        rulesStore = rulesStore.map((r) =>
          r.id === RULE_ID_1 ? { ...r, isEnabled: body.isEnabled ?? r.isEnabled } : r,
        );
        return okJson(rulesStore.find((r) => r.id === RULE_ID_1)!);
      }
      if (url === `/api/v1/alert-rules/${RULE_ID_2}` && method === 'DELETE') {
        rulesStore = rulesStore.filter((r) => r.id !== RULE_ID_2);
        return okJson({ id: RULE_ID_2, deleted: true });
      }

      return okJson({});
    });

    window.history.replaceState(null, '', '#/alerts');
    render(<App journalAndAlertsEnabled />);

    // Unread header badge reflects 2 unread alerts
    expect(await screen.findByTestId('header-alerts-unread-badge')).toHaveTextContent('2');
    expect(screen.getByTestId('alerts-unread-summary')).toHaveTextContent('2 Unread');

    // Acknowledge ALERT_ID_1 -> unread count drops to 1
    await user.click(screen.getByTestId(`alert-ack-btn-${ALERT_ID_1}`));
    await waitFor(() =>
      expect(screen.getByTestId('header-alerts-unread-badge')).toHaveTextContent('1'),
    );
    expect(screen.getByTestId(`alert-card-${ALERT_ID_1}`)).toHaveTextContent('Acknowledged');

    // Dismiss ALERT_ID_2 -> removed from Active/All, visible under Dismissed tab, unread drops to 0
    await user.click(screen.getByTestId(`alert-dismiss-btn-${ALERT_ID_2}`));
    await waitFor(() =>
      expect(screen.queryByTestId(`alert-card-${ALERT_ID_2}`)).not.toBeInTheDocument(),
    );
    expect(screen.queryByTestId('header-alerts-unread-badge')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('alerts-tab-dismissed'));
    expect(screen.getByTestId(`alert-card-${ALERT_ID_2}`)).toHaveTextContent('Dismissed');
    await user.click(screen.getByTestId('alerts-tab-all'));

    // WS live alert delta increments unread badge and inserts into feed
    const ws = FakeWebSocket.instances[0];
    expect(ws).toBeDefined();
    act(() => {
      ws!.open();
      ws!.receive({
        v: 1,
        kind: 'delta',
        topic: 'alerts',
        seq: 1,
        snapshotVersion: 1,
        sentAtUtcMs: NOW_UTC,
        data: {
          alert: createAlertEvent({
            id: ALERT_ID_3,
            eventType: 'TILT_LOCK_ENGAGED',
            severity: 'CRITICAL',
            title: 'Paper Tilt Lock Engaged',
            acknowledged: false,
            occurredUtcMs: NOW_UTC,
          }),
        },
      });
    });
    expect(await screen.findByTestId('header-alerts-unread-badge')).toHaveTextContent('1');
    expect(screen.getByTestId(`alert-card-${ALERT_ID_3}`)).toHaveTextContent(
      'Paper Tilt Lock Engaged',
    );

    // Toggle existing rule
    const toggleBtn = screen.getByTestId(`alert-rule-toggle-${RULE_ID_1}`);
    expect(toggleBtn).toHaveAttribute('aria-checked', 'true');
    await user.click(toggleBtn);
    await waitFor(() =>
      expect(screen.getByTestId(`alert-rule-toggle-${RULE_ID_1}`)).toHaveAttribute(
        'aria-checked',
        'false',
      ),
    );

    // Rule creation: client validation (empty name)
    await user.click(screen.getByTestId('alert-rule-submit-btn'));
    expect(screen.getByTestId('alert-rule-form-error')).toBeInTheDocument();

    // Rule creation: server 400 validation error
    await user.type(screen.getByTestId('alert-rule-name-input'), 'BAD_RULE');
    await user.click(screen.getByTestId('alert-rule-submit-btn'));
    expect(await screen.findByTestId('alert-rule-form-error')).toHaveTextContent(
      /Reserved rule name BAD_RULE/,
    );

    // Rule creation: valid rule + deletion
    await user.clear(screen.getByTestId('alert-rule-name-input'));
    await user.type(screen.getByTestId('alert-rule-name-input'), 'E-Stop Critical');
    await user.selectOptions(
      screen.getByTestId('alert-rule-event-select'),
      'EMERGENCY_STOP_ENGAGED',
    );
    await user.click(screen.getByTestId('alert-rule-submit-btn'));
    expect(await screen.findByTestId(`alert-rule-item-${RULE_ID_2}`)).toHaveTextContent(
      'E-Stop Critical',
    );
    expect(rulePostCount).toBe(2);

    await user.click(screen.getByTestId(`alert-rule-delete-${RULE_ID_2}`));
    await waitFor(() =>
      expect(screen.queryByTestId(`alert-rule-item-${RULE_ID_2}`)).not.toBeInTheDocument(),
    );

    // Refresh error -> 5xx banner -> Retry recovers cleanly
    failAlertsGet = true;
    await user.click(screen.getByTestId('alerts-refresh-btn'));
    expect(await screen.findByTestId('alerts-error-banner')).toHaveTextContent(
      /Alerts query timeout/,
    );
    failAlertsGet = false;
    await user.click(screen.getByTestId('alerts-retry-btn'));
    await waitFor(() =>
      expect(screen.queryByTestId('alerts-error-banner')).not.toBeInTheDocument(),
    );
  });
});
