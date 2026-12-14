// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  FEATURE_FLAGS,
  type ApprovalTicket,
  type ExecutionAccount,
  type ExecutionBrokerStatus,
  type ExecutionFill,
  type ExecutionOrder,
  type RiskEvaluationVerdict,
  type RiskState,
  type SafetyStateResponse,
  type SystemStatus,
} from '@liqora/contracts';
import { App } from '../App.js';

const BASE_NOW = Date.UTC(2026, 11, 14, 16, 0, 0);
const TICKET_ID_1 = '01J0000000000000000000AT01';
const TICKET_ID_2 = '01J0000000000000000000AT02';
const ACCOUNT_ID = '01J0000000000000000000EA01';
const ORDER_ID_1 = '01J0000000000000000000E001';
const FILL_ID_1 = '01J0000000000000000000EF01';
const HASH_64 = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';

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
        serverTimeUtcMs: BASE_NOW,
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
  headers?: Record<string, string>,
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
    {
      status,
      headers: {
        'Content-Type': 'application/json',
        ...(headers ?? {}),
      },
    },
  );
}

function createSystemStatus(engaged = false): SystemStatus {
  return {
    mode: 'SIGNAL',
    liveTradingEnabled: false,
    autoTradingGate: false,
    emergencyStop: { engaged, closeOpenPositionsOnStop: false },
    watchdog: { status: 'OK', storageIntegrity: 'OK', aiStatus: 'DETERMINISTIC_ONLY' },
    feeds: {
      BTCUSDT: {
        source: 'mock-seeded',
        isMock: true,
        feedState: 'HEALTHY',
        asOfUtcMs: BASE_NOW,
      },
    },
    lanModeEnabled: false,
  };
}

function createRiskState(scope: 'PAPER' | 'LIVE', engaged = false): RiskState {
  return {
    scope,
    emergencyStopEngaged: engaged,
    emergencyStopReason: engaged ? 'Owner triggered 1-click Emergency Stop' : null,
    emergencyStopAtUtcMs: engaged ? BASE_NOW : null,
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
    updatedUtcMs: BASE_NOW,
  };
}

function createSafetyState(engaged = false): SafetyStateResponse {
  return {
    mode: 'SIGNAL',
    liveTradingEnabled: false,
    autoTradingGate: false,
    paper: createRiskState('PAPER', engaged),
    live: createRiskState('LIVE', engaged),
  };
}

function createBrokerStatus(overrides: Partial<ExecutionBrokerStatus> = {}): ExecutionBrokerStatus {
  return {
    liveTradingEnabled: false,
    binanceTestnetEnabled: true,
    autoTradingGate: false,
    mode: 'SIGNAL',
    emergencyStopEngaged: false,
    unknownOrderLockActive: false,
    pendingApprovalsCount: 1,
    testnet: {
      adapterId: 'binance-spot-testnet',
      executionTarget: 'testnet',
      enabled: true,
      configured: true,
      baseUrl: 'https://testnet.binance.vision',
      clockDriftMs: 42,
      unknownOrderLockActive: false,
      reason: 'Binance Spot Testnet adapter ready.',
    },
    live: {
      adapterId: 'binance-spot-live-locked',
      executionTarget: 'live',
      enabled: false,
      configured: false,
      baseUrl: null,
      clockDriftMs: null,
      unknownOrderLockActive: false,
      reason: 'Real execution is hard-locked (LIVE_TRADING_ENABLED=false).',
    },
    ...overrides,
  };
}

function createAccount(): ExecutionAccount {
  return {
    id: ACCOUNT_ID,
    provider: 'binance-spot-testnet',
    executionTarget: 'testnet',
    accountLabel: 'Binance Spot Testnet',
    baseCurrency: 'USDT',
    lastSyncedBalance: '10000.00',
    lastSyncedEquity: '10000.00',
    peakEquity: '10000.00',
    lastSyncedUtcMs: BASE_NOW,
    createdUtcMs: BASE_NOW - 10_000,
  };
}

