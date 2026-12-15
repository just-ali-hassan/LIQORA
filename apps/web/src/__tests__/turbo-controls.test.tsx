// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  type SafetyStateResponse,
  type SystemStatus,
  type TurboEvaluationRecord,
  type TurboStatusResponse,
} from '@liqora/contracts';
import { App } from '../App.js';

const BASE_NOW = Date.UTC(2026, 11, 15, 16, 0, 0);
const STRATEGY_HASH = '1'.repeat(64);
const POLICY_HASH_1 = '2'.repeat(64);
const POLICY_HASH_2 = '3'.repeat(64);
const EVAL_ID_1 = '01J0000000000000000000TE01';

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
      ETHUSDT: {
        source: 'binance-public',
        isMock: false,
        feedState: 'HEALTHY',
        asOfUtcMs: BASE_NOW,
      },
    },
    lanModeEnabled: false,
  };
}

function createRiskState(scope: 'PAPER' | 'LIVE', engaged = false) {
  return {
    scope,
    emergencyStopEngaged: engaged,
    emergencyStopReason: engaged ? 'Owner triggered 1-click Emergency Stop' : null,
    emergencyStopAtUtcMs: engaged ? BASE_NOW : null,
    closeOpenPositionsOnStop: false,
    dailyRealizedPnl: '0.00',
    dailyLossPct: 0,
    dailyTradeCount: 0,
    dailyWindowDateUtc: '2026-12-15',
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

function createTurboStatus(
  options: {
    status?: 'DISARMED' | 'ARMED' | 'AUTO_DISARMED';
    disarmReason?: TurboStatusResponse['state']['disarmReason'];
    eligible?: boolean;
    policyHash?: string;
    maxOrdersPerDay?: number;
    recentEvaluations?: TurboEvaluationRecord[];
  } = {},
): TurboStatusResponse {
  const status = options.status ?? 'DISARMED';
  const eligible = options.eligible ?? false;
  const policyHash = options.policyHash ?? POLICY_HASH_1;
  return {
    state: {
      status,
      armedAtUtc: status === 'ARMED' ? BASE_NOW - 60_000 : null,
      expiresAtUtc: status === 'ARMED' ? Date.now() + 3_600_000 : null,
      disarmedAtUtc: status === 'AUTO_DISARMED' ? BASE_NOW : null,
      disarmReason: options.disarmReason ?? null,
      pinnedPolicyHash: status === 'ARMED' ? policyHash : null,
      dailyWindowDateUtc: '2026-12-15',
      ordersDispatchedToday: 0,
      lastOrderAtUtcBySymbol: {},
      lastDispatchedClientOrderId: null,
      sequence: 1,
    },
    policy: {
      allowedSymbols: ['BTCUSDT', 'ETHUSDT'],
      allowedTimeframes: ['15m', '1h'],
      minGrade: 'A',
      pinnedStrategyId: 'smc-ict-baseline',
      pinnedStrategyVersion: 1,
      pinnedStrategyHash: STRATEGY_HASH,
      maxOrdersPerDay: options.maxOrdersPerDay ?? 3,
      maxConsecutiveLosses: 2,
      cooldownMinutes: 30,
      maxRiskPerTradePct: 0.5,
      maxDailyLossPct: 2,
      executionTarget: 'testnet',
      armTtlMs: 14_400_000,
      soakGate: {
        soakDaysCompleted: eligible ? 14.2 : 3.5,
        completedApprovalTrades: eligible ? 22 : 4,
        unrecoveredUnknownOrders: 0,
        riskLimitBypasses: 0,
        auditChainFailures: 0,
        eStopInterruptionPassed: eligible,
        tiltAuditVerified: eligible,
        ownerAttestedAtUtc: null,
      },
      armingAttestation: {
        confirmationPhrase: status === 'ARMED' ? 'TURBO' : null,
        attestedByOwner: status === 'ARMED',
        attestedAtUtc: status === 'ARMED' ? BASE_NOW : null,
      },
    },
    policyHash,
    soakGate: {
      soakDaysCompleted: eligible ? 14.2 : 3.5,
      minSoakDaysRequired: 14,
      completedApprovalTrades: eligible ? 22 : 4,
      minApprovalTradesRequired: 20,
      earliestApprovalTradeUtcMs: BASE_NOW - 86_400_000 * 14,
      latestApprovalTradeUtcMs: BASE_NOW - 3_600_000,
      unrecoveredUnknownOrders: 0,
      riskLimitBypasses: 0,
      auditChainFailures: 0,
      eStopInterruptionPassed: eligible,
      tiltAuditVerified: eligible,
      ownerAttestedAtUtc: null,
      eligible,
      unmetReasons: eligible
        ? []
        : ['Soak duration 3.50d < required 14d.', 'Completed Approval trades 4 < required 20.'],
    },
    activeStrategy: {
      strategyId: 'smc-ict-baseline',
      strategyVersion: 1,
      strategyHash: STRATEGY_HASH,
      isEnabled: true,
    },
    liveTradingEnabled: false,
    binanceTestnetEnabled: true,
    turboFeatureFlagEnabled: true,
    recentEvaluations: options.recentEvaluations ?? [],
  };
}

function createTurboEvaluation(
  overrides: Partial<TurboEvaluationRecord> = {},
): TurboEvaluationRecord {
  return {
    id: EVAL_ID_1,
    idempotencyKey: 'lq-01J0000000000000000000TB01',
    dedupKey: 'BTCUSDT:15m:1765814400000',
    signalId: 'sig-1',
    symbol: 'BTCUSDT',
    timeframe: '15m',
    candleCloseTimeUtc: BASE_NOW,
    strategyId: 'smc-ict-baseline',
    strategyVersion: 1,
    strategyHash: STRATEGY_HASH,
    policyHash: POLICY_HASH_1,
    executionTarget: 'testnet',
    verdict: 'ALLOW_AUTO_DISPATCH',
    outcome: 'DISPATCHED',
    disarmReason: null,
    blockReasons: [],
    riskVetoes: [],
    liveOrderId: '01J0000000000000000000E001',
    brokerOrderId: '600123',
    detail: 'Broker FILLED (600123)',
    evaluatedAtUtc: BASE_NOW,
    createdAtUtc: BASE_NOW,
    ...overrides,
  };
}

describe('apps/web Phase 9 Slice 9C Turbo Execution Controls UI', () => {
  const originalWebSocket = window.WebSocket;

  beforeEach(() => {
    FakeWebSocket.instances = [];
    window.localStorage.clear();
    window.history.replaceState(null, '', '#/');
    Object.defineProperty(window, 'WebSocket', {
      configurable: true,
      writable: true,
      value: FakeWebSocket,
    });
  });

  afterEach(() => {
    cleanup();
    Object.defineProperty(window, 'WebSocket', {
      configurable: true,
      writable: true,
      value: originalWebSocket,
    });
    vi.restoreAllMocks();
  });

  it('honors turboExecutionEnabled=false placeholder and excludes turbo ws topic, while true enables active panel', async () => {
    const user = userEvent.setup();
    render(
      <App
        disableNetworkBootstrap
        turboExecutionEnabled={false}
        initialScreen="execution"
        initialSystemStatus={createSystemStatus()}
        initialSafetyState={createSafetyState()}
      />,
    );

    await user.click(screen.getByTestId('execution-workspace-tab-turbo'));
    expect(screen.getByTestId('turbo-planned-placeholder')).toBeInTheDocument();
    expect(screen.getByTestId('planned-badge-turbo')).toHaveTextContent('Planned — Phase 9');

    await user.click(screen.getByTestId('turbo-placeholder-back-btn'));
    expect(screen.getByTestId('execution-environment-header')).toBeInTheDocument();

    cleanup();
    render(
      <App
        disableNetworkBootstrap
        turboExecutionEnabled={true}
        initialScreen="execution"
        initialExecutionSubTab="turbo"
        initialSystemStatus={createSystemStatus()}
        initialSafetyState={createSafetyState()}
        initialTurboStatus={createTurboStatus()}
      />,
    );

    expect(screen.getByTestId('turbo-controls-panel')).toBeInTheDocument();
    expect(screen.getByTestId('turbo-phase-badge')).toHaveTextContent('Phase 9');
    expect(screen.getByTestId('turbo-status-badge')).toHaveTextContent('DISARMED');
    expect(screen.getByTestId('turbo-live-lock-badge')).toHaveTextContent(
      'EXEC LOCKED · LIVE_TRADING_ENABLED=false',
    );
    expect(screen.getByTestId('turbo-soak-gate-status')).toHaveTextContent('SOAK GATE UNMET');
  });

  it('renders unmet soak-gate refusal, 403 LIVE_LOCKED, inline validation, and 429 RATE_LIMITED', async () => {
    const user = userEvent.setup();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === '/api/v1/turbo/arm' && method === 'POST') {
        return errorJson(
          'RISK_REJECTED',
          'Phase 8 -> Phase 9 soak gate requirements are not satisfied.',
          422,
          { reasonCode: 'SOAK_GATE_UNMET' },
        );
      }
      if (url === '/api/v1/turbo/policy' && method === 'PUT') {
        return errorJson('RATE_LIMITED', 'Turbo mutation rate limit exceeded.', 429, undefined, {
          'Retry-After': '15',
        });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    render(
      <App
        disableNetworkBootstrap
        turboExecutionEnabled={true}
        initialScreen="execution"
        initialExecutionSubTab="turbo"
        initialSystemStatus={createSystemStatus()}
        initialSafetyState={createSafetyState()}
        initialTurboStatus={createTurboStatus({ eligible: false })}
      />,
    );

    expect(screen.getByTestId('turbo-soak-trades-count')).toHaveTextContent('4 / 20');
    expect(screen.getByTestId('turbo-soak-days-count')).toHaveTextContent('3.5d / 14d');
    expect(screen.getByTestId('turbo-soak-unmet-reasons')).toHaveTextContent(
      'Completed Approval trades 4 < required 20.',
    );

    // Clicking LIVE target when LIVE_TRADING_ENABLED=false stays locked with 403 LIVE_LOCKED notice
    await user.click(screen.getByTestId('turbo-target-live-locked-btn'));
    expect(screen.getByTestId('turbo-action-error')).toHaveTextContent('403 LIVE_LOCKED');

    // Two-step Arm modal: Cancel receives initial focus; unmet soak gate rejects cleanly
    await user.click(screen.getByTestId('turbo-arm-open-btn'));
    const modal = screen.getByTestId('arm-turbo-confirm-modal');
    expect(within(modal).getByTestId('arm-turbo-cancel-btn')).toHaveFocus();
    expect(within(modal).getByTestId('arm-turbo-soak-warning')).toHaveTextContent(
      'SOAK GATE UNMET',
    );

    await user.type(within(modal).getByTestId('arm-turbo-phrase-input'), 'TURBO');
    await user.click(within(modal).getByTestId('arm-turbo-submit-btn'));
    expect(await within(modal).findByTestId('arm-turbo-error')).toHaveTextContent(
      'SOAK_GATE_UNMET',
    );
    await user.click(within(modal).getByTestId('arm-turbo-cancel-btn'));

    // Inline Zod validation catches out-of-bounds maxOrdersPerDay
    const maxOrdersInput = screen.getByTestId('turbo-max-orders-input');
    await user.clear(maxOrdersInput);
    await user.type(maxOrdersInput, '99');
    await user.click(screen.getByTestId('turbo-save-policy-btn'));
    expect(screen.getByTestId('turbo-policy-validation-error')).toHaveTextContent(
      'Validation failed (maxOrdersPerDay)',
    );

    // Valid edit triggers 429 RATE_LIMITED handling cleanly
    await user.clear(maxOrdersInput);
    await user.type(maxOrdersInput, '2');
    await user.click(screen.getByTestId('turbo-save-policy-btn'));
    expect(await screen.findByTestId('turbo-action-error')).toHaveTextContent('429 RATE_LIMITED');
    expect(screen.getByTestId('turbo-action-error')).toHaveTextContent('Retry after 15s');
  });

  it('supports policy save auto-disarm notice, two-step Arm, instant Disarm, E_STOP / STRATEGY_HASH_DRIFT errors, and /ws turbo deltas', async () => {
    const user = userEvent.setup();
    let currentTurbo = createTurboStatus({ eligible: true, status: 'DISARMED' });
    let armMode: 'OK' | 'E_STOP' | 'HASH_DRIFT' | 'UNKNOWN_LOCK' = 'OK';

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url === '/api/v1/system/status') return okJson(createSystemStatus());
      if (url === '/api/v1/safety/state') return okJson(createSafetyState());
      if (url === '/api/v1/settings') {
        return okJson({
          settings: DEFAULT_SETTINGS,
          providers: {
            gemini: { configured: false, permissionScope: 'none', lastVerifiedUtcMs: null },
            ollama: { configured: false, permissionScope: 'none', lastVerifiedUtcMs: null },
            binancePublic: { configured: false, permissionScope: 'none', lastVerifiedUtcMs: null },
            telegram: { configured: false, permissionScope: 'none', lastVerifiedUtcMs: null },
          },
        });
      }
      if (
        url === '/api/v1/watchlist' ||
        url === '/api/v1/market/providers' ||
        url === '/api/v1/strategies'
      ) {
        return okJson([]);
      }
      if (
        url.startsWith('/api/v1/alerts') ||
        url.startsWith('/api/v1/approvals') ||
        url.startsWith('/api/v1/execution')
      ) {
        return okJson({ items: [] });
      }
      if (url === '/api/v1/turbo/status') {
        return okJson(currentTurbo);
      }
      if (url.startsWith('/api/v1/turbo/evaluations')) {
        return okJson({ items: currentTurbo.recentEvaluations });
      }
      if (url === '/api/v1/turbo/policy' && method === 'PUT') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { maxOrdersPerDay?: number };
        const wasArmed = currentTurbo.state.status === 'ARMED';
        currentTurbo = createTurboStatus({
          eligible: true,
          status: 'DISARMED',
          policyHash: POLICY_HASH_2,
          maxOrdersPerDay: body.maxOrdersPerDay ?? 2,
          recentEvaluations: currentTurbo.recentEvaluations,
        });
        return okJson({ status: currentTurbo, disarmedOnEdit: wasArmed });
      }
      if (url === '/api/v1/turbo/arm' && method === 'POST') {
        if (armMode === 'E_STOP') {
          return errorJson('EMERGENCY_STOP_ACTIVE', 'Emergency Stop is engaged.', 423);
        }
        if (armMode === 'HASH_DRIFT') {
          return errorJson(
            'PAYLOAD_MISMATCH',
            'Pinned strategy hash does not match active strategy.',
            409,
            { reasonCode: 'STRATEGY_HASH_DRIFT' },
          );
        }
        if (armMode === 'UNKNOWN_LOCK') {
          return errorJson('UNKNOWN_ORDER_LOCK', 'Unresolved UNKNOWN broker order active.', 409);
        }
        currentTurbo = createTurboStatus({
          eligible: true,
          status: 'ARMED',
          policyHash: currentTurbo.policyHash,
          maxOrdersPerDay: currentTurbo.policy.maxOrdersPerDay,
          recentEvaluations: currentTurbo.recentEvaluations,
        });
        return okJson(currentTurbo);
      }
      if (url === '/api/v1/turbo/disarm' && method === 'POST') {
        currentTurbo = createTurboStatus({
          eligible: true,
          status: 'DISARMED',
          disarmReason: 'MANUAL_DISARM',
          policyHash: currentTurbo.policyHash,
          maxOrdersPerDay: currentTurbo.policy.maxOrdersPerDay,
          recentEvaluations: currentTurbo.recentEvaluations,
        });
        return okJson(currentTurbo);
      }
      return okJson({});
    });

    render(<App initialScreen="execution" initialExecutionSubTab="turbo" />);

    expect(await screen.findByTestId('turbo-soak-gate-status')).toHaveTextContent('SOAK GATE MET');
    expect(screen.getByTestId('turbo-policy-disarm-notice')).toHaveTextContent(
      'automatically disarms Turbo',
    );

    const ws = FakeWebSocket.instances.at(-1);
    expect(ws).toBeDefined();
    act(() => {
      ws?.open();
    });
    const subFrame = JSON.parse(ws!.sentFrames[0]!) as { topics: string[] };
    expect(subFrame.topics).toContain('turbo');

    // 1. Arm failure states: E_STOP_ACTIVE, UNKNOWN_ORDER_LOCK, STRATEGY_HASH_DRIFT
    armMode = 'E_STOP';
    await user.click(screen.getByTestId('turbo-arm-open-btn'));
    const modal = screen.getByTestId('arm-turbo-confirm-modal');
    expect(within(modal).getByTestId('arm-turbo-cancel-btn')).toHaveFocus();
    await user.type(within(modal).getByTestId('arm-turbo-phrase-input'), 'TURBO');
    await user.click(within(modal).getByTestId('arm-turbo-submit-btn'));
    expect(await within(modal).findByTestId('arm-turbo-error')).toHaveTextContent('E_STOP_ACTIVE');

    armMode = 'UNKNOWN_LOCK';
    await user.click(within(modal).getByTestId('arm-turbo-submit-btn'));
    expect(await within(modal).findByTestId('arm-turbo-error')).toHaveTextContent(
      'UNKNOWN_ORDER_LOCK',
    );

    armMode = 'HASH_DRIFT';
    await user.click(within(modal).getByTestId('arm-turbo-submit-btn'));
    expect(await within(modal).findByTestId('arm-turbo-error')).toHaveTextContent(
      'STRATEGY_HASH_DRIFT',
    );

    // 2. Valid arming succeeds -> ARMED + TTL countdown + SafetyStatusBar badge
    armMode = 'OK';
    await user.click(within(modal).getByTestId('arm-turbo-submit-btn'));
    await waitFor(() => {
      expect(screen.queryByTestId('arm-turbo-confirm-modal')).not.toBeInTheDocument();
    });
    expect(screen.getByTestId('turbo-status-badge')).toHaveTextContent('ARMED');
    expect(screen.getByTestId('turbo-ttl-countdown')).toBeInTheDocument();
    expect(screen.getByTestId('status-turbo-badge')).toHaveTextContent('TURBO ARMED');

    // 3. Editing policy while ARMED automatically disarms & rotates policyHash
    const maxOrdersInput = screen.getByTestId('turbo-max-orders-input');
    await user.clear(maxOrdersInput);
    await user.type(maxOrdersInput, '2');
    await user.click(screen.getByTestId('turbo-save-policy-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('turbo-status-badge')).toHaveTextContent('DISARMED');
    });
    expect(screen.getByTestId('turbo-policy-hash')).toHaveTextContent(POLICY_HASH_2.slice(0, 10));

    // 4. Re-arm -> 1-tap instant Disarm Turbo
    await user.click(screen.getByTestId('turbo-arm-open-btn'));
    const modal2 = screen.getByTestId('arm-turbo-confirm-modal');
    await user.type(within(modal2).getByTestId('arm-turbo-phrase-input'), 'TURBO');
    await user.click(within(modal2).getByTestId('arm-turbo-submit-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('turbo-status-badge')).toHaveTextContent('ARMED');
    });
    await user.click(screen.getByTestId('turbo-disarm-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('turbo-status-badge')).toHaveTextContent('DISARMED');
    });

    // 5. /ws 'turbo' delta delivers evaluation dispatch & AUTO_DISARMED (STRATEGY_HASH_DRIFT)
    const dispatchEval = createTurboEvaluation();
    const autoDisarmState = createTurboStatus({
      eligible: true,
      status: 'AUTO_DISARMED',
      disarmReason: 'STRATEGY_HASH_DRIFT',
      recentEvaluations: [dispatchEval],
    });
    currentTurbo = autoDisarmState;

    act(() => {
      ws?.receive({
        v: 1,
        kind: 'delta',
        topic: 'turbo',
        seq: 2,
        snapshotVersion: 2,
        sentAtUtcMs: BASE_NOW,
        data: {
          kind: 'TURBO_DISPATCHED',
          state: createTurboStatus({ eligible: true, status: 'ARMED' }).state,
          policyHash: POLICY_HASH_2,
          soakGate: autoDisarmState.soakGate,
          evaluation: dispatchEval,
        },
      });
    });

    expect(await screen.findByTestId(`turbo-evaluation-row-${EVAL_ID_1}`)).toHaveTextContent(
      'ALLOW_AUTO_DISPATCH',
    );
    expect(screen.getByTestId(`turbo-evaluation-row-${EVAL_ID_1}`)).toHaveTextContent(
      'lq-01J0000000000000000000TB01',
    );

    act(() => {
      ws?.receive({
        v: 1,
        kind: 'delta',
        topic: 'turbo',
        seq: 3,
        snapshotVersion: 3,
        sentAtUtcMs: BASE_NOW + 1_000,
        data: {
          kind: 'TURBO_AUTO_DISARMED',
          state: autoDisarmState.state,
          policyHash: POLICY_HASH_2,
          soakGate: autoDisarmState.soakGate,
          disarmReason: 'STRATEGY_HASH_DRIFT',
          detail: 'Pinned strategy hash drift detected.',
        },
      });
    });

    expect(await screen.findByTestId('turbo-auto-disarmed-banner')).toHaveTextContent(
      'STRATEGY_HASH_DRIFT',
    );
    expect(screen.getByTestId('status-turbo-badge')).toHaveTextContent('TURBO AUTO-DISARMED');
  });
});
