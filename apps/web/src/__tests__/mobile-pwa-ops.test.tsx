// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  FEATURE_FLAGS,
  type AuthSessionResponse,
  type BackupManifest,
  type SafetyStateResponse,
  type SystemIntegrityResponse,
  type SystemStatus,
  type TurboStatusResponse,
} from '@liqora/contracts';
import { App } from '../App.js';

const BASE_NOW = Date.UTC(2026, 11, 16, 16, 0, 0);
const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const TIP_A = 'c'.repeat(64);
const TIP_B = 'd'.repeat(64);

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
    { status, headers: { 'Content-Type': 'application/json', ...headers } },
  );
}

function createSystemStatus(): SystemStatus {
  return {
    mode: 'SIGNAL',
    liveTradingEnabled: false,
    autoTradingGate: false,
    emergencyStop: { engaged: false, closeOpenPositionsOnStop: false },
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
        asOfUtcMs: BASE_NOW,
      },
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
    dailyWindowDateUtc: '2026-12-16',
    weeklyRealizedPnl: '0.00',
    weeklyLossPct: 0,
    weeklyWindowStartUtc: '2026-12-14',
    consecutiveLosses: 0,
    tiltLocked: false,
    tiltLockReason: null,
    tiltCooldownUntilUtcMs: null,
    updatedUtcMs: BASE_NOW,
  };
  return {
    mode: 'SIGNAL',
    liveTradingEnabled: false,
    autoTradingGate: false,
    paper: base,
    live: { ...base, scope: 'LIVE' },
  };
}

function createSettingsBundle() {
  return {
    settings: DEFAULT_SETTINGS,
    providers: {
      gemini: { configured: false, permissionScope: 'read-only', lastVerifiedUtcMs: null },
      ollama: { configured: false, permissionScope: 'local', lastVerifiedUtcMs: null },
      binancePublic: {
        configured: false,
        permissionScope: 'public-read-only',
        lastVerifiedUtcMs: null,
      },
      exnessMt5: { configured: false, permissionScope: 'disabled', lastVerifiedUtcMs: null },
      telegram: { configured: false, permissionScope: 'outbound-only', lastVerifiedUtcMs: null },
    },
  };
}

function createIntegrityResponse(tampered = false): SystemIntegrityResponse {
  return {
    status: tampered ? 'CRITICAL' : 'OK',
    sqliteQuickCheck: 'ok',
    schemaVersion: 14,
    walStatus: {
      journalMode: 'wal',
      walExists: true,
      walByteSize: 4096,
      shmExists: true,
    },
    auditVerification: {
      valid: !tampered,
      checkedRows: 12,
      lastSeq: 12,
      brokenAtSeq: tampered ? 7 : null,
      brokenAtEventId: tampered ? 'evt_tamper_007' : null,
      reason: tampered ? 'Audit payload hash mismatch at seq 7' : null,
    },
    backupSummary: {
      backupRootConfigured: true,
      totalBackups: 1,
      latestBackupId: 'bkp-manual-001',
      latestBackupUtcMs: BASE_NOW - 60_000,
      latestBackupKind: 'manual',
    },
  };
}

function createBackupManifest(id: string, sha = SHA_A, tip = TIP_A): BackupManifest {
  return {
    backupId: id,
    kind: 'manual',
    schemaVersion: 14,
    createdAtUtc: BASE_NOW,
    createdAtIso: new Date(BASE_NOW).toISOString(),
    dbFilename: `${id}.db`,
    dbByteSize: 65_536,
    dbSha256: sha,
    attachmentCount: 2,
    auditTipSeq: 12,
    auditTipHash: tip,
    attachmentChecksums: {},
  };
}