function createPendingTicket(overrides: Partial<ApprovalTicket> = {}): ApprovalTicket {
  return {
    id: TICKET_ID_1,
    idempotencyKey: 'lq-01J0000000000000000000TK01',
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
    status: 'PENDING',
    createdAtUtc: BASE_NOW,
    expiresAtUtc: BASE_NOW + 30_000,
    approvedAtUtc: null,
    dispatchedAtUtc: null,
    terminalAtUtc: null,
    decisionReason: null,
    filledQuantity: '0',
    brokerOrderId: null,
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
      evaluatedAtUtc: BASE_NOW,
    },
    approvalHash: HASH_64,
    ...overrides,
  };
}

function createAllowedVerdict(): RiskEvaluationVerdict {
  return {
    verdict: 'ALLOWED',
    vetoReasons: [],
    recommendedQty: '0.0450',
    notionalExposure: '4050.00',
    worstCaseLossAmount: '90.00',
    riskAmount: '90.00',
    riskPercent: 0.9,
    projectedOpenRiskPercent: 0.9,
    projectedSymbolExposurePercent: 40.5,
    rrRatio: 2.5,
    checks: [
      {
        rule: 'E_STOP_ACTIVE',
        passed: true,
        vetoCode: null,
        actual: 'DISARMED',
        limit: 'DISARMED',
      },
      { rule: 'MIN_RR_RATIO', passed: true, vetoCode: null, actual: '2.50', limit: '2.00' },
      { rule: 'MAX_RISK_PER_TRADE', passed: true, vetoCode: null, actual: '0.90%', limit: '1.00%' },
    ],
    evaluatedAtUtc: BASE_NOW,
    riskSnapshot: createPendingTicket().riskSnapshot,
  };
}

function createVetoedVerdict(): RiskEvaluationVerdict {
  return {
    ...createAllowedVerdict(),
    verdict: 'VETOED',
    vetoReasons: ['MIN_RR_VIOLATION'],
    rrRatio: 0.5,
    checks: [
      {
        rule: 'MIN_RR_RATIO',
        passed: false,
        vetoCode: 'MIN_RR_VIOLATION',
        actual: '0.50',
        limit: '2.00',
      },
    ],
  };
}

