import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  XCircle,
  Zap,
} from 'lucide-react';
import {
  FEATURE_FLAGS,
  UpdateTurboPolicyRequestSchema,
  type DataProvenance,
  type Timeframe,
  type TurboEvaluationOutcome,
  type TurboMinGrade,
} from '@liqora/contracts';
import { formatProvenanceLabel } from '../lib/provenance.js';
import { formatTimestampInTimezone } from '../lib/timezone.js';
import { useAppState } from '../state/AppStateContext.js';
import { formatTurboApiError } from '../state/useTurboState.js';
import { ArmTurboConfirmModal } from './ArmTurboConfirmModal.js';

const STARTER_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XAUUSD', 'EURUSD', 'NAS100'] as const;
const ALLOWED_TIMEFRAMES: readonly Timeframe[] = ['15m', '1h', '4h', '1D'];
const MIN_GRADES: readonly TurboMinGrade[] = ['A+', 'A', 'B'];
const TTL_OPTIONS = [
  { label: '15 minutes', ms: 900_000 },
  { label: '1 hour', ms: 3_600_000 },
  { label: '4 hours (Default)', ms: 14_400_000 },
  { label: '12 hours', ms: 43_200_000 },
  { label: '24 hours', ms: 86_400_000 },
] as const;

const OUTCOME_FILTERS: readonly { value: '' | TurboEvaluationOutcome; label: string }[] = [
  { value: '', label: 'All Outcomes' },
  { value: 'DISPATCHED', label: 'DISPATCHED (ALLOW)' },
  { value: 'BLOCKED', label: 'BLOCKED' },
  { value: 'AUTO_DISARMED', label: 'AUTO_DISARMED' },
  { value: 'BROKER_REJECTED', label: 'BROKER_REJECTED' },
  { value: 'BROKER_UNKNOWN', label: 'BROKER_UNKNOWN' },
];

function truncateHash(hash: string): string {
  if (hash.length <= 20) {
    return hash;
  }
  return `${hash.slice(0, 10)}…${hash.slice(-8)}`;
}