function createTurboStatus(): TurboStatusResponse {
  return {
    state: {
      status: 'DISARMED',
      armedAtUtc: null,
      expiresAtUtc: null,
      disarmedAtUtc: null,
      disarmReason: null,
      pinnedPolicyHash: null,
      dailyWindowDateUtc: '2026-12-16',
      ordersDispatchedToday: 0,
      lastOrderAtUtcBySymbol: {},
      lastDispatchedClientOrderId: null,
      sequence: 1,
    },
    policy: {
      allowedSymbols: ['BTCUSDT'],
      allowedTimeframes: ['15m'],
      minGrade: 'A',
      pinnedStrategyId: 'smc-ict-baseline',
      pinnedStrategyVersion: 1,
      pinnedStrategyHash: SHA_B,
      maxOrdersPerDay: 2,
      maxConsecutiveLosses: 2,
      cooldownMinutes: 30,
      maxRiskPerTradePct: 0.5,
      maxDailyLossPct: 1.5,
      executionTarget: 'testnet',
      armTtlMs: 14_400_000,
      soakGate: {
        soakDaysCompleted: 0,
        completedApprovalTrades: 0,
        unrecoveredUnknownOrders: 0,
        riskLimitBypasses: 0,
        auditChainFailures: 0,
        eStopInterruptionPassed: false,
        tiltAuditVerified: false,
        ownerAttestedAtUtc: null,
      },
      armingAttestation: {
        confirmationPhrase: null,
        attestedByOwner: false,
        attestedAtUtc: null,
      },
    },
    policyHash: SHA_A,
    soakGate: {
      soakDaysCompleted: 0,
      minSoakDaysRequired: 14,
      completedApprovalTrades: 0,
      minApprovalTradesRequired: 20,
      earliestApprovalTradeUtcMs: null,
      latestApprovalTradeUtcMs: null,
      unrecoveredUnknownOrders: 0,
      riskLimitBypasses: 0,
      auditChainFailures: 0,
      eStopInterruptionPassed: false,
      tiltAuditVerified: false,
      ownerAttestedAtUtc: null,
      eligible: false,
      unmetReasons: ['SOAK_DAYS_UNMET'],
    },
    activeStrategy: {
      strategyId: 'smc-ict-baseline',
      strategyVersion: 1,
      strategyHash: SHA_B,
      isEnabled: true,
    },
    liveTradingEnabled: false,
    binanceTestnetEnabled: true,
    turboFeatureFlagEnabled: true,
    recentEvaluations: [],
  };
}