describe('Phase 8 Slice 8C Execution & Approvals UI', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState(null, '', '#/');
    FakeWebSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('activates FEATURE_FLAGS.APPROVAL_EXECUTION and respects false vs true gating', async () => {
    expect(FEATURE_FLAGS.APPROVAL_EXECUTION.enabled).toBe(true);
    expect(FEATURE_FLAGS.APPROVAL_EXECUTION.plannedLabel).toBe('Phase 8');

    const user = userEvent.setup();
    render(
      <App
        disableNetworkBootstrap
        approvalExecutionEnabled={false}
        initialSystemStatus={createSystemStatus(false)}
        initialSafetyState={createSafetyState(false)}
      />,
    );

    await user.click(screen.getByTestId('nav-rail-execution'));
    expect(screen.getByTestId('placeholder-screen-execution')).toBeInTheDocument();
    expect(screen.getByTestId('planned-badge-execution')).toHaveTextContent('Planned — Phase 8');
  });

  it('requires two-step human confirmation modal before dispatching approval and shows EXEC LOCKED + TESTNET separation', async () => {
    const user = userEvent.setup();
    const ticket = createPendingTicket({ expiresAtUtc: Date.now() + 28_000 });
    let approveCalls = 0;
    let capturedApproveHeaders: Record<string, string> = {};
    let capturedApproveBody: unknown = null;

    const orderResult: ExecutionOrder = {
      id: ORDER_ID_1,
      accountId: ACCOUNT_ID,
      approvalRequestId: ticket.id,
      clientOrderId: ticket.idempotencyKey,
      brokerOrderId: '400100',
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
      payloadHash: ticket.approvalHash,
      mode: 'APPROVAL',
      status: 'FILLED',
      rejectReason: null,
      reconciliationNote: null,
      createdUtcMs: BASE_NOW,
      updatedUtcMs: BASE_NOW,
    };

    const fillResult: ExecutionFill = {
      id: FILL_ID_1,
      orderId: ORDER_ID_1,
      brokerFillId: '9001001',
      executionTarget: 'testnet',
      symbol: 'BTCUSDT',
      side: 'BUY',
      price: '90000.00',
      qty: '0.0450',
      fee: '0.0450',
      feeAsset: 'USDT',
      filledUtcMs: BASE_NOW,
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === `/api/v1/approvals/${ticket.id}/approve` && method === 'POST') {
        approveCalls += 1;
        const headers = new Headers(init?.headers);
        capturedApproveHeaders = {
          idempotencyKey: headers.get('Idempotency-Key') ?? '',
        };
        capturedApproveBody = JSON.parse(String(init?.body ?? '{}'));
        return okJson({
          idempotentReplay: false,
          ticket: {
            ...ticket,
            status: 'FILLED',
            brokerOrderId: '400100',
            filledQuantity: '0.0450',
          },
          order: orderResult,
          fills: [fillResult],
        });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    render(
      <App
        disableNetworkBootstrap
        initialScreen="execution"
        initialSystemStatus={createSystemStatus(false)}
        initialSafetyState={createSafetyState(false)}
        initialExecutionStatus={createBrokerStatus()}
        initialExecutionAccount={createAccount()}
        initialExecutionRiskState={createRiskState('LIVE', false)}
        initialApprovalTickets={[ticket]}
      />,
    );

    expect(screen.getByTestId('execution-live-lock-badge')).toHaveTextContent(
      'EXEC LOCKED · LIVE_TRADING_ENABLED=false',
    );
    expect(screen.getByTestId('execution-testnet-badge')).toHaveTextContent(
      'TESTNET / SANDBOX · ACTIVE',
    );
    expect(screen.getByTestId(`approval-ttl-${ticket.id}`)).toHaveTextContent(/TTL/);

    // Step 1: Click Review & Approve — must open modal and NOT dispatch yet
    await user.click(screen.getByTestId(`approval-review-btn-${ticket.id}`));
    expect(approveCalls).toBe(0);

    const modal = screen.getByTestId('approval-confirm-modal');
    expect(modal).toBeInTheDocument();
    expect(within(modal).getByTestId('approval-confirm-target-badge')).toHaveTextContent(
      'TESTNET / SANDBOX',
    );
    expect(within(modal).getByTestId('approval-confirm-lock-badge')).toHaveTextContent(
      'EXEC LOCKED · LIVE_TRADING_ENABLED=false',
    );
    expect(within(modal).getByTestId('approval-confirm-hash')).toHaveTextContent(HASH_64);
    expect(within(modal).getByTestId('approval-confirm-idempotency')).toHaveTextContent(
      ticket.idempotencyKey,
    );
    // Safety rule: Cancel button receives initial focus, never Confirm & Dispatch
    expect(within(modal).getByTestId('approval-confirm-cancel-btn')).toHaveFocus();

    // Step 2: Confirm & Dispatch submits POST approve with Idempotency-Key & approvalHash
    await user.click(within(modal).getByTestId('approval-confirm-submit-btn'));

    await waitFor(() => {
      expect(approveCalls).toBe(1);
    });
    expect(capturedApproveHeaders['idempotencyKey']).toBe(ticket.idempotencyKey);
    expect(capturedApproveBody).toEqual({ approvalHash: HASH_64 });
    await waitFor(() => {
      expect(screen.queryByTestId('approval-confirm-modal')).not.toBeInTheDocument();
    });
    expect(screen.getByTestId(`execution-order-row-${ORDER_ID_1}`)).toHaveTextContent('FILLED');
    expect(screen.getByTestId(`execution-fill-row-${FILL_ID_1}`)).toHaveTextContent('9001001');
  });

  it('previews Risk Engine vetoes, handles expired TTL (409 TOKEN_EXPIRED), 403 LIVE_LOCKED, and 429 RATE_LIMITED', async () => {
    const user = userEvent.setup();
    const ticket = createPendingTicket({ expiresAtUtc: Date.now() + 25_000 });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === '/api/v1/execution/preview' && method === 'POST') {
        return okJson(createVetoedVerdict());
      }
      if (url === `/api/v1/approvals/${ticket.id}/approve` && method === 'POST') {
        return errorJson('TOKEN_EXPIRED', 'Approval ticket TTL (30s) has expired.', 409, {
          ticket: { ...ticket, status: 'EXPIRED' },
        });
      }
      if (url === `/api/v1/approvals/${ticket.id}/reject` && method === 'POST') {
        return errorJson(
          'RATE_LIMITED',
          'Execution mutation rate limit exceeded.',
          429,
          undefined,
          {
            'Retry-After': '12',
          },
        );
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    render(
      <App
        disableNetworkBootstrap
        initialScreen="execution"
        initialSystemStatus={createSystemStatus(false)}
        initialSafetyState={createSafetyState(false)}
        initialExecutionStatus={createBrokerStatus()}
        initialExecutionAccount={createAccount()}
        initialExecutionRiskState={createRiskState('LIVE', false)}
        initialApprovalTickets={[ticket]}
      />,
    );

    // Clicking PROD LOCKED target displays explicit 403 LIVE_LOCKED error without unlocking
    await user.click(screen.getByTestId('execution-target-locked-prod'));
    expect(screen.getByTestId('execution-action-error')).toHaveTextContent('403 LIVE_LOCKED');

    // Preview Risk renders VETOED + MIN_RR_VIOLATION badge
    await user.click(screen.getByTestId('execution-preview-risk-btn'));
    expect(await screen.findByTestId('execution-risk-verdict-badge')).toHaveTextContent('VETOED');
    expect(screen.getByTestId('execution-risk-veto-codes')).toHaveTextContent('MIN_RR_VIOLATION');

    // 429 Rate Limit displays Retry-After cleanly
    await user.click(screen.getByTestId(`approval-reject-btn-${ticket.id}`));
    expect(await screen.findByTestId('execution-action-error')).toHaveTextContent(
      'Retry after 12s',
    );

    // Expired TTL (409 TOKEN_EXPIRED) transitions ticket to EXPIRED and closes/surfaces error
    await user.click(screen.getByTestId(`approval-review-btn-${ticket.id}`));
    await user.click(screen.getByTestId('approval-confirm-submit-btn'));
    expect(await screen.findByTestId('execution-action-error')).toHaveTextContent(
      'Approval ticket TTL (30s) has expired.',
    );
  });

  it('preempts pending approval tickets immediately when Emergency Stop is triggered and handles /ws execution deltas', async () => {
    const user = userEvent.setup();
    const ticket1 = createPendingTicket({ id: TICKET_ID_1, expiresAtUtc: Date.now() + 25_000 });
    const ticket2 = createPendingTicket({
      id: TICKET_ID_2,
      idempotencyKey: 'lq-01J0000000000000000000TK02',
      symbol: 'ETHUSDT',
      expiresAtUtc: Date.now() + 25_000,
    });
    const openOrder: ExecutionOrder = {
      id: ORDER_ID_1,
      accountId: ACCOUNT_ID,
      approvalRequestId: null,
      clientOrderId: 'lq-01J00000000000000000000R01',
      brokerOrderId: '400200',
      executionTarget: 'testnet',
      provider: 'binance-spot-testnet',
      strategyId: 'smc-ict-baseline',
      symbol: 'BTCUSDT',
      side: 'BUY',
      orderType: 'LIMIT',
      qty: '0.0200',
      entryPrice: '89500.00',
      slPrice: '88000.00',
      tpPrice: '94000.00',
      filledQty: '0',
      avgFillPrice: null,
      payloadHash: HASH_64,
      mode: 'APPROVAL',
      status: 'ACKNOWLEDGED',
      rejectReason: null,
      reconciliationNote: null,
      createdUtcMs: BASE_NOW,
      updatedUtcMs: BASE_NOW,
    };

    let eStopEngaged = false;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === '/api/v1/system/status') {
        return okJson(createSystemStatus(eStopEngaged));
      }
      if (url === '/api/v1/safety/state') {
        return okJson(createSafetyState(eStopEngaged));
      }
      if (url === '/api/v1/settings') {
        return okJson({
          settings: DEFAULT_SETTINGS,
          providers: {
            binancePublic: {
              configured: false,
              permissionScope: 'public-read-only',
              lastVerifiedUtcMs: null,
            },
            gemini: { configured: false, permissionScope: 'none', lastVerifiedUtcMs: null },
            ollama: { configured: false, permissionScope: 'none', lastVerifiedUtcMs: null },
            telegram: { configured: false, permissionScope: 'none', lastVerifiedUtcMs: null },
          },
        });
      }
      if (url === '/api/v1/watchlist') {
        return okJson([]);
      }
      if (url === '/api/v1/system/health') {
        return okJson({
          status: 'OK',
          storage: { dbPath: ':memory:', integrity: 'OK', auditChainValid: true, auditRowCount: 1 },
          ringBuffer: { keyCount: 0, maxKeys: 24, maxCandlesPerKey: 1000 },
          marketData: {
            binanceEnabled: false,
            activeWsStreams: 0,
            throttler: { usedWeight1m: 0, maxWeight1m: 1200, headroomPct: 100 },
          },
          ai: {
            status: 'DETERMINISTIC_ONLY',
            dailyCallsUsed: 0,
            dailyCallCap: 200,
            gemini: { configured: false, circuitState: 'CLOSED' },
            ollama: { configured: false, circuitState: 'CLOSED' },
          },
        });
      }
      if (url === '/api/v1/market/providers' || url === '/api/v1/strategies') {
        return okJson([]);
      }
      if (url.startsWith('/api/v1/alerts')) {
        return okJson({ items: [] });
      }
      if (url === '/api/v1/execution/status') {
        return okJson(
          createBrokerStatus({
            emergencyStopEngaged: eStopEngaged,
            pendingApprovalsCount: eStopEngaged ? 0 : 1,
          }),
        );
      }
      if (url.startsWith('/api/v1/execution/account')) {
        return okJson({
          account: createAccount(),
          riskState: createRiskState('LIVE', eStopEngaged),
        });
      }
      if (url.startsWith('/api/v1/approvals')) {
        return okJson({
          items: eStopEngaged ? [{ ...ticket1, status: 'CANCELLED' }] : [ticket1],
        });
      }
      if (url.startsWith('/api/v1/execution/orders')) {
        return okJson({
          items: eStopEngaged ? [{ ...openOrder, status: 'CANCELLED' }] : [openOrder],
        });
      }
      if (url.startsWith('/api/v1/execution/fills')) {
        return okJson({ items: [] });
      }
      if (url.startsWith('/api/v1/execution/positions')) {
        return okJson({ items: [] });
      }
      if (url === '/api/v1/safety/emergency-stop' && method === 'POST') {
        eStopEngaged = true;
        return okJson(createSafetyState(true));
      }
      return okJson({});
    });

    render(<App initialScreen="execution" />);

    await waitFor(() => {
      expect(screen.getByTestId(`approval-ticket-card-${TICKET_ID_1}`)).toBeInTheDocument();
    });
    expect(screen.getByTestId(`execution-order-row-${ORDER_ID_1}`)).toHaveTextContent(
      'ACKNOWLEDGED',
    );

    // /ws execution delta adds a second pending approval ticket live
    const ws = FakeWebSocket.instances.at(-1);
    expect(ws).toBeDefined();
    act(() => {
      ws?.open();
      ws?.receive({
        v: 1,
        kind: 'delta',
        topic: 'execution',
        seq: 1,
        snapshotVersion: 1,
        sentAtUtcMs: BASE_NOW,
        data: { kind: 'APPROVAL_CREATED', ticket: ticket2 },
      });
    });

    expect(await screen.findByTestId(`approval-ticket-card-${TICKET_ID_2}`)).toBeInTheDocument();

    // Triggering 1-click Emergency Stop engages E-Stop, cancels pending approvals, and locks creation
    await user.click(screen.getByTestId('execution-estop-btn'));
    expect(await screen.findByTestId('execution-estop-alert')).toBeInTheDocument();
    expect(screen.getByTestId('execution-pending-empty')).toBeInTheDocument();
    expect(screen.getByTestId('execution-create-ticket-btn')).toBeDisabled();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/safety/emergency-stop',
      expect.objectContaining({ method: 'POST' }),
    );
  });
});