function formatCountdown(msRemaining: number): string {
  if (msRemaining <= 0) {
    return '00:00';
  }
  const totalSec = Math.ceil(msRemaining / 1_000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function TurboControlsPanel() {
  const {
    turboStatus,
    turboEvaluations,
    turboEvaluationsNextCursor,
    turboLoading,
    turboMutating,
    turboError,
    refreshTurboState,
    loadMoreTurboEvaluations,
    saveTurboPolicyAction,
    armTurboAction,
    disarmTurboAction,
    systemStatus,
    watchlist,
    uiSettings,
    nowUtcMs,
    emergencyStopEngaged,
    triggerEmergencyStop,
    setDisarmDialogOpen,
    executionOrders,
    executionStatus,
    pushToast,
    isOffline,
  } = useAppState();

  // Policy draft state synchronized from persisted server policy
  const [allowedSymbols, setAllowedSymbols] = useState<string[]>(['BTCUSDT', 'ETHUSDT']);
  const [allowedTimeframes, setAllowedTimeframes] = useState<Timeframe[]>(['15m', '1h']);
  const [minGrade, setMinGrade] = useState<TurboMinGrade>('A');
  const [maxOrdersPerDay, setMaxOrdersPerDay] = useState<string>('3');
  const [maxConsecutiveLosses, setMaxConsecutiveLosses] = useState<string>('2');
  const [cooldownMinutes, setCooldownMinutes] = useState<string>('30');
  const [maxRiskPerTradePct, setMaxRiskPerTradePct] = useState<string>('0.5');
  const [maxDailyLossPct, setMaxDailyLossPct] = useState<string>('2');
  const [armTtlMs, setArmTtlMs] = useState<number>(14_400_000);
  const [executionTarget, setExecutionTarget] = useState<'testnet' | 'live'>('testnet');
  const [policyDirty, setPolicyDirty] = useState<boolean>(false);

  const [validationError, setValidationError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [armModalOpen, setArmModalOpen] = useState<boolean>(false);
  const [armModalError, setArmModalError] = useState<string | null>(null);

  const [outcomeFilter, setOutcomeFilter] = useState<'' | TurboEvaluationOutcome>('');
  const [symbolFilter, setSymbolFilter] = useState<string>('');

  const syncedPolicyHash = turboStatus?.policyHash ?? null;
  useEffect(() => {
    if (!turboStatus || policyDirty) {
      return;
    }
    const p = turboStatus.policy;
    setAllowedSymbols([...p.allowedSymbols]);
    setAllowedTimeframes([...p.allowedTimeframes]);
    setMinGrade(p.minGrade);
    setMaxOrdersPerDay(String(p.maxOrdersPerDay));
    setMaxConsecutiveLosses(String(p.maxConsecutiveLosses));
    setCooldownMinutes(String(p.cooldownMinutes));
    setMaxRiskPerTradePct(String(p.maxRiskPerTradePct));
    setMaxDailyLossPct(String(p.maxDailyLossPct));
    setArmTtlMs(p.armTtlMs);
    setExecutionTarget(p.executionTarget);
  }, [policyDirty, syncedPolicyHash, turboStatus]);

  const liveTradingEnabled =
    turboStatus?.liveTradingEnabled ??
    executionStatus?.liveTradingEnabled ??
    systemStatus?.liveTradingEnabled ??
    false;
  const binanceTestnetEnabled =
    turboStatus?.binanceTestnetEnabled ?? executionStatus?.binanceTestnetEnabled ?? false;
  const unknownOrderLockActive =
    executionStatus?.unknownOrderLockActive ?? executionOrders.some((o) => o.status === 'UNKNOWN');

  const armingState = turboStatus?.state ?? null;
  const soakGate = turboStatus?.soakGate ?? null;
  const persistedPolicy = turboStatus?.policy ?? null;
  const activeStrategy = turboStatus?.activeStrategy ?? null;

  const strategyDrifted = Boolean(
    persistedPolicy &&
    (!activeStrategy ||
      !activeStrategy.isEnabled ||
      activeStrategy.strategyId !== persistedPolicy.pinnedStrategyId ||
      activeStrategy.strategyVersion !== persistedPolicy.pinnedStrategyVersion ||
      activeStrategy.strategyHash !== persistedPolicy.pinnedStrategyHash),
  );

  const ttlRemainingMs =
    armingState?.status === 'ARMED' && armingState.expiresAtUtc !== null
      ? Math.max(0, armingState.expiresAtUtc - nowUtcMs)
      : 0;

  const symbolProvenanceList = useMemo(() => {
    const syms = allowedSymbols.length > 0 ? allowedSymbols : ['BTCUSDT'];
    return syms.map((sym) => {
      const upper = sym.toUpperCase();
      const fromFeeds = systemStatus?.feeds[upper];
      const fromWl = watchlist.find((w) => w.symbol === upper)?.provenance;
      const provenance: DataProvenance = fromFeeds ??
        fromWl ?? {
          source: 'mock-seeded',
          isMock: true,
          feedState: 'HEALTHY',
          asOfUtcMs: 0,
        };
      return { symbol: upper, provenance };
    });
  }, [allowedSymbols, systemStatus?.feeds, watchlist]);

  const filteredEvaluations = useMemo(() => {
    return turboEvaluations.filter((item) => {
      if (outcomeFilter && item.outcome !== outcomeFilter) {
        return false;
      }
      if (symbolFilter && item.symbol.toUpperCase() !== symbolFilter.toUpperCase()) {
        return false;
      }
      return true;
    });
  }, [outcomeFilter, symbolFilter, turboEvaluations]);

  const toggleSymbol = (sym: string) => {
    setPolicyDirty(true);
    setValidationError(null);
    setAllowedSymbols((prev) => {
      if (prev.includes(sym)) {
        return prev.length > 1 ? prev.filter((s) => s !== sym) : prev;
      }
      return [...prev, sym];
    });
  };

  const toggleTimeframe = (tf: Timeframe) => {
    setPolicyDirty(true);
    setValidationError(null);
    setAllowedTimeframes((prev) => {
      if (prev.includes(tf)) {
        return prev.length > 1 ? prev.filter((item) => item !== tf) : prev;
      }
      return [...prev, tf];
    });
  };

  const buildValidatedPolicyPayload = () => {
    const candidate = {
      allowedSymbols,
      allowedTimeframes,
      minGrade,
      ...(activeStrategy
        ? {
            pinnedStrategyId: activeStrategy.strategyId,
            pinnedStrategyVersion: activeStrategy.strategyVersion,
            pinnedStrategyHash: activeStrategy.strategyHash,
          }
        : persistedPolicy
          ? {
              pinnedStrategyId: persistedPolicy.pinnedStrategyId,
              pinnedStrategyVersion: persistedPolicy.pinnedStrategyVersion,
              pinnedStrategyHash: persistedPolicy.pinnedStrategyHash,
            }
          : {}),
      maxOrdersPerDay: Number(maxOrdersPerDay),
      maxConsecutiveLosses: Number(maxConsecutiveLosses),
      cooldownMinutes: Number(cooldownMinutes),
      maxRiskPerTradePct: Number(maxRiskPerTradePct),
      maxDailyLossPct: Number(maxDailyLossPct),
      executionTarget,
      armTtlMs,
    };
    return UpdateTurboPolicyRequestSchema.safeParse(candidate);
  };

  const handleSavePolicy = async (event: FormEvent) => {
    event.preventDefault();
    setValidationError(null);
    setActionError(null);

    const parsed = buildValidatedPolicyPayload();
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      const fieldPath = firstIssue?.path.join('.') || 'policy';
      setValidationError(
        `Validation failed (${fieldPath}): ${firstIssue?.message ?? 'Invalid value.'}`,
      );
      return;
    }

    try {
      const res = await saveTurboPolicyAction(parsed.data);
      setPolicyDirty(false);
      if (res.disarmedOnEdit) {
        setActionError(null);
      }
    } catch (err) {
      setActionError(formatTurboApiError(err, 'Failed to save bounded Turbo policy.'));
    }
  };

  const handleOpenArmModal = () => {
    setActionError(null);
    setValidationError(null);
    setArmModalError(null);
    if (!turboStatus) {
      setActionError('Turbo status not loaded yet. Refresh before arming.');
      return;
    }
    if (policyDirty) {
      setValidationError('Save your pending Turbo policy edits before opening Arm Turbo.');
      return;
    }
    setArmModalOpen(true);
  };

  const handleConfirmArm = async (confirmationPhrase: string) => {
    if (!turboStatus) {
      return;
    }
    setArmModalError(null);
    setActionError(null);
    try {
      await armTurboAction({
        confirmationPhrase,
        policyHash: turboStatus.policyHash,
        pinnedStrategyHash: turboStatus.policy.pinnedStrategyHash,
        ownerAttested: true,
      });
      setArmModalOpen(false);
    } catch (err) {
      const formatted = formatTurboApiError(err, 'Failed to arm Turbo execution.');
      setArmModalError(formatted);
      setActionError(formatted);
    }
  };

  const handleInstantDisarm = async () => {
    setActionError(null);
    try {
      await disarmTurboAction('Owner manual 1-tap disarm');
    } catch (err) {
      setActionError(formatTurboApiError(err, 'Failed to disarm Turbo execution.'));
    }
  };

  const soakDaysPct = soakGate
    ? Math.min(100, Math.round((soakGate.soakDaysCompleted / soakGate.minSoakDaysRequired) * 100))
    : 0;
  const soakTradesPct = soakGate
    ? Math.min(
        100,
        Math.round((soakGate.completedApprovalTrades / soakGate.minApprovalTradesRequired) * 100),
      )
    : 0;

  return (
    <div className="space-y-5" data-testid="turbo-controls-panel">
      {/* 1. Persistent Turbo State, Mode & Safety Header */}
      <div
        className="rounded-[14px] border border-border-strong bg-bg-surface p-4"
        data-testid="turbo-state-header"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Zap className="h-5 w-5 text-accent-strong" aria-hidden="true" />
            <h1 id="execution-heading" className="text-lg font-semibold text-text-primary">
              Turbo Execution Controls
            </h1>
            <span
              className="rounded-full border border-border-strong bg-bg-elevated px-2.5 py-0.5 text-xs font-semibold text-accent-strong"
              data-testid="turbo-phase-badge"
            >
              {FEATURE_FLAGS.TURBO_EXECUTION.plannedLabel}
            </span>

            {/* Turbo Arming State Badge */}
            <span
              className={`tabular-nums inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-bold ${
                armingState?.status === 'ARMED'
                  ? 'border-accent bg-accent-strong text-accent-on-fill'
                  : armingState?.status === 'AUTO_DISARMED'
                    ? 'warn-striped-badge border-warn'
                    : 'border-border-strong bg-bg-elevated text-text-primary'
              }`}
              data-testid="turbo-status-badge"
            >
              <span>{armingState?.status ?? 'DISARMED'}</span>
              {armingState?.status === 'ARMED' && (
                <span data-testid="turbo-ttl-countdown">
                  · TTL {formatCountdown(ttlRemainingMs)}
                </span>
              )}
            </span>

            {/* Target & Live-Lock Separation */}
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-bold ${
                persistedPolicy?.executionTarget === 'live'
                  ? 'border-danger bg-danger text-danger-on-fill'
                  : binanceTestnetEnabled
                    ? 'border-ok/40 bg-bg-elevated text-ok-text'
                    : 'border-border-subtle bg-bg-elevated text-text-secondary'
              }`}
              data-testid="turbo-target-badge"
            >
              <ShieldCheck className="h-3 w-3" aria-hidden="true" />
              <span>
                {persistedPolicy?.executionTarget === 'live' ? 'PRODUCTION' : 'TESTNET / SANDBOX'}
              </span>
            </span>

            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-bold ${
                liveTradingEnabled
                  ? 'border-danger bg-danger text-danger-on-fill'
                  : 'border-border-strong bg-bg-elevated text-text-primary'
              }`}
              data-testid="turbo-live-lock-badge"
            >
              <Lock className="h-3 w-3" aria-hidden="true" />
              <span>
                {liveTradingEnabled ? 'EXEC ARMED' : 'EXEC LOCKED · LIVE_TRADING_ENABLED=false'}
              </span>
            </span>
          </div>

          {/* Immediate 1-tap Safety Actions */}
          <div className="flex flex-wrap items-center gap-2">
            {armingState?.status === 'ARMED' && (
              <button
                type="button"
                onClick={() => {
                  void handleInstantDisarm();
                }}
                disabled={turboMutating}
                data-testid="turbo-disarm-btn"
                className="estop-instant inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] border border-warn bg-bg-elevated px-3.5 py-2 text-xs font-bold text-warn-text hover:bg-bg-overlay disabled:opacity-50"
              >
                <ShieldAlert className="h-4 w-4" aria-hidden="true" />
                <span>Disarm Turbo</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                void refreshTurboState();
              }}
              disabled={turboLoading}
              data-testid="turbo-refresh-btn"
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] border border-border-subtle bg-bg-elevated px-3 py-2 text-xs font-medium text-text-primary hover:bg-bg-overlay disabled:opacity-50"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Refresh</span>
            </button>

            {emergencyStopEngaged ? (
              <button
                type="button"
                onClick={() => setDisarmDialogOpen(true)}
                data-testid="turbo-estop-disarm-btn"
                className="estop-instant inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] bg-danger px-3.5 py-2 text-xs font-bold text-danger-on-fill hover:opacity-90"
              >
                <ShieldAlert className="h-4 w-4" aria-hidden="true" />
                <span>E-STOP ENGAGED · Disarm…</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  void triggerEmergencyStop();
                }}
                data-testid="turbo-estop-btn"
                className="estop-instant inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] border border-danger bg-bg-elevated px-3.5 py-2 text-xs font-bold text-text-primary hover:bg-danger hover:text-danger-on-fill"
              >
                <ShieldAlert className="h-4 w-4 text-bear-text" aria-hidden="true" />
                <span>Emergency Stop</span>
              </button>
            )}
          </div>
        </div>

        {/* Symbol Data Provenance Strip */}
        <div
          className="mt-3 flex flex-wrap items-center gap-2 text-xs"
          data-testid="turbo-provenance-strip"
        >
          <span className="text-text-secondary">Allowed Feed Provenance:</span>
          {symbolProvenanceList.map(({ symbol, provenance }) => (
            <span
              key={symbol}
              className={
                provenance.isMock
                  ? 'warn-striped-badge inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-bold'
                  : 'inline-flex items-center gap-1 rounded border border-ok/40 bg-bg-elevated px-2 py-0.5 text-[11px] font-semibold text-ok-text'
              }
            >
              {provenance.isMock ? (
                <AlertTriangle className="h-3 w-3" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
              )}
              <span>
                {symbol}: {formatProvenanceLabel(provenance)}
              </span>
            </span>
          ))}
        </div>
      </div>

      {/* AUTO_DISARMED Explicit Reason Banner */}
      {armingState?.status === 'AUTO_DISARMED' && (
        <div
          role="alert"
          className="warn-striped-subtle flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-warn p-4 text-xs"
          data-testid="turbo-auto-disarmed-banner"
        >
          <div className="flex items-start gap-2">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div>
              <div className="font-bold">
                TURBO AUTO-DISARMED — Reason: {armingState.disarmReason ?? 'SAFETY_TRIGGER'}
              </div>
              <div className="mt-0.5 text-text-secondary">
                Autonomous order dispatch is halted. Resolve the underlying condition before
                explicitly re-arming Turbo.
                {armingState.disarmedAtUtc !== null && (
                  <span className="tabular-nums ml-1.5">
                    ({formatTimestampInTimezone(armingState.disarmedAtUtc, uiSettings.timezone)})
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Action / API Error Banner */}
      {(actionError || turboError) && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-[12px] border border-danger bg-bg-surface px-4 py-3 text-xs font-medium text-bear-text"
          data-testid="turbo-action-error"
        >
          <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{actionError ?? turboError}</span>
        </div>
      )}

      {/* 2. Phase 8 -> Phase 9 Soak Gate Progress Card */}
      <div
        className="rounded-[14px] border border-border-subtle bg-bg-surface p-4"
        data-testid="turbo-soak-gate-card"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-text-primary">
              Phase 8 → Phase 9 Soak Gate (Server-Computed)
            </h3>
            <p className="text-xs text-text-secondary">
              Derived strictly from persisted SQLite Approval Mode history and audit integrity. Zero
              client-side overrides.
            </p>
          </div>
          <span
            className={`rounded-full border px-3 py-1 text-xs font-bold ${
              soakGate?.eligible
                ? 'border-ok/40 bg-bg-elevated text-ok-text'
                : 'warn-striped-subtle border-warn'
            }`}
            data-testid="turbo-soak-gate-status"
          >
            {soakGate?.eligible ? 'SOAK GATE MET' : 'SOAK GATE UNMET'}
          </span>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3">
            <div className="flex items-center justify-between text-xs">
              <span className="text-text-secondary">Completed Approval Mode Trades</span>
              <span
                className="tabular-nums font-bold text-text-primary"
                data-testid="turbo-soak-trades-count"
              >
                {soakGate?.completedApprovalTrades ?? 0} /{' '}
                {soakGate?.minApprovalTradesRequired ?? 20}
              </span>
            </div>
            <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-bg-base">
              <div
                className="h-full rounded-full bg-accent-strong transition-all"
                style={{ width: `${soakTradesPct}%` }}
              />
            </div>
          </div>

          <div className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3">
            <div className="flex items-center justify-between text-xs">
              <span className="text-text-secondary">Elapsed Soak Duration</span>
              <span
                className="tabular-nums font-bold text-text-primary"
                data-testid="turbo-soak-days-count"
              >
                {(soakGate?.soakDaysCompleted ?? 0).toFixed(1)}d /{' '}
                {soakGate?.minSoakDaysRequired ?? 14}d
              </span>
            </div>
            <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-bg-base">
              <div
                className="h-full rounded-full bg-accent-strong transition-all"
                style={{ width: `${soakDaysPct}%` }}
              />
            </div>
          </div>
        </div>

        <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-5">
          <div className="rounded-[8px] border border-border-subtle bg-bg-elevated px-2.5 py-2">
            <div className="text-[11px] text-text-secondary">Unrecovered UNKNOWN</div>
            <div className="tabular-nums mt-0.5 font-bold text-text-primary">
              {soakGate?.unrecoveredUnknownOrders ?? 0}
            </div>
          </div>
          <div className="rounded-[8px] border border-border-subtle bg-bg-elevated px-2.5 py-2">
            <div className="text-[11px] text-text-secondary">Risk Bypasses</div>
            <div className="tabular-nums mt-0.5 font-bold text-text-primary">
              {soakGate?.riskLimitBypasses ?? 0}
            </div>
          </div>
          <div className="rounded-[8px] border border-border-subtle bg-bg-elevated px-2.5 py-2">
            <div className="text-[11px] text-text-secondary">Audit Failures</div>
            <div className="tabular-nums mt-0.5 font-bold text-text-primary">
              {soakGate?.auditChainFailures ?? 0}
            </div>
          </div>
          <div className="rounded-[8px] border border-border-subtle bg-bg-elevated px-2.5 py-2">
            <div className="text-[11px] text-text-secondary">E-Stop Drill</div>
            <div
              className={`mt-0.5 font-bold ${
                soakGate?.eStopInterruptionPassed ? 'text-ok-text' : 'text-text-secondary'
              }`}
            >
              {soakGate?.eStopInterruptionPassed ? 'PASSED' : 'PENDING'}
            </div>
          </div>
          <div className="rounded-[8px] border border-border-subtle bg-bg-elevated px-2.5 py-2">
            <div className="text-[11px] text-text-secondary">Tilt Audit</div>
            <div
              className={`mt-0.5 font-bold ${
                soakGate?.tiltAuditVerified ? 'text-ok-text' : 'text-text-secondary'
              }`}
            >
              {soakGate?.tiltAuditVerified ? 'VERIFIED' : 'PENDING'}
            </div>
          </div>
        </div>

        {soakGate && !soakGate.eligible && soakGate.unmetReasons.length > 0 && (
          <ul
            className="mt-3 list-disc space-y-1 pl-5 text-xs text-warn-text"
            data-testid="turbo-soak-unmet-reasons"
          >
            {soakGate.unmetReasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        )}
      </div>

      {/* Main Grid: Left Bounded Policy Editor + Right Evaluation & Dispatch Audit Log */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* 3. Bounded Turbo Policy Editor */}
        <form
          noValidate
          onSubmit={(e) => {
            void handleSavePolicy(e);
          }}
          className="space-y-4 rounded-[14px] border border-border-subtle bg-bg-surface p-4 lg:col-span-5"
          data-testid="turbo-policy-form"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-text-primary">Bounded Turbo Policy</h3>
            <span
              className="tabular-nums rounded border border-border-subtle bg-bg-elevated px-2 py-0.5 font-mono text-[11px] text-text-secondary"
              title={turboStatus?.policyHash ?? ''}
              data-testid="turbo-policy-hash"
            >
              policyHash: {turboStatus ? truncateHash(turboStatus.policyHash) : 'loading…'}
            </span>
          </div>

          <div
            className="rounded-[8px] border border-border-strong bg-bg-elevated px-3 py-2 text-xs text-text-secondary"
            data-testid="turbo-policy-disarm-notice"
          >
            Saving policy edits while Turbo is <strong className="text-text-primary">ARMED</strong>{' '}
            automatically disarms Turbo (<strong className="text-text-primary">DISARMED</strong>)
            and rotates <code>policyHash</code>.
          </div>

          {/* Allowed Symbols */}
          <div>
            <span className="block text-[11px] font-medium text-text-secondary">
              Allowed Symbols (min 1)
            </span>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {STARTER_SYMBOLS.map((sym) => {
                const selected = allowedSymbols.includes(sym);
                return (
                  <button
                    key={sym}
                    type="button"
                    onClick={() => toggleSymbol(sym)}
                    aria-pressed={selected}
                    data-testid={`turbo-symbol-toggle-${sym}`}
                    className={`min-h-[44px] rounded-[8px] border px-2.5 py-1.5 text-xs font-semibold ${
                      selected
                        ? 'border-accent bg-accent-strong text-accent-on-fill'
                        : 'border-border-subtle bg-bg-elevated text-text-secondary hover:text-text-primary'
                    }`}
                  >
                    {sym}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Allowed Timeframes */}
          <div>
            <span className="block text-[11px] font-medium text-text-secondary">
              Allowed Timeframes (min 1)
            </span>
            <div className="mt-1.5 grid grid-cols-4 gap-1.5">
              {ALLOWED_TIMEFRAMES.map((tf) => {
                const selected = allowedTimeframes.includes(tf);
                return (
                  <button
                    key={tf}
                    type="button"
                    onClick={() => toggleTimeframe(tf)}
                    aria-pressed={selected}
                    data-testid={`turbo-tf-toggle-${tf}`}
                    className={`min-h-[44px] rounded-[8px] border px-2 py-1.5 text-xs font-semibold ${
                      selected
                        ? 'border-accent bg-accent-strong text-accent-on-fill'
                        : 'border-border-subtle bg-bg-elevated text-text-secondary hover:text-text-primary'
                    }`}
                  >
                    {tf}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Min Grade & Execution Target */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="turbo-min-grade"
                className="block text-[11px] font-medium text-text-secondary"
              >
                Minimum Setup Grade
              </label>
              <select
                id="turbo-min-grade"
                value={minGrade}
                onChange={(e) => {
                  setPolicyDirty(true);
                  setMinGrade(e.target.value as TurboMinGrade);
                }}
                data-testid="turbo-min-grade-select"
                className="mt-1 min-h-[44px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 py-2 text-xs font-semibold text-text-primary"
              >
                {MIN_GRADES.map((g) => (
                  <option key={g} value={g}>
                    Grade {g}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <span className="block text-[11px] font-medium text-text-secondary">
                Execution Target
              </span>
              <div className="mt-1 grid grid-cols-2 gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setPolicyDirty(true);
                    setExecutionTarget('testnet');
                  }}
                  aria-pressed={executionTarget === 'testnet'}
                  data-testid="turbo-target-testnet-btn"
                  className={`min-h-[44px] rounded-[8px] border px-2 py-1 text-[11px] font-bold ${
                    executionTarget === 'testnet'
                      ? 'border-accent bg-accent-strong text-accent-on-fill'
                      : 'border-border-subtle bg-bg-elevated text-text-secondary'
                  }`}
                >
                  TESTNET
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!liveTradingEnabled) {
                      setActionError(
                        '403 LIVE_LOCKED: Production execution is hard-locked (LIVE_TRADING_ENABLED=false).',
                      );
                      return;
                    }
                    setPolicyDirty(true);
                    setExecutionTarget('live');
                  }}
                  aria-pressed={executionTarget === 'live'}
                  data-testid="turbo-target-live-locked-btn"
                  className="inline-flex min-h-[44px] items-center justify-center gap-1 rounded-[8px] border border-border-subtle bg-bg-base px-2 py-1 text-[11px] font-semibold text-text-muted hover:border-border-strong"
                >
                  <Lock className="h-3 w-3" aria-hidden="true" />
                  <span>PROD LOCKED</span>
                </button>
              </div>
            </div>
          </div>

          {/* Pinned Active Strategy Readout */}
          <div
            className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3 text-xs"
            data-testid="turbo-pinned-strategy-readout"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-text-primary">Pinned Active Strategy</span>
              {strategyDrifted ? (
                <span className="warn-striped-badge rounded px-2 py-0.5 text-[10px] font-bold">
                  DRIFT DETECTED
                </span>
              ) : (
                <span className="rounded border border-ok/40 bg-bg-surface px-2 py-0.5 text-[10px] font-bold text-ok-text">
                  HASH PINNED
                </span>
              )}
            </div>
            <div className="mt-1.5 space-y-1 text-[11px] text-text-secondary">
              <div>
                Strategy:{' '}
                <strong className="text-text-primary">
                  {persistedPolicy?.pinnedStrategyId ??
                    activeStrategy?.strategyId ??
                    'smc-ict-baseline'}
                </strong>{' '}
                v{persistedPolicy?.pinnedStrategyVersion ?? activeStrategy?.strategyVersion ?? 1}
              </div>
              <div
                className="tabular-nums truncate font-mono text-text-primary"
                title={persistedPolicy?.pinnedStrategyHash ?? activeStrategy?.strategyHash ?? ''}
                data-testid="turbo-pinned-strategy-hash"
              >
                pinnedStrategyHash:{' '}
                {truncateHash(
                  persistedPolicy?.pinnedStrategyHash ?? activeStrategy?.strategyHash ?? 'pending',
                )}
              </div>
            </div>
          </div>

          {/* Numeric Bounded Risk & Rate Inputs */}
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            <div>
              <label
                htmlFor="turbo-max-orders"
                className="block text-[11px] font-medium text-text-secondary"
              >
                Max Orders / Day (1–20)
              </label>
              <input
                id="turbo-max-orders"
                type="number"
                min={1}
                max={20}
                step={1}
                value={maxOrdersPerDay}
                onChange={(e) => {
                  setPolicyDirty(true);
                  setValidationError(null);
                  setMaxOrdersPerDay(e.target.value);
                }}
                data-testid="turbo-max-orders-input"
                className="tabular-nums mt-1 min-h-[44px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 py-2 text-xs text-text-primary"
              />
            </div>

            <div>
              <label
                htmlFor="turbo-max-losses"
                className="block text-[11px] font-medium text-text-secondary"
              >
                Consec. Losses (1–10)
              </label>
              <input
                id="turbo-max-losses"
                type="number"
                min={1}
                max={10}
                step={1}
                value={maxConsecutiveLosses}
                onChange={(e) => {
                  setPolicyDirty(true);
                  setValidationError(null);
                  setMaxConsecutiveLosses(e.target.value);
                }}
                data-testid="turbo-max-losses-input"
                className="tabular-nums mt-1 min-h-[44px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 py-2 text-xs text-text-primary"
              />
            </div>

            <div>
              <label
                htmlFor="turbo-cooldown-min"
                className="block text-[11px] font-medium text-text-secondary"
              >
                Cooldown (0–1440m)
              </label>
              <input
                id="turbo-cooldown-min"
                type="number"
                min={0}
                max={1440}
                step={1}
                value={cooldownMinutes}
                onChange={(e) => {
                  setPolicyDirty(true);
                  setValidationError(null);
                  setCooldownMinutes(e.target.value);
                }}
                data-testid="turbo-cooldown-input"
                className="tabular-nums mt-1 min-h-[44px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 py-2 text-xs text-text-primary"
              />
            </div>

            <div>
              <label
                htmlFor="turbo-max-risk-pct"
                className="block text-[11px] font-medium text-text-secondary"
              >
                Max Risk/Trade % (&lt;=5)
              </label>
              <input
                id="turbo-max-risk-pct"
                type="number"
                min={0.05}
                max={5}
                step={0.05}
                value={maxRiskPerTradePct}
                onChange={(e) => {
                  setPolicyDirty(true);
                  setValidationError(null);
                  setMaxRiskPerTradePct(e.target.value);
                }}
                data-testid="turbo-max-risk-input"
                className="tabular-nums mt-1 min-h-[44px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 py-2 text-xs text-text-primary"
              />
            </div>

            <div>
              <label
                htmlFor="turbo-max-daily-loss"
                className="block text-[11px] font-medium text-text-secondary"
              >
                Max Daily Loss % (&lt;=20)
              </label>
              <input
                id="turbo-max-daily-loss"
                type="number"
                min={0.1}
                max={20}
                step={0.1}
                value={maxDailyLossPct}
                onChange={(e) => {
                  setPolicyDirty(true);
                  setValidationError(null);
                  setMaxDailyLossPct(e.target.value);
                }}
                data-testid="turbo-max-daily-loss-input"
                className="tabular-nums mt-1 min-h-[44px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 py-2 text-xs text-text-primary"
              />
            </div>

            <div>
              <label
                htmlFor="turbo-arm-ttl"
                className="block text-[11px] font-medium text-text-secondary"
              >
                Arm Expiry TTL
              </label>
              <select
                id="turbo-arm-ttl"
                value={armTtlMs}
                onChange={(e) => {
                  setPolicyDirty(true);
                  setArmTtlMs(Number(e.target.value));
                }}
                data-testid="turbo-arm-ttl-select"
                className="mt-1 min-h-[44px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2 py-2 text-xs text-text-primary"
              >
                {TTL_OPTIONS.map((opt) => (
                  <option key={opt.ms} value={opt.ms}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {validationError && (
            <div
              role="alert"
              className="rounded-[8px] border border-danger bg-bg-elevated px-3 py-2 text-xs font-medium text-bear-text"
              data-testid="turbo-policy-validation-error"
            >
              {validationError}
            </div>
          )}

          <div className="grid grid-cols-2 gap-2 pt-1">
            <button
              type="submit"
              disabled={turboMutating || isOffline}
              data-testid="turbo-save-policy-btn"
              className="min-h-[44px] rounded-[8px] border border-border-strong bg-bg-elevated px-3 py-2 text-xs font-semibold text-text-primary hover:bg-bg-overlay disabled:opacity-50"
            >
              {turboMutating ? 'Saving…' : 'Save Policy'}
            </button>

            <button
              type="button"
              onClick={handleOpenArmModal}
              disabled={
                turboMutating ||
                !turboStatus ||
                armingState?.status === 'ARMED' ||
                unknownOrderLockActive ||
                isOffline
              }
              data-testid="turbo-arm-open-btn"
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-[8px] bg-accent-strong px-3 py-2 text-xs font-semibold text-accent-on-fill hover:opacity-90 disabled:opacity-50"
            >
              <Zap className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{armingState?.status === 'ARMED' ? 'Turbo Armed' : 'Arm Turbo…'}</span>
            </button>
          </div>
        </form>

        {/* 4. Autonomous Evaluation & Dispatch Audit Log */}
        <div
          className="rounded-[14px] border border-border-subtle bg-bg-surface p-4 lg:col-span-7"
          data-testid="turbo-evaluations-log"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-text-primary">
                Autonomous Evaluation &amp; Dispatch Audit Log ({filteredEvaluations.length})
              </h3>
              <p className="text-xs text-text-secondary">
                Closed-candle deterministic Turbo verdicts, structured block/disarm codes, and{' '}
                <code>lq-&lt;ULID&gt;</code> dispatch keys.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="turbo-eval-outcome-filter" className="sr-only">
                Filter evaluations by outcome
              </label>
              <select
                id="turbo-eval-outcome-filter"
                value={outcomeFilter}
                onChange={(e) => setOutcomeFilter(e.target.value as '' | TurboEvaluationOutcome)}
                data-testid="turbo-eval-outcome-filter"
                className="min-h-[44px] rounded-[8px] border border-border-strong bg-bg-base px-2.5 py-1.5 text-xs text-text-primary"
              >
                {OUTCOME_FILTERS.map((opt) => (
                  <option key={opt.value || 'ALL'} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>

              <label htmlFor="turbo-eval-symbol-filter" className="sr-only">
                Filter evaluations by symbol
              </label>
              <select
                id="turbo-eval-symbol-filter"
                value={symbolFilter}
                onChange={(e) => setSymbolFilter(e.target.value)}
                data-testid="turbo-eval-symbol-filter"
                className="min-h-[44px] rounded-[8px] border border-border-strong bg-bg-base px-2.5 py-1.5 text-xs text-text-primary"
              >
                <option value="">All Symbols</option>
                {STARTER_SYMBOLS.map((sym) => (
                  <option key={sym} value={sym}>
                    {sym}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {filteredEvaluations.length === 0 ? (
            <div
              className="mt-3 rounded-[10px] border border-border-subtle bg-bg-elevated p-4 text-xs text-text-secondary"
              data-testid="turbo-evaluations-empty"
            >
              No closed-candle Turbo evaluations recorded yet.
            </div>
          ) : (
            <div className="mt-3 space-y-2.5">
              {filteredEvaluations.map((ev) => (
                <article
                  key={ev.id}
                  className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3 text-xs"
                  data-testid={`turbo-evaluation-row-${ev.id}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-text-primary">
                        {ev.symbol} · {ev.timeframe}
                      </span>
                      <span
                        className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                          ev.verdict === 'ALLOW_AUTO_DISPATCH'
                            ? 'border border-ok/40 bg-bg-surface text-ok-text'
                            : 'border border-border-strong bg-bg-surface text-text-secondary'
                        }`}
                      >
                        {ev.verdict}
                      </span>
                      <span
                        className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                          ev.outcome === 'DISPATCHED'
                            ? 'border border-ok/40 bg-bg-surface text-ok-text'
                            : ev.outcome === 'AUTO_DISARMED' ||
                                ev.outcome === 'BROKER_UNKNOWN' ||
                                ev.outcome === 'BROKER_REJECTED'
                              ? 'bg-danger text-danger-on-fill'
                              : 'border border-border-strong bg-bg-surface text-text-primary'
                        }`}
                      >
                        {ev.outcome}
                      </span>
                    </div>
                    <span className="tabular-nums inline-flex items-center gap-1 text-[11px] text-text-secondary">
                      <Clock className="h-3 w-3" aria-hidden="true" />
                      {formatTimestampInTimezone(ev.evaluatedAtUtc, uiSettings.timezone)}
                    </span>
                  </div>

                  <div className="tabular-nums mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-text-secondary">
                    <span>Ref: {ev.idempotencyKey}</span>
                    {ev.brokerOrderId && <span>BrokerOrder: {ev.brokerOrderId}</span>}
                    {ev.liveOrderId && <span>Order: {ev.liveOrderId}</span>}
                    <span>
                      {ev.strategyId} v{ev.strategyVersion}
                    </span>
                  </div>

                  {(ev.disarmReason !== null ||
                    ev.blockReasons.length > 0 ||
                    ev.riskVetoes.length > 0) && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {ev.disarmReason && (
                        <span className="rounded bg-danger px-1.5 py-0.5 font-mono text-[10px] font-bold text-danger-on-fill">
                          DISARM: {ev.disarmReason}
                        </span>
                      )}
                      {ev.blockReasons.map((code) => (
                        <span
                          key={code}
                          className="rounded border border-warn bg-bg-surface px-1.5 py-0.5 font-mono text-[10px] font-semibold text-warn-text"
                        >
                          {code}
                        </span>
                      ))}
                      {ev.riskVetoes.map((code) => (
                        <span
                          key={code}
                          className="rounded border border-danger bg-bg-surface px-1.5 py-0.5 font-mono text-[10px] font-semibold text-bear-text"
                        >
                          RISK:{code}
                        </span>
                      ))}
                    </div>
                  )}

                  {ev.detail && (
                    <p className="mt-1.5 text-[11px] text-text-secondary">{ev.detail}</p>
                  )}
                </article>
              ))}

              {turboEvaluationsNextCursor && (
                <div className="pt-1 text-center">
                  <button
                    type="button"
                    onClick={() => {
                      void loadMoreTurboEvaluations();
                    }}
                    disabled={turboLoading}
                    data-testid="turbo-evaluations-load-more"
                    className="min-h-[44px] rounded-[8px] border border-border-strong bg-bg-elevated px-4 py-2 text-xs font-semibold text-text-primary hover:bg-bg-overlay disabled:opacity-50"
                  >
                    {turboLoading ? 'Loading…' : 'Load More Evaluations'}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Mandatory Two-Step Arm Turbo Confirmation Modal */}
      <ArmTurboConfirmModal
        open={armModalOpen}
        summary={
          turboStatus
            ? {
                allowedSymbols,
                allowedTimeframes,
                minGrade,
                maxOrdersPerDay: Number(maxOrdersPerDay) || turboStatus.policy.maxOrdersPerDay,
                maxConsecutiveLosses:
                  Number(maxConsecutiveLosses) || turboStatus.policy.maxConsecutiveLosses,
                cooldownMinutes: Number(cooldownMinutes) || turboStatus.policy.cooldownMinutes,
                maxRiskPerTradePct:
                  Number(maxRiskPerTradePct) || turboStatus.policy.maxRiskPerTradePct,
                maxDailyLossPct: Number(maxDailyLossPct) || turboStatus.policy.maxDailyLossPct,
                executionTarget,
                armTtlMs,
                pinnedStrategyId: turboStatus.policy.pinnedStrategyId,
                pinnedStrategyVersion: turboStatus.policy.pinnedStrategyVersion,
                pinnedStrategyHash: turboStatus.policy.pinnedStrategyHash,
                policyHash: turboStatus.policyHash,
              }
            : null
        }
        soakGate={soakGate}
        liveTradingEnabled={liveTradingEnabled}
        submitting={turboMutating}
        errorMessage={armModalError}
        onCancel={() => {
          setArmModalOpen(false);
          setArmModalError(null);
          pushToast('info', 'Arm Turbo cancelled.');
        }}
        onConfirm={(phrase) => {
          void handleConfirmArm(phrase);
        }}
      />
    </div>
  );
}