describe('LIQORA Slice 10C Mobile PWA, System Ops & Remote Owner Auth UI', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState(null, '', '#/settings');
    FakeWebSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeWebSocket);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('enables FEATURE_FLAGS.MOBILE_VPS_HARDENING and honors both false and true centralized gating', () => {
    expect(FEATURE_FLAGS.MOBILE_VPS_HARDENING.enabled).toBe(true);
    expect(FEATURE_FLAGS.MOBILE_VPS_HARDENING.plannedLabel).toBe('Phase 10');

    render(
      <App
        disableNetworkBootstrap
        mobileVpsHardeningEnabled={false}
        initialScreen="settings"
        initialSystemStatus={createSystemStatus()}
        initialSafetyState={createSafetyState()}
      />,
    );

    expect(screen.getByTestId('settings-phase-badge')).toHaveTextContent('Phase 1 Partial');
    expect(screen.getByTestId('settings-system-ops-planned')).toHaveTextContent(
      'Planned — Phase 10',
    );
    expect(screen.queryByTestId('settings-system-ops-card')).toBeNull();

    cleanup();

    render(
      <App
        disableNetworkBootstrap
        mobileVpsHardeningEnabled={true}
        initialScreen="settings"
        initialSystemStatus={createSystemStatus()}
        initialSafetyState={createSafetyState()}
        initialSystemIntegrity={createIntegrityResponse(false)}
        initialSystemBackups={{
          backups: [createBackupManifest('bkp-manual-001')],
          retentionLimit: 14,
        }}
      />,
    );

    expect(screen.getByTestId('settings-phase-badge')).toHaveTextContent('Phase 10');
    expect(screen.getByTestId('settings-system-ops-card')).toBeInTheDocument();
    expect(screen.getByTestId('system-integrity-badge')).toHaveTextContent('INTACT');
  });

  it('renders TAMPER DETECTED alert with brokenAtEventId when audit hash-chain fails', () => {
    render(
      <App
        disableNetworkBootstrap
        mobileVpsHardeningEnabled={true}
        initialScreen="settings"
        initialSystemStatus={createSystemStatus()}
        initialSafetyState={createSafetyState()}
        initialSystemIntegrity={createIntegrityResponse(true)}
        initialSystemBackups={{ backups: [], retentionLimit: 14 }}
      />,
    );

    expect(screen.getByTestId('system-integrity-badge')).toHaveTextContent('TAMPER DETECTED');
    expect(screen.getByTestId('integrity-tamper-alert')).toHaveTextContent('evt_tamper_007');
    expect(screen.getByTestId('integrity-tamper-alert')).toHaveTextContent('brokenAtSeq: 7');
  });

  it('triggers verified hot backup with double-submit guard and handles 429 rate-limit cleanly', async () => {
    const user = userEvent.setup();
    const backups: BackupManifest[] = [createBackupManifest('bkp-manual-001')];
    let resolveBackupPost: ((resp: Response) => void) | null = null;
    let backupPostCount = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/v1/auth/session') {
        return okJson({
          authenticated: true,
          authRequired: false,
          lanModeEnabled: false,
          trustProxyTls: false,
          allowInsecureLanHttp: false,
          pinConfigured: false,
          bindingAddress: '127.0.0.1:8787',
          sessionId: null,
          expiresUtcMs: null,
        } satisfies AuthSessionResponse);
      }
      if (url === '/api/v1/system/status') return okJson(createSystemStatus());
      if (url === '/api/v1/safety/state') return okJson(createSafetyState());
      if (url === '/api/v1/settings') return okJson(createSettingsBundle());
      if (url === '/api/v1/watchlist') return okJson([]);
      if (url === '/api/v1/system/integrity') return okJson(createIntegrityResponse(false));
      if (url === '/api/v1/system/backups' && (!init?.method || init.method === 'GET')) {
        return okJson({ backups, retentionLimit: 14 });
      }
      if (url === '/api/v1/system/backups' && init?.method === 'POST') {
        backupPostCount += 1;
        if (backupPostCount === 1) {
          return new Promise<Response>((resolve) => {
            resolveBackupPost = resolve;
          });
        }
        return errorJson(
          'RATE_LIMITED',
          'Backup trigger rate limit exceeded.',
          429,
          { retryAfterSec: 42 },
          { 'Retry-After': '42' },
        );
      }
      return okJson({});
    });

    render(<App initialScreen="settings" />);

    await waitFor(() => {
      expect(screen.getByTestId('backup-manifest-bkp-manual-001')).toBeInTheDocument();
    });

    const triggerBtn = screen.getByTestId('create-verified-backup-btn');
    await user.click(triggerBtn);
    // Second click while in-flight must be ignored by double-submit guard
    await user.click(triggerBtn);
    expect(backupPostCount).toBe(1);
    expect(triggerBtn).toBeDisabled();

    const newBackup = createBackupManifest('bkp-manual-002', SHA_B, TIP_B);
    backups.unshift(newBackup);
    await act(async () => {
      resolveBackupPost?.(
        okJson(
          {
            backup: newBackup,
            verification: {
              valid: true,
              backupId: newBackup.backupId,
              integrityCheck: 'ok',
              checksumMatch: true,
              auditVerification: createIntegrityResponse(false).auditVerification,
              missingAttachments: [],
              mismatchedAttachments: [],
              reason: null,
            },
            prunedBackupIds: [],
          },
          201,
        ),
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('backup-manifest-bkp-manual-002')).toBeInTheDocument();
    });

    // Next click hits mocked 429 and displays Retry-After message
    await user.click(screen.getByTestId('create-verified-backup-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('system-ops-backup-error')).toHaveTextContent('retry after 42s');
    });
  });

  it('renders clean remote-auth Sign In gate on 401/authRequired, unlocks without storage leaks, and supports Sign Out', async () => {
    const user = userEvent.setup();
    let authenticated = false;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/v1/auth/session') {
        return okJson({
          authenticated,
          authRequired: true,
          lanModeEnabled: true,
          trustProxyTls: true,
          allowInsecureLanHttp: false,
          pinConfigured: true,
          bindingAddress: '0.0.0.0:8787',
          sessionId: authenticated ? 'ses_remote_10c' : null,
          expiresUtcMs: authenticated ? BASE_NOW + 3_600_000 : null,
        } satisfies AuthSessionResponse);
      }
      if (url === '/api/v1/auth/pin' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { passphrase?: string };
        if (body.passphrase !== 'captain-vps-passphrase') {
          return errorJson('UNAUTHORIZED', 'Invalid PIN or passphrase.', 401);
        }
        authenticated = true;
        return okJson({
          authenticated: true,
          sessionId: 'ses_remote_10c',
          expiresUtcMs: BASE_NOW + 3_600_000,
        });
      }
      if (url === '/api/v1/auth/logout' && init?.method === 'POST') {
        authenticated = false;
        return okJson({ revoked: true });
      }
      if (!authenticated) {
        return errorJson('UNAUTHORIZED', 'Owner authentication required.', 401);
      }
      if (url === '/api/v1/system/status') return okJson(createSystemStatus());
      if (url === '/api/v1/safety/state') return okJson(createSafetyState());
      if (url === '/api/v1/settings') return okJson(createSettingsBundle());
      if (url === '/api/v1/watchlist') return okJson([]);
      if (url === '/api/v1/system/integrity') return okJson(createIntegrityResponse(false));
      if (url === '/api/v1/system/backups') return okJson({ backups: [], retentionLimit: 14 });
      return okJson({});
    });

    render(<App initialScreen="settings" />);

    await waitFor(() => {
      expect(screen.getByTestId('owner-auth-gate')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('settings-screen')).toBeNull();

    // Wrong passphrase shows error
    await user.type(screen.getByTestId('owner-passphrase-input'), 'wrong-pass');
    await user.click(screen.getByTestId('owner-sign-in-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('owner-auth-error')).toHaveTextContent('Invalid PIN or passphrase');
    });

    // Correct passphrase unlocks workspace and never leaks secrets into web storage
    await user.clear(screen.getByTestId('owner-passphrase-input'));
    await user.type(screen.getByTestId('owner-passphrase-input'), 'captain-vps-passphrase');
    await user.click(screen.getByTestId('owner-sign-in-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('settings-screen')).toBeInTheDocument();
    });
    expect(screen.getByTestId('remote-session-controls')).toHaveTextContent('ses_remote_10c');
    expect(JSON.stringify(window.localStorage)).not.toContain('captain-vps-passphrase');
    expect(JSON.stringify(window.sessionStorage)).not.toContain('captain-vps-passphrase');

    // Sign out locks gate again
    await user.click(screen.getByTestId('auth-sign-out-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('owner-auth-gate')).toBeInTheDocument();
    });
  });

  it('displays offline read-only banner and disables mutating actions across screens when offline', async () => {
    render(
      <App
        disableNetworkBootstrap
        initialOffline={false}
        initialScreen="settings"
        initialSystemStatus={createSystemStatus()}
        initialSafetyState={createSafetyState()}
        initialSystemIntegrity={createIntegrityResponse(false)}
        initialSystemBackups={{
          backups: [createBackupManifest('bkp-manual-001')],
          retentionLimit: 14,
        }}
        initialTurboStatus={createTurboStatus()}
      />,
    );

    expect(screen.queryByTestId('offline-readonly-banner')).toBeNull();
    expect(screen.getByTestId('create-verified-backup-btn')).toBeEnabled();

    // Trigger browser offline event
    await act(async () => {
      fireEvent(window, new Event('offline'));
    });

    expect(screen.getByTestId('offline-readonly-banner')).toBeInTheDocument();
    expect(screen.getByTestId('create-verified-backup-btn')).toBeDisabled();
    // Cached read view remains accessible
    expect(screen.getByTestId('backup-manifest-bkp-manual-001')).toBeInTheDocument();

    cleanup();

    // Verify Paper Trading and Execution Turbo mutating actions also disable when offline
    render(
      <App
        disableNetworkBootstrap
        initialOffline={true}
        initialScreen="paper"
        initialSystemStatus={createSystemStatus()}
        initialSafetyState={createSafetyState()}
      />,
    );
    expect(screen.getByTestId('offline-readonly-banner')).toBeInTheDocument();
    expect(screen.getByTestId('paper-submit-order-btn')).toBeDisabled();
    expect(screen.getByTestId('paper-reset-account-btn')).toBeDisabled();

    cleanup();

    render(
      <App
        disableNetworkBootstrap
        initialOffline={true}
        initialScreen="execution"
        initialExecutionSubTab="turbo"
        initialSystemStatus={createSystemStatus()}
        initialSafetyState={createSafetyState()}
        initialTurboStatus={createTurboStatus()}
      />,
    );
    expect(screen.getByTestId('offline-readonly-banner')).toBeInTheDocument();
    expect(screen.getByTestId('turbo-save-policy-btn')).toBeDisabled();
    expect(screen.getByTestId('turbo-arm-open-btn')).toBeDisabled();
  });
});
