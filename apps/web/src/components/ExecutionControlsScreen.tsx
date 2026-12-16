import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Layers,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  XCircle,
  Zap,
} from 'lucide-react';
import {
  DEFAULT_SETTINGS,
  FEATURE_FLAGS,
  type ApprovalTicket,
  type DataProvenance,
  type ExecutionOrderSide,
  type ExecutionOrderType,
  type ExecutionTarget,
  type RiskEvaluationVerdict,
} from '@liqora/contracts';
import { ApiClientError } from '../lib/api.js';
import { useTurboExecutionEnabled } from '../lib/feature-flags.js';
import { formatProvenanceLabel } from '../lib/provenance.js';
import { formatTimestampInTimezone } from '../lib/timezone.js';
import { createClientOrderId } from '../lib/ulid.js';
import { useAppState } from '../state/AppStateContext.js';
import { formatExecutionApiError } from '../state/useExecutionState.js';
import { ApprovalConfirmModal } from './ApprovalConfirmModal.js';
import { TurboControlsPanel } from './TurboControlsPanel.js';

const SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XAUUSD', 'EURUSD', 'NAS100'] as const;
const ORDER_TYPES: readonly ExecutionOrderType[] = ['LIMIT', 'MARKET', 'STOP'];

const FALLBACK_REF_PRICES: Record<string, number> = {
  BTCUSDT: 94000,
  ETHUSDT: 3200,
  SOLUSDT: 185,
  XAUUSD: 2650,
  EURUSD: 1.085,
  NAS100: 21200,
};

function formatPriceBySymbol(symbol: string, value: number): string {
  const decimals = symbol === 'EURUSD' ? 4 : 2;
  return value.toFixed(decimals);
}

function buildSuggestedPrices(
  symbol: string,
  side: ExecutionOrderSide,
  basePrice: number,
): { entry: string; sl: string; tp: string } {
  const safeBase = basePrice > 0 ? basePrice : (FALLBACK_REF_PRICES[symbol] ?? 100);
  const slDist = safeBase * 0.02;
  const tpDist = safeBase * 0.05;
  const sl = side === 'BUY' ? safeBase - slDist : safeBase + slDist;
  const tp = side === 'BUY' ? safeBase + tpDist : safeBase - tpDist;
  return {
    entry: formatPriceBySymbol(symbol, safeBase),
    sl: formatPriceBySymbol(symbol, sl),
    tp: formatPriceBySymbol(symbol, tp),
  };
}

function truncateHash(hash: string): string {
  if (hash.length <= 20) {
    return hash;
  }
  return `${hash.slice(0, 10)}…${hash.slice(-8)}`;
}

function formatSignedCurrency(raw: string): string {
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    return raw;
  }
  const sign = num > 0 ? '+' : num < 0 ? '-' : '';
  return `${sign}$${Math.abs(num).toFixed(2)}`;
}

export function ExecutionControlsScreen() {
  const {
    watchlist,
    signals,
    analysisSnapshot,
    activeSymbol,
    activeStrategy,
    systemStatus,
    settingsBundle,
    uiSettings,
    nowUtcMs,
    emergencyStopEngaged,
    executionStatus,
    executionAccount,
    executionRiskState,
    approvalTickets,
    executionOrders,
    executionFills,
    executionPositions,
    executionLoading,
    executionError,
    executionLockedReason,
    executionMutatingIds,
    refreshExecutionState,
    syncExecutionAccountAction,
    previewExecutionRiskAction,
    createApprovalTicketAction,
    approveTicketAction,
    rejectTicketAction,
    cancelExecutionOrderAction,
    reconcileExecutionOrderAction,
    emergencyCloseExecutionAction,
    triggerEmergencyStop,
    setDisarmDialogOpen,
    pushToast,
    executionSubTab,
    setExecutionSubTab,
    turboStatus,
    isOffline,
  } = useAppState();
  const turboExecutionEnabled = useTurboExecutionEnabled();

  const [symbol, setSymbol] = useState<string>(activeSymbol || 'BTCUSDT');
  const [side, setSide] = useState<ExecutionOrderSide>('BUY');
  const [orderType, setOrderType] = useState<ExecutionOrderType>('LIMIT');
  const [executionTarget, setExecutionTarget] = useState<ExecutionTarget>('testnet');
  const [sizingMode, setSizingMode] = useState<'riskPct' | 'qty'>('riskPct');
  const [riskPct, setRiskPct] = useState<string>('1.0');
  const [qty, setQty] = useState<string>('0.0400');

  const resolveReferencePrice = (sym: string): number => {
    const wlItem = watchlist.find((w) => w.symbol === sym);
    const parsed = wlItem ? Number(wlItem.lastPrice) : NaN;
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
    return FALLBACK_REF_PRICES[sym] ?? 100;
  };

  const initialPrices = buildSuggestedPrices(symbol, side, resolveReferencePrice(symbol));
  const [entryPrice, setEntryPrice] = useState<string>(initialPrices.entry);
  const [slPrice, setSlPrice] = useState<string>(initialPrices.sl);
  const [tpPrice, setTpPrice] = useState<string>(initialPrices.tp);
  const [selectedSignalId, setSelectedSignalId] = useState<string>('');

  const [riskVerdict, setRiskVerdict] = useState<RiskEvaluationVerdict | null>(null);
  const [previewBusy, setPreviewBusy] = useState<boolean>(false);
  const [createBusy, setCreateBusy] = useState<boolean>(false);
  const [syncBusy, setSyncBusy] = useState<boolean>(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [rejectReasons, setRejectReasons] = useState<Record<string, string>>({});
  const [ticketTab, setTicketTab] = useState<'pending' | 'history'>('pending');

  // Mandatory Two-Step Confirmation Modal state
  const [confirmTicket, setConfirmTicket] = useState<ApprovalTicket | null>(null);
  const [confirmBusy, setConfirmBusy] = useState<boolean>(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  // Emergency Close (CLOSE_ALL) panel state when E-Stop engaged
  const [closeAllOpen, setCloseAllOpen] = useState<boolean>(false);
  const [closeAllPhrase, setCloseAllPhrase] = useState<string>('');
  const [closeAllReason, setCloseAllReason] = useState<string>('');
  const [closeAllBusy, setCloseAllBusy] = useState<boolean>(false);

  const liveTradingEnabled =
    executionStatus?.liveTradingEnabled ?? systemStatus?.liveTradingEnabled ?? false;
  const binanceTestnetEnabled = executionStatus?.binanceTestnetEnabled ?? false;
  const unknownOrderLockActive =
    executionStatus?.unknownOrderLockActive ?? executionOrders.some((o) => o.status === 'UNKNOWN');

  const symbolProvenance: DataProvenance = useMemo(() => {
    const fromFeeds = systemStatus?.feeds[symbol];
    if (fromFeeds) {
      return fromFeeds;
    }
    const wl = watchlist.find((w) => w.symbol === symbol);
    if (wl) {
      return wl.provenance;
    }
    return {
      source: 'mock-seeded',
      isMock: true,
      feedState: 'HEALTHY',
      asOfUtcMs: 0,
    };
  }, [symbol, systemStatus?.feeds, watchlist]);

  const activeSignal = analysisSnapshot?.activeSignal;
  const signalCandidates = useMemo(() => {
    const list = [...signals];
    if (activeSignal && !list.some((s) => s.id === activeSignal.id)) {
      list.unshift(activeSignal);
    }
    return list.filter((s) => s.direction === 'LONG' || s.direction === 'SHORT');
  }, [activeSignal, signals]);

  useEffect(() => {
    if (confirmTicket) {
      const updated = approvalTickets.find((t) => t.id === confirmTicket.id);
      if (updated && updated.status !== 'PENDING') {
        setConfirmTicket(null);
      }
    }
  }, [approvalTickets, confirmTicket]);

  const pendingTickets = useMemo(
    () => approvalTickets.filter((t) => t.status === 'PENDING'),
    [approvalTickets],
  );
  const historicalTickets = useMemo(
    () => approvalTickets.filter((t) => t.status !== 'PENDING'),
    [approvalTickets],
  );

  const riskLimits = settingsBundle?.settings.risk_limits ?? DEFAULT_SETTINGS.risk_limits;
  const openPositions = useMemo(
    () => executionPositions.filter((p) => p.status === 'OPEN'),
    [executionPositions],
  );

  const drawdownPct = useMemo(() => {
    if (!executionAccount) {
      return 0;
    }
    const eq = Number(executionAccount.lastSyncedEquity);
    const peak = Number(executionAccount.peakEquity);
    if (!Number.isFinite(eq) || !Number.isFinite(peak) || peak <= 0 || eq >= peak) {
      return 0;
    }
    return ((peak - eq) / peak) * 100;
  }, [executionAccount]);

  const openRiskPct = useMemo(() => {
    return openPositions.reduce((sum, pos) => sum + pos.riskPct, 0);
  }, [openPositions]);

  const handleSymbolOrSideChange = (nextSym: string, nextSide: ExecutionOrderSide) => {
    setSymbol(nextSym);
    setSide(nextSide);
    setRiskVerdict(null);
    setActionError(null);
    const suggested = buildSuggestedPrices(nextSym, nextSide, resolveReferencePrice(nextSym));
    setEntryPrice(suggested.entry);
    setSlPrice(suggested.sl);
    setTpPrice(suggested.tp);
  };

  const handlePrefillFromSignal = (sigId: string) => {
    setSelectedSignalId(sigId);
    const sig = signalCandidates.find((s) => s.id === sigId);
    if (!sig) {
      return;
    }
    setSymbol(sig.symbol);
    setSide(sig.direction === 'SHORT' ? 'SELL' : 'BUY');
    setEntryPrice(sig.entryPrice);
    setSlPrice(sig.slPrice);
    setTpPrice(sig.tp1Price);
    setRiskVerdict(null);
    setActionError(null);
  };

  const buildDraftPayload = () => ({
    ...(selectedSignalId ? { signalId: selectedSignalId } : {}),
    strategyId: activeStrategy?.slug ?? 'smc-ict-baseline',
    symbol,
    side,
    orderType,
    entryPrice: entryPrice.trim(),
    stopLoss: slPrice.trim(),
    takeProfit: tpPrice.trim(),
    ...(sizingMode === 'riskPct'
      ? { requestedRiskPct: Math.min(5, Math.max(0.1, Number(riskPct) || 1.0)) }
      : { requestedQty: qty.trim() || '0.0100' }),
    executionTarget,
    ttlMs: 30_000,
  });

  const handlePreviewRisk = async () => {
    setActionError(null);
    setPreviewBusy(true);
    try {
      const verdict = await previewExecutionRiskAction(buildDraftPayload());
      setRiskVerdict(verdict);
    } catch (err) {
      setActionError(formatExecutionApiError(err, 'Risk preview failed.'));
    } finally {
      setPreviewBusy(false);
    }
  };

  const handleCreateApproval = async (event: FormEvent) => {
    event.preventDefault();
    setActionError(null);
    setCreateBusy(true);
    try {
      const key = createClientOrderId(nowUtcMs);
      const res = await createApprovalTicketAction(buildDraftPayload(), key);
      setRiskVerdict(res.verdict);
      setTicketTab('pending');
      pushToast(
        'info',
        `Created ${res.ticket.executionTarget.toUpperCase()} approval ticket (${res.ticket.symbol} ${res.ticket.side})`,
      );
    } catch (err) {
      if (err instanceof ApiClientError && err.details?.['verdict']) {
        setRiskVerdict(err.details['verdict'] as RiskEvaluationVerdict);
      }
      setActionError(formatExecutionApiError(err, 'Failed to create approval ticket.'));
    } finally {
      setCreateBusy(false);
    }
  };

  const handleConfirmApprove = async (ticket: ApprovalTicket) => {
    setConfirmError(null);
    setConfirmBusy(true);
    try {
      const res = await approveTicketAction(ticket.id, ticket.approvalHash, ticket.idempotencyKey);
      setConfirmTicket(null);
      pushToast(
        'info',
        `Order ${res.order.status}: ${res.order.symbol} ${res.order.side} (${res.order.clientOrderId})`,
      );
    } catch (err) {
      const formatted = formatExecutionApiError(err, 'Order dispatch failed.');
      setConfirmError(formatted);
      setActionError(formatted);
    } finally {
      setConfirmBusy(false);
    }
  };

  const handleRejectTicket = async (ticketId: string) => {
    setActionError(null);
    const reason = rejectReasons[ticketId]?.trim() || 'Rejected by owner';
    try {
      await rejectTicketAction(ticketId, reason);
      pushToast('info', 'Approval ticket rejected.');
    } catch (err) {
      setActionError(formatExecutionApiError(err, 'Failed to reject approval ticket.'));
    }
  };

  const handleCancelOrder = async (orderId: string) => {
    setActionError(null);
    try {
      await cancelExecutionOrderAction(orderId, 'Cancelled by owner');
      pushToast('info', 'Execution order cancelled.');
    } catch (err) {
      setActionError(formatExecutionApiError(err, 'Failed to cancel execution order.'));
    }
  };

  const handleReconcileOrder = async (orderId: string) => {
    setActionError(null);
    try {
      const res = await reconcileExecutionOrderAction(orderId);
      pushToast('info', `Order reconciled as ${res.order.status}.`);
    } catch (err) {
      setActionError(formatExecutionApiError(err, 'Failed to reconcile UNKNOWN order.'));
    }
  };

  const handleSyncAccount = async () => {
    setSyncBusy(true);
    setActionError(null);
    try {
      await syncExecutionAccountAction('testnet');
    } catch (err) {
      setActionError(formatExecutionApiError(err, 'Failed to sync Testnet account balances.'));
    } finally {
      setSyncBusy(false);
    }
  };

  const handleEmergencyClose = async (event: FormEvent) => {
    event.preventDefault();
    setActionError(null);
    setCloseAllBusy(true);
    try {
      const res = await emergencyCloseExecutionAction(
        closeAllPhrase.trim(),
        closeAllReason.trim() || 'Emergency close all testnet open orders',
        'testnet',
      );
      setCloseAllOpen(false);
      setCloseAllPhrase('');
      setCloseAllReason('');
      pushToast(
        'warn',
        `Emergency Close complete: ${res.cancelledApprovalsCount} pending approvals & ${res.cancelledOrdersCount} orders cancelled.`,
      );
    } catch (err) {
      setActionError(formatExecutionApiError(err, 'Emergency close failed.'));
    } finally {
      setCloseAllBusy(false);
    }
  };

  return (
    <section
      className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-bg-base p-4 md:p-6"
      aria-labelledby="execution-heading"
      data-testid="execution-controls-screen"
    >
      <div className="mx-auto w-full max-w-7xl space-y-5">
        {/* Phase 8 Approval Queue vs Phase 9 Turbo Execution Workspace Switcher */}
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-border-subtle bg-bg-surface px-3 py-2"
          data-testid="execution-workspace-switcher"
        >
          <div
            className="flex flex-wrap items-center gap-2"
            role="tablist"
            aria-label="Execution modes"
          >
            <button
              type="button"
              role="tab"
              aria-selected={executionSubTab === 'approval'}
              onClick={() => setExecutionSubTab('approval')}
              data-testid="execution-workspace-tab-approval"
              className={`inline-flex min-h-[44px] items-center gap-2 rounded-[8px] border px-3.5 py-2 text-xs font-semibold ${
                executionSubTab === 'approval'
                  ? 'border-accent bg-accent-strong text-accent-on-fill'
                  : 'border-border-subtle bg-bg-elevated text-text-secondary hover:text-text-primary'
              }`}
            >
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              <span>Approval Queue</span>
              <span className="rounded px-1.5 py-0.5 text-[10px] font-bold opacity-90">
                Phase 8
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={executionSubTab === 'turbo'}
              onClick={() => setExecutionSubTab('turbo')}
              data-testid="execution-workspace-tab-turbo"
              className={`inline-flex min-h-[44px] items-center gap-2 rounded-[8px] border px-3.5 py-2 text-xs font-semibold ${
                executionSubTab === 'turbo'
                  ? 'border-accent bg-accent-strong text-accent-on-fill'
                  : 'border-border-subtle bg-bg-elevated text-text-secondary hover:text-text-primary'
              }`}
            >
              <Zap className="h-4 w-4" aria-hidden="true" />
              <span>Turbo Execution</span>
              <span className="rounded px-1.5 py-0.5 text-[10px] font-bold opacity-90">
                {turboExecutionEnabled
                  ? (turboStatus?.state.status ?? 'DISARMED')
                  : 'Planned — Phase 9'}
              </span>
            </button>
          </div>
          <span className="text-[11px] text-text-secondary">
            {turboExecutionEnabled
              ? 'Phase 8 Human Approval & Phase 9 Bounded Turbo'
              : 'Phase 8 Active · Turbo Planned — Phase 9'}
          </span>
        </div>

        {executionSubTab === 'turbo' ? (
          turboExecutionEnabled ? (
            <TurboControlsPanel />
          ) : (
            <div
              className="mx-auto max-w-xl rounded-[14px] border border-border-subtle bg-bg-surface p-6 md:p-8"
              data-testid="turbo-planned-placeholder"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="flex h-11 w-11 items-center justify-center rounded-[10px] border border-border-strong bg-bg-elevated text-accent">
                    <Zap className="h-5 w-5" aria-hidden="true" />
                  </div>
                  <h1 id="execution-heading" className="text-xl font-semibold text-text-primary">
                    Turbo Execution Controls
                  </h1>
                </div>
                <span
                  className="inline-flex items-center gap-1.5 rounded-full border border-border-strong bg-bg-elevated px-3 py-1 text-xs font-semibold text-neutral-text"
                  data-testid="planned-badge-turbo"
                >
                  <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Planned — Phase 9</span>
                </span>
              </div>
              <p className="mt-4 text-sm leading-relaxed text-text-secondary">
                Bounded autonomous closed-candle execution gated behind the Phase 8 → Phase 9
                Testnet soak gate, strategy hash pinning, Risk Engine vetoes, and 1-tap Disarm /
                Emergency Stop controls.
              </p>
              <div className="mt-6 flex items-center justify-end">
                <button
                  type="button"
                  onClick={() => setExecutionSubTab('approval')}
                  data-testid="turbo-placeholder-back-btn"
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-[8px] bg-accent-strong px-4 py-2 text-sm font-semibold text-accent-on-fill hover:opacity-90"
                >
                  <span>Back to Approval Queue</span>
                </button>
              </div>
            </div>
          )
        ) : (
          <>
            {/* Persistent Environment, Hard-Lock & Emergency Stop Header */}
            <div
              className="rounded-[14px] border border-border-strong bg-bg-surface p-4"
              data-testid="execution-environment-header"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <ShieldCheck className="h-5 w-5 text-accent-strong" aria-hidden="true" />
                  <h1 id="execution-heading" className="text-xl font-semibold text-text-primary">
                    Execution &amp; Approvals
                  </h1>
                  <span
                    className="rounded-full border border-border-strong bg-bg-elevated px-2.5 py-0.5 text-xs font-semibold text-accent-strong"
                    data-testid="execution-phase-badge"
                  >
                    {FEATURE_FLAGS.APPROVAL_EXECUTION.plannedLabel}
                  </span>

                  {/* Hard Lock on Production Execution */}
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-bold ${
                      liveTradingEnabled
                        ? 'border-danger bg-danger text-danger-on-fill'
                        : 'border-border-strong bg-bg-elevated text-text-primary'
                    }`}
                    data-testid="execution-live-lock-badge"
                  >
                    <Lock className="h-3 w-3" aria-hidden="true" />
                    <span>
                      {liveTradingEnabled
                        ? 'EXEC ARMED · PRODUCTION ENABLED'
                        : 'EXEC LOCKED · LIVE_TRADING_ENABLED=false'}
                    </span>
                  </span>

                  {/* Testnet / Sandbox Mode Separation Badge */}
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-bold ${
                      binanceTestnetEnabled
                        ? 'border-ok/40 bg-bg-elevated text-ok-text'
                        : 'border-border-subtle bg-bg-elevated text-text-secondary'
                    }`}
                    data-testid="execution-testnet-badge"
                  >
                    <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                    <span>
                      {binanceTestnetEnabled
                        ? 'TESTNET / SANDBOX · ACTIVE'
                        : 'TESTNET / SANDBOX · DISABLED'}
                    </span>
                  </span>

                  {/* Data Provenance Badge */}
                  <span
                    className={
                      symbolProvenance.isMock
                        ? 'warn-striped-badge inline-flex items-center gap-1 rounded px-2.5 py-0.5 text-xs font-bold'
                        : 'inline-flex items-center gap-1 rounded border border-ok/40 bg-bg-elevated px-2.5 py-0.5 text-xs font-semibold text-ok-text'
                    }
                    data-testid="execution-provenance-badge"
                  >
                    {symbolProvenance.isMock ? (
                      <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                    ) : (
                      <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                    )}
                    <span>
                      {symbol}: {formatProvenanceLabel(symbolProvenance)}
                    </span>
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      void handleSyncAccount();
                    }}
                    disabled={syncBusy || !binanceTestnetEnabled}
                    data-testid="execution-sync-account-btn"
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] border border-border-subtle bg-bg-elevated px-3 py-2 text-xs font-medium text-text-primary hover:bg-bg-overlay disabled:opacity-50"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{syncBusy ? 'Syncing…' : 'Sync Testnet'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      void refreshExecutionState('testnet');
                    }}
                    disabled={executionLoading}
                    data-testid="execution-refresh-btn"
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] border border-border-subtle bg-bg-elevated px-3 py-2 text-xs font-medium text-text-primary hover:bg-bg-overlay disabled:opacity-50"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Refresh</span>
                  </button>

                  {emergencyStopEngaged ? (
                    <button
                      type="button"
                      onClick={() => setDisarmDialogOpen(true)}
                      data-testid="execution-disarm-btn"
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
                      data-testid="execution-estop-btn"
                      className="estop-instant inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] border border-danger bg-bg-elevated px-3.5 py-2 text-xs font-bold text-text-primary hover:bg-danger hover:text-danger-on-fill"
                    >
                      <ShieldAlert className="h-4 w-4 text-bear-text" aria-hidden="true" />
                      <span>Emergency Stop</span>
                    </button>
                  )}
                </div>
              </div>

              <p className="mt-2 text-xs text-text-secondary">
                Human-in-the-loop Risk-Gated Approval Queue. Every ticket binds a deterministic{' '}
                <code>approvalHash</code> and single-use 30-second HMAC token to an idempotent{' '}
                <code>lq-&lt;ULID&gt;</code> key. Real-capital routes remain hard-locked while{' '}
                <code>LIVE_TRADING_ENABLED=false</code>.
              </p>
            </div>

            {/* Engaged Emergency Stop Banner + Controlled Close-All Option */}
            {emergencyStopEngaged && (
              <div
                role="alert"
                className="estop-instant space-y-3 rounded-[12px] border border-danger bg-danger p-4 text-xs text-danger-on-fill"
                data-testid="execution-estop-alert"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2 font-bold">
                    <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>
                      EMERGENCY STOP ACTIVE — Pending approvals cancelled and new dispatches blocked
                      until explicitly disarmed.
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setCloseAllOpen((prev) => !prev)}
                      data-testid="execution-emergency-close-toggle"
                      className="min-h-[40px] rounded-[8px] border border-danger-on-fill/60 bg-danger px-3 py-1.5 font-semibold text-danger-on-fill hover:opacity-90"
                    >
                      {closeAllOpen ? 'Hide Emergency Close' : 'Emergency Close All…'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setDisarmDialogOpen(true)}
                      data-testid="execution-banner-disarm-btn"
                      className="min-h-[40px] rounded-[8px] bg-bg-surface px-3 py-1.5 font-semibold text-text-primary hover:bg-bg-overlay"
                    >
                      Disarm E-Stop…
                    </button>
                  </div>
                </div>

                {closeAllOpen && (
                  <form
                    onSubmit={(e) => {
                      void handleEmergencyClose(e);
                    }}
                    className="grid gap-2.5 rounded-[10px] border border-border-strong bg-bg-surface p-3 text-text-primary sm:grid-cols-3"
                    data-testid="execution-emergency-close-form"
                  >
                    <div>
                      <label
                        htmlFor="close-all-phrase"
                        className="block text-[11px] font-medium text-text-secondary"
                      >
                        Type CLOSE_ALL
                      </label>
                      <input
                        id="close-all-phrase"
                        type="text"
                        value={closeAllPhrase}
                        onChange={(e) => setCloseAllPhrase(e.target.value)}
                        placeholder="CLOSE_ALL"
                        className="tabular-nums mt-1 min-h-[40px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2.5 py-1.5 text-xs text-text-primary"
                        data-testid="execution-close-all-phrase"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="close-all-reason"
                        className="block text-[11px] font-medium text-text-secondary"
                      >
                        Audit Reason (min 3 chars)
                      </label>
                      <input
                        id="close-all-reason"
                        type="text"
                        value={closeAllReason}
                        onChange={(e) => setCloseAllReason(e.target.value)}
                        placeholder="Cancel all working testnet orders"
                        className="mt-1 min-h-[40px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2.5 py-1.5 text-xs text-text-primary"
                        data-testid="execution-close-all-reason"
                      />
                    </div>
                    <div className="flex items-end">
                      <button
                        type="submit"
                        disabled={closeAllBusy || isOffline}
                        data-testid="execution-close-all-submit"
                        className="min-h-[44px] w-full rounded-[8px] bg-danger px-3 py-2 text-xs font-bold text-danger-on-fill hover:opacity-90 disabled:opacity-50"
                      >
                        {closeAllBusy ? 'Closing…' : 'Execute CLOSE_ALL'}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}

            {/* UNKNOWN Order Lock Alert */}
            {unknownOrderLockActive && (
              <div
                role="alert"
                className="warn-striped-subtle flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-warn p-3.5 text-xs"
                data-testid="execution-unknown-lock-banner"
              >
                <div className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    <strong>UNKNOWN ORDER LOCK ACTIVE:</strong> Reconcile unresolved broker order(s)
                    via <code>clientOrderId</code> before creating or approving new tickets.
                  </span>
                </div>
              </div>
            )}

            {/* Route-level 403 LIVE_LOCKED Notice when both live & testnet are disabled */}
            {executionLockedReason && (
              <div
                role="status"
                className="rounded-[12px] border border-border-strong bg-bg-surface p-4 text-xs text-text-secondary"
                data-testid="execution-live-locked-banner"
              >
                <div className="flex items-center gap-2 font-semibold text-text-primary">
                  <Lock className="h-4 w-4 text-accent-strong" aria-hidden="true" />
                  <span>Execution Gate Locked</span>
                </div>
                <p className="mt-1">{executionLockedReason}</p>
              </div>
            )}

            {(executionError || actionError) && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-[12px] border border-danger bg-bg-surface px-4 py-3 text-xs font-medium text-bear-text"
                data-testid="execution-action-error"
              >
                <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{actionError ?? executionError}</span>
              </div>
            )}

            {/* Risk Engine Guardrail Meters & Account Summary */}
            <div
              className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6"
              data-testid="execution-risk-meters"
            >
              <div className="rounded-[12px] border border-border-subtle bg-bg-surface p-3.5">
                <div className="text-xs text-text-secondary">Testnet Equity</div>
                <div
                  className="tabular-nums mt-1 text-base font-bold text-text-primary"
                  data-testid="execution-kpi-equity"
                >
                  ${executionAccount?.lastSyncedEquity ?? '10000.00'}
                </div>
                <div className="tabular-nums text-[11px] text-text-secondary">
                  Bal: ${executionAccount?.lastSyncedBalance ?? '10000.00'}
                </div>
              </div>

              <div className="rounded-[12px] border border-border-subtle bg-bg-surface p-3.5">
                <div className="text-xs text-text-secondary">Daily PnL / Cap</div>
                <div
                  className={`tabular-nums mt-1 text-base font-bold ${
                    Number(executionRiskState?.dailyRealizedPnl ?? '0') >= 0
                      ? 'text-ok-text'
                      : 'text-bear-text'
                  }`}
                  data-testid="execution-kpi-daily-pnl"
                >
                  {formatSignedCurrency(executionRiskState?.dailyRealizedPnl ?? '0.00')}
                </div>
                <div className="tabular-nums text-[11px] text-text-secondary">
                  Loss: {(executionRiskState?.dailyLossPct ?? 0).toFixed(2)}% /{' '}
                  {riskLimits.maxDailyLossPct.toFixed(1)}%
                </div>
              </div>

              <div className="rounded-[12px] border border-border-subtle bg-bg-surface p-3.5">
                <div className="text-xs text-text-secondary">Drawdown</div>
                <div
                  className="tabular-nums mt-1 text-base font-bold text-text-primary"
                  data-testid="execution-kpi-drawdown"
                >
                  {drawdownPct.toFixed(2)}%
                </div>
                <div className="tabular-nums text-[11px] text-text-secondary">
                  Peak: ${executionAccount?.peakEquity ?? '10000.00'}
                </div>
              </div>

              <div className="rounded-[12px] border border-border-subtle bg-bg-surface p-3.5">
                <div className="text-xs text-text-secondary">Open Risk / Pos</div>
                <div
                  className="tabular-nums mt-1 text-base font-bold text-text-primary"
                  data-testid="execution-kpi-open-risk"
                >
                  {openRiskPct.toFixed(2)}% / {riskLimits.maxConcurrentOpenRiskPct.toFixed(1)}%
                </div>
                <div className="tabular-nums text-[11px] text-text-secondary">
                  Positions: {openPositions.length} / {riskLimits.maxConcurrentOpenPositions}
                </div>
              </div>

              <div className="rounded-[12px] border border-border-subtle bg-bg-surface p-3.5">
                <div className="text-xs text-text-secondary">Daily Trades</div>
                <div
                  className="tabular-nums mt-1 text-base font-bold text-text-primary"
                  data-testid="execution-kpi-daily-trades"
                >
                  {executionRiskState?.dailyTradeCount ?? 0} / {riskLimits.maxDailyTrades}
                </div>
                <div className="tabular-nums text-[11px] text-text-secondary">
                  Weekly Loss: {(executionRiskState?.weeklyLossPct ?? 0).toFixed(2)}%
                </div>
              </div>

              <div className="rounded-[12px] border border-border-subtle bg-bg-surface p-3.5">
                <div className="text-xs text-text-secondary">Tilt &amp; Clock</div>
                <div
                  className={`tabular-nums mt-1 text-base font-bold ${
                    executionRiskState?.tiltLocked ? 'text-bear-text' : 'text-ok-text'
                  }`}
                  data-testid="execution-kpi-tilt"
                >
                  {executionRiskState?.tiltLocked ? 'TILT LOCKED' : 'CLEAR'}
                </div>
                <div className="tabular-nums text-[11px] text-text-secondary">
                  Losses: {executionRiskState?.consecutiveLosses ?? 0} · Drift:{' '}
                  {executionStatus?.testnet.clockDriftMs !== null &&
                  executionStatus?.testnet.clockDriftMs !== undefined
                    ? `${executionStatus.testnet.clockDriftMs}ms`
                    : 'n/a'}
                </div>
              </div>
            </div>

            {/* Main Workspace: Left Draft Panel + Right Approval Queue & Blotter */}
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
              {/* Create Approval Ticket Panel (Risk-Gated) */}
              <form
                onSubmit={(e) => {
                  void handleCreateApproval(e);
                }}
                className="space-y-3.5 rounded-[14px] border border-border-subtle bg-bg-surface p-4 lg:col-span-4"
                data-testid="execution-create-panel"
              >
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-text-primary">Draft Approval Ticket</h2>
                  <span className="rounded border border-border-strong bg-bg-elevated px-2 py-0.5 text-[10px] font-bold text-text-primary">
                    TESTNET / SANDBOX
                  </span>
                </div>

                {/* Target Selector: Testnet Active vs Production Hard-Locked */}
                <div>
                  <span className="block text-[11px] font-medium text-text-secondary">
                    Execution Target
                  </span>
                  <div className="mt-1 grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => setExecutionTarget('testnet')}
                      aria-pressed={executionTarget === 'testnet'}
                      data-testid="execution-target-testnet"
                      className={`min-h-[44px] rounded-[8px] border px-2.5 py-1.5 text-xs font-semibold ${
                        executionTarget === 'testnet'
                          ? 'border-accent bg-accent-strong text-accent-on-fill'
                          : 'border-border-subtle bg-bg-elevated text-text-secondary'
                      }`}
                    >
                      TESTNET / SANDBOX
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (!liveTradingEnabled) {
                          setActionError(
                            'Production execution is hard-locked (403 LIVE_LOCKED · LIVE_TRADING_ENABLED=false).',
                          );
                          return;
                        }
                        setExecutionTarget('live');
                      }}
                      aria-pressed={executionTarget === 'live'}
                      data-testid="execution-target-locked-prod"
                      className="inline-flex min-h-[44px] items-center justify-center gap-1 rounded-[8px] border border-border-subtle bg-bg-base px-2.5 py-1.5 text-xs font-semibold text-text-muted hover:border-border-strong"
                    >
                      <Lock className="h-3 w-3" aria-hidden="true" />
                      <span>PROD LOCKED</span>
                    </button>
                  </div>
                </div>

                {/* Optional Prefill from Active Signal */}
                {signalCandidates.length > 0 && (
                  <div>
                    <label
                      htmlFor="exec-signal-prefill"
                      className="flex items-center gap-1 text-[11px] font-medium text-text-secondary"
                    >
                      <Sparkles className="h-3 w-3 text-accent-strong" aria-hidden="true" />
                      <span>Prefill from Active Signal (Optional)</span>
                    </label>
                    <select
                      id="exec-signal-prefill"
                      value={selectedSignalId}
                      onChange={(e) => handlePrefillFromSignal(e.target.value)}
                      data-testid="execution-signal-select"
                      className="mt-1 min-h-[44px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 py-2 text-xs text-text-primary"
                    >
                      <option value="">Standalone draft…</option>
                      {signalCandidates.map((sig) => (
                        <option key={sig.id} value={sig.id}>
                          {sig.symbol} {sig.tf} · {sig.direction} ({sig.grade})
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {/* Symbol & Side */}
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label
                      htmlFor="exec-symbol"
                      className="block text-[11px] font-medium text-text-secondary"
                    >
                      Symbol
                    </label>
                    <select
                      id="exec-symbol"
                      value={symbol}
                      onChange={(e) => handleSymbolOrSideChange(e.target.value, side)}
                      data-testid="execution-symbol-select"
                      className="mt-1 min-h-[44px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 py-2 text-xs font-semibold text-text-primary"
                    >
                      {SYMBOLS.map((sym) => (
                        <option key={sym} value={sym}>
                          {sym}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <span className="block text-[11px] font-medium text-text-secondary">Side</span>
                    <div className="mt-1 grid grid-cols-2 gap-1">
                      {(['BUY', 'SELL'] as const).map((s) => (
                        <button
                          key={s}
                          type="button"
                          onClick={() => handleSymbolOrSideChange(symbol, s)}
                          aria-pressed={side === s}
                          data-testid={`execution-side-${s}`}
                          className={`min-h-[44px] rounded-[8px] border text-xs font-bold ${
                            side === s
                              ? s === 'BUY'
                                ? 'border-accent bg-accent-strong text-accent-on-fill'
                                : 'border-danger bg-danger text-danger-on-fill'
                              : 'border-border-subtle bg-bg-elevated text-text-secondary'
                          }`}
                        >
                          {s}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Order Type */}
                <div>
                  <span className="block text-[11px] font-medium text-text-secondary">
                    Order Type
                  </span>
                  <div
                    className="mt-1 grid grid-cols-3 gap-1 rounded-[8px] border border-border-strong bg-bg-base p-1"
                    role="group"
                    aria-label="Execution order type"
                  >
                    {ORDER_TYPES.map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => {
                          setOrderType(t);
                          setRiskVerdict(null);
                        }}
                        aria-pressed={orderType === t}
                        data-testid={`execution-type-${t}`}
                        className={`min-h-[38px] rounded-[6px] text-xs font-semibold ${
                          orderType === t
                            ? 'bg-accent-strong text-accent-on-fill'
                            : 'text-text-secondary hover:text-text-primary'
                        }`}
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Entry, SL, TP */}
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label
                      htmlFor="exec-entry"
                      className="block text-[11px] font-medium text-text-secondary"
                    >
                      Entry
                    </label>
                    <input
                      id="exec-entry"
                      type="text"
                      value={entryPrice}
                      onChange={(e) => {
                        setEntryPrice(e.target.value);
                        setRiskVerdict(null);
                      }}
                      data-testid="execution-entry-input"
                      className="tabular-nums mt-1 min-h-[44px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 py-2 text-xs text-text-primary"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="exec-sl"
                      className="block text-[11px] font-medium text-text-secondary"
                    >
                      Stop Loss
                    </label>
                    <input
                      id="exec-sl"
                      type="text"
                      value={slPrice}
                      onChange={(e) => {
                        setSlPrice(e.target.value);
                        setRiskVerdict(null);
                      }}
                      data-testid="execution-sl-input"
                      className="tabular-nums mt-1 min-h-[44px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 py-2 text-xs text-text-primary"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="exec-tp"
                      className="block text-[11px] font-medium text-text-secondary"
                    >
                      Take Profit
                    </label>
                    <input
                      id="exec-tp"
                      type="text"
                      value={tpPrice}
                      onChange={(e) => {
                        setTpPrice(e.target.value);
                        setRiskVerdict(null);
                      }}
                      data-testid="execution-tp-input"
                      className="tabular-nums mt-1 min-h-[44px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 py-2 text-xs text-text-primary"
                    />
                  </div>
                </div>

                {/* Sizing */}
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <span className="block text-[11px] font-medium text-text-secondary">
                      Sizing Mode
                    </span>
                    <div className="mt-1 grid grid-cols-2 gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          setSizingMode('riskPct');
                          setRiskVerdict(null);
                        }}
                        aria-pressed={sizingMode === 'riskPct'}
                        className={`min-h-[44px] rounded-[8px] border text-xs font-semibold ${
                          sizingMode === 'riskPct'
                            ? 'border-accent bg-bg-overlay text-text-primary'
                            : 'border-border-subtle bg-bg-elevated text-text-secondary'
                        }`}
                      >
                        Risk %
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSizingMode('qty');
                          setRiskVerdict(null);
                        }}
                        aria-pressed={sizingMode === 'qty'}
                        className={`min-h-[44px] rounded-[8px] border text-xs font-semibold ${
                          sizingMode === 'qty'
                            ? 'border-accent bg-bg-overlay text-text-primary'
                            : 'border-border-subtle bg-bg-elevated text-text-secondary'
                        }`}
                      >
                        Fixed Qty
                      </button>
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="exec-sizing-val"
                      className="block text-[11px] font-medium text-text-secondary"
                    >
                      {sizingMode === 'riskPct' ? 'Risk % of Equity' : 'Order Quantity'}
                    </label>
                    <input
                      id="exec-sizing-val"
                      type="text"
                      value={sizingMode === 'riskPct' ? riskPct : qty}
                      onChange={(e) => {
                        if (sizingMode === 'riskPct') {
                          setRiskPct(e.target.value);
                        } else {
                          setQty(e.target.value);
                        }
                        setRiskVerdict(null);
                      }}
                      data-testid="execution-sizing-input"
                      className="tabular-nums mt-1 min-h-[44px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 py-2 text-xs text-text-primary"
                    />
                  </div>
                </div>

                {/* Preview & Submit Buttons */}
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      void handlePreviewRisk();
                    }}
                    disabled={previewBusy || Boolean(executionLockedReason)}
                    data-testid="execution-preview-risk-btn"
                    className="min-h-[44px] rounded-[8px] border border-border-strong bg-bg-elevated px-3 py-2 text-xs font-semibold text-text-primary hover:bg-bg-overlay disabled:opacity-50"
                  >
                    {previewBusy ? 'Checking…' : 'Preview Risk'}
                  </button>
                  <button
                    type="submit"
                    disabled={
                      createBusy ||
                      Boolean(executionLockedReason) ||
                      emergencyStopEngaged ||
                      unknownOrderLockActive ||
                      isOffline
                    }
                    data-testid="execution-create-ticket-btn"
                    className="min-h-[44px] rounded-[8px] bg-accent-strong px-3 py-2 text-xs font-semibold text-accent-on-fill hover:opacity-90 disabled:opacity-50"
                  >
                    {createBusy ? 'Drafting…' : 'Create Pending Ticket'}
                  </button>
                </div>

                {/* Deterministic Risk Engine Preview Breakdown */}
                {riskVerdict && (
                  <div
                    className="space-y-2 rounded-[10px] border border-border-strong bg-bg-elevated p-3 text-xs"
                    data-testid="execution-risk-preview-card"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-text-primary">Risk Engine Verdict</span>
                      <span
                        className={`rounded px-2 py-0.5 text-[11px] font-bold ${
                          riskVerdict.verdict === 'ALLOWED'
                            ? 'border border-ok/40 bg-bg-surface text-ok-text'
                            : 'bg-danger text-danger-on-fill'
                        }`}
                        data-testid="execution-risk-verdict-badge"
                      >
                        {riskVerdict.verdict}
                      </span>
                    </div>

                    <div className="tabular-nums grid grid-cols-2 gap-1.5 text-[11px] text-text-secondary">
                      <span>Qty: {riskVerdict.recommendedQty}</span>
                      <span>R:R: {riskVerdict.rrRatio.toFixed(2)} : 1</span>
                      <span>Risk $: ${riskVerdict.riskAmount}</span>
                      <span>Risk %: {riskVerdict.riskPercent.toFixed(2)}%</span>
                    </div>

                    {riskVerdict.vetoReasons.length > 0 && (
                      <div
                        className="flex flex-wrap gap-1 pt-1"
                        data-testid="execution-risk-veto-codes"
                      >
                        {riskVerdict.vetoReasons.map((code) => (
                          <span
                            key={code}
                            className="rounded bg-danger px-1.5 py-0.5 font-mono text-[10px] font-bold text-danger-on-fill"
                          >
                            {code}
                          </span>
                        ))}
                      </div>
                    )}

                    <ul className="space-y-1 border-t border-border-subtle pt-2 text-[11px]">
                      {riskVerdict.checks.map((chk) => (
                        <li
                          key={chk.rule}
                          className="flex items-center justify-between gap-2 text-text-secondary"
                        >
                          <span
                            className={chk.passed ? 'text-ok-text' : 'font-semibold text-bear-text'}
                          >
                            {chk.passed ? '✓' : '✗'} {chk.rule}
                          </span>
                          <span className="tabular-nums">
                            {chk.actual} / {chk.limit}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </form>

              {/* Right Column: Approval Queue + Orders / Positions / Fills */}
              <div className="space-y-5 lg:col-span-8">
                {/* Human-in-the-Loop Approval Queue */}
                <div
                  className="rounded-[14px] border border-border-subtle bg-bg-surface p-4"
                  data-testid="execution-approval-queue-card"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-sm font-semibold text-text-primary">
                        Human-in-the-Loop Approval Queue
                      </h2>
                      <p className="text-xs text-text-secondary">
                        Requires explicit two-step review &amp; canonical <code>approvalHash</code>{' '}
                        confirmation before dispatch.
                      </p>
                    </div>

                    <div className="inline-flex rounded-[8px] border border-border-strong bg-bg-base p-1">
                      <button
                        type="button"
                        onClick={() => setTicketTab('pending')}
                        data-testid="execution-tab-pending"
                        className={`min-h-[36px] rounded-[6px] px-3 py-1 text-xs font-semibold ${
                          ticketTab === 'pending'
                            ? 'bg-accent-strong text-accent-on-fill'
                            : 'text-text-secondary hover:text-text-primary'
                        }`}
                      >
                        Pending ({pendingTickets.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setTicketTab('history')}
                        data-testid="execution-tab-history"
                        className={`min-h-[36px] rounded-[6px] px-3 py-1 text-xs font-semibold ${
                          ticketTab === 'history'
                            ? 'bg-accent-strong text-accent-on-fill'
                            : 'text-text-secondary hover:text-text-primary'
                        }`}
                      >
                        History ({historicalTickets.length})
                      </button>
                    </div>
                  </div>

                  {ticketTab === 'pending' ? (
                    <div className="mt-3 space-y-3" data-testid="execution-pending-queue">
                      {pendingTickets.length === 0 ? (
                        <div
                          className="rounded-[10px] border border-border-subtle bg-bg-elevated p-4 text-xs text-text-secondary"
                          data-testid="execution-pending-empty"
                        >
                          No pending approval tickets. Draft a risk-checked ticket on the left to
                          queue one for review.
                        </div>
                      ) : (
                        pendingTickets.map((ticket) => {
                          const remainingSec = Math.max(
                            0,
                            Math.ceil((ticket.expiresAtUtc - nowUtcMs) / 1_000),
                          );
                          const isExpiredLocally = remainingSec === 0;
                          const isBusy = Boolean(executionMutatingIds[ticket.id]);

                          return (
                            <article
                              key={ticket.id}
                              className="rounded-[12px] border border-border-strong bg-bg-elevated p-3.5"
                              data-testid={`approval-ticket-card-${ticket.id}`}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-sm font-bold text-text-primary">
                                    {ticket.symbol}
                                  </span>
                                  <span
                                    className={`rounded px-2 py-0.5 text-[11px] font-bold ${
                                      ticket.side === 'BUY'
                                        ? 'border border-ok/40 bg-bg-surface text-ok-text'
                                        : 'bg-danger text-danger-on-fill'
                                    }`}
                                  >
                                    {ticket.side} · {ticket.orderType}
                                  </span>
                                  <span className="rounded border border-border-subtle bg-bg-surface px-2 py-0.5 text-[11px] font-semibold text-text-secondary">
                                    {ticket.executionTarget === 'testnet'
                                      ? 'TESTNET / SANDBOX'
                                      : 'PRODUCTION'}
                                  </span>
                                </div>

                                <span
                                  className={`tabular-nums inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-bold ${
                                    isExpiredLocally
                                      ? 'bg-danger text-danger-on-fill'
                                      : 'border border-border-strong bg-bg-surface text-text-primary'
                                  }`}
                                  data-testid={`approval-ttl-${ticket.id}`}
                                >
                                  <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>
                                    {isExpiredLocally ? 'TTL EXPIRED' : `${remainingSec}s TTL`}
                                  </span>
                                </span>
                              </div>

                              <dl className="tabular-nums mt-2.5 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                                <div>
                                  <dt className="text-text-secondary">Entry / SL / TP</dt>
                                  <dd className="font-semibold text-text-primary">
                                    {ticket.entryPrice} / {ticket.stopLoss} / {ticket.takeProfit}
                                  </dd>
                                </div>
                                <div>
                                  <dt className="text-text-secondary">Qty &amp; Risk</dt>
                                  <dd className="font-semibold text-text-primary">
                                    {ticket.quantity} (${ticket.riskAmount} ·{' '}
                                    {ticket.riskPercent.toFixed(2)}%)
                                  </dd>
                                </div>
                                <div>
                                  <dt className="text-text-secondary">R:R &amp; Feed</dt>
                                  <dd className="font-semibold text-ok-text">
                                    {ticket.riskSnapshot.rrRatio.toFixed(2)} : 1 ·{' '}
                                    {ticket.riskSnapshot.feedState}
                                  </dd>
                                </div>
                                <div>
                                  <dt className="text-text-secondary">Hash &amp; Key</dt>
                                  <dd
                                    className="truncate font-mono text-[11px] text-text-primary"
                                    title={`approvalHash=${ticket.approvalHash} | idempotencyKey=${ticket.idempotencyKey}`}
                                  >
                                    {truncateHash(ticket.approvalHash)} · {ticket.idempotencyKey}
                                  </dd>
                                </div>
                              </dl>

                              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle pt-3">
                                <div className="flex min-w-[200px] flex-1 items-center gap-2">
                                  <label htmlFor={`reject-reason-${ticket.id}`} className="sr-only">
                                    Rejection reason
                                  </label>
                                  <input
                                    id={`reject-reason-${ticket.id}`}
                                    type="text"
                                    value={rejectReasons[ticket.id] ?? ''}
                                    onChange={(e) =>
                                      setRejectReasons((prev) => ({
                                        ...prev,
                                        [ticket.id]: e.target.value,
                                      }))
                                    }
                                    placeholder="Optional reject reason…"
                                    data-testid={`approval-reject-reason-${ticket.id}`}
                                    className="min-h-[44px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 py-1.5 text-xs text-text-primary placeholder:text-text-muted"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => {
                                      void handleRejectTicket(ticket.id);
                                    }}
                                    disabled={isBusy || isOffline}
                                    data-testid={`approval-reject-btn-${ticket.id}`}
                                    className="min-h-[44px] shrink-0 rounded-[8px] border border-border-strong bg-bg-surface px-3 py-2 text-xs font-semibold text-bear-text hover:bg-bg-overlay disabled:opacity-50"
                                  >
                                    Reject
                                  </button>
                                </div>

                                <button
                                  type="button"
                                  onClick={() => {
                                    setConfirmError(null);
                                    setConfirmTicket(ticket);
                                  }}
                                  disabled={
                                    isBusy ||
                                    emergencyStopEngaged ||
                                    unknownOrderLockActive ||
                                    isOffline
                                  }
                                  data-testid={`approval-review-btn-${ticket.id}`}
                                  className="min-h-[44px] shrink-0 rounded-[8px] bg-accent-strong px-4 py-2 text-xs font-semibold text-accent-on-fill hover:opacity-90 disabled:opacity-50"
                                >
                                  Review &amp; Approve…
                                </button>
                              </div>
                            </article>
                          );
                        })
                      )}
                    </div>
                  ) : (
                    <div className="mt-3 space-y-2" data-testid="execution-ticket-history">
                      {historicalTickets.length === 0 ? (
                        <div className="rounded-[10px] border border-border-subtle bg-bg-elevated p-4 text-xs text-text-secondary">
                          No resolved approval tickets yet.
                        </div>
                      ) : (
                        historicalTickets.map((ticket) => (
                          <div
                            key={ticket.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-border-subtle bg-bg-elevated px-3 py-2.5 text-xs"
                            data-testid={`approval-history-item-${ticket.id}`}
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-bold text-text-primary">
                                {ticket.symbol} {ticket.side}
                              </span>
                              <span className="rounded border border-border-subtle bg-bg-surface px-2 py-0.5 text-[11px] font-semibold text-text-primary">
                                {ticket.status}
                              </span>
                              <span className="tabular-nums text-text-secondary">
                                Qty {ticket.quantity} @ {ticket.entryPrice}
                              </span>
                            </div>
                            <div className="tabular-nums text-[11px] text-text-secondary">
                              {ticket.decisionReason ? `${ticket.decisionReason} · ` : ''}
                              {formatTimestampInTimezone(ticket.createdAtUtc, uiSettings.timezone)}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>

                {/* Orders, Open Positions & Fill Audit Blotter */}
                <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                  {/* Execution Orders */}
                  <div
                    className="rounded-[14px] border border-border-subtle bg-bg-surface p-4"
                    data-testid="execution-orders-table"
                  >
                    <div className="flex items-center justify-between">
                      <h2 className="text-sm font-semibold text-text-primary">
                        Execution Orders ({executionOrders.length})
                      </h2>
                      <span className="text-[11px] text-text-secondary">TESTNET / SANDBOX</span>
                    </div>

                    {executionOrders.length === 0 ? (
                      <p className="mt-3 text-xs text-text-secondary">
                        No execution orders recorded.
                      </p>
                    ) : (
                      <div className="mt-3 space-y-2">
                        {executionOrders.map((order) => {
                          const canCancel =
                            order.status === 'SUBMITTING' ||
                            order.status === 'ACKNOWLEDGED' ||
                            order.status === 'PARTIALLY_FILLED';
                          const canReconcile = order.status === 'UNKNOWN';
                          const isBusy = Boolean(executionMutatingIds[order.id]);
                          return (
                            <div
                              key={order.id}
                              className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3 text-xs"
                              data-testid={`execution-order-row-${order.id}`}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-bold text-text-primary">
                                  {order.symbol} {order.side} · {order.orderType}
                                </span>
                                <span
                                  className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                                    order.status === 'FILLED'
                                      ? 'border border-ok/40 bg-bg-surface text-ok-text'
                                      : order.status === 'UNKNOWN'
                                        ? 'warn-striped-badge'
                                        : order.status === 'BROKER_REJECTED'
                                          ? 'bg-danger text-danger-on-fill'
                                          : 'border border-border-strong bg-bg-surface text-text-primary'
                                  }`}
                                >
                                  {order.status}
                                </span>
                              </div>
                              <div className="tabular-nums mt-1 text-[11px] text-text-secondary">
                                Qty: {order.filledQty}/{order.qty} @{' '}
                                {order.avgFillPrice ?? order.entryPrice} · Broker:{' '}
                                {order.brokerOrderId ?? 'pending'}
                              </div>
                              <div className="tabular-nums mt-0.5 truncate font-mono text-[10px] text-text-muted">
                                {order.clientOrderId} · {truncateHash(order.payloadHash)}
                              </div>
                              {(canCancel || canReconcile) && (
                                <div className="mt-2 flex flex-wrap gap-2">
                                  {canCancel && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        void handleCancelOrder(order.id);
                                      }}
                                      disabled={isBusy || isOffline}
                                      data-testid={`cancel-execution-order-${order.id}`}
                                      className="min-h-[44px] rounded-[6px] border border-border-strong bg-bg-surface px-2.5 py-1 text-[11px] font-semibold text-bear-text hover:bg-bg-overlay disabled:opacity-50 md:min-h-[38px]"
                                    >
                                      Cancel Order
                                    </button>
                                  )}
                                  {canReconcile && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        void handleReconcileOrder(order.id);
                                      }}
                                      disabled={isBusy || isOffline}
                                      data-testid={`reconcile-execution-order-${order.id}`}
                                      className="min-h-[44px] rounded-[6px] bg-accent-strong px-2.5 py-1 text-[11px] font-semibold text-accent-on-fill hover:opacity-90 disabled:opacity-50 md:min-h-[38px]"
                                    >
                                      Reconcile Order
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Execution Fills & Positions */}
                  <div className="space-y-4">
                    <div
                      className="rounded-[14px] border border-border-subtle bg-bg-surface p-4"
                      data-testid="execution-positions-table"
                    >
                      <h2 className="text-sm font-semibold text-text-primary">
                        Tracked Positions ({executionPositions.length})
                      </h2>
                      {executionPositions.length === 0 ? (
                        <p className="mt-2 text-xs text-text-secondary">
                          No tracked positions yet.
                        </p>
                      ) : (
                        <div className="mt-2 space-y-2">
                          {executionPositions.map((pos) => (
                            <div
                              key={pos.id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-border-subtle bg-bg-elevated px-3 py-2 text-xs"
                              data-testid={`execution-position-row-${pos.id}`}
                            >
                              <div>
                                <span className="font-bold text-text-primary">
                                  {pos.symbol} {pos.side}
                                </span>{' '}
                                <span className="text-text-secondary">({pos.status})</span>
                                <div className="tabular-nums text-[11px] text-text-secondary">
                                  Qty {pos.qty} @ {pos.avgEntryPrice} · SL {pos.slPrice} · TP{' '}
                                  {pos.tpPrice}
                                </div>
                              </div>
                              <span
                                className={`tabular-nums font-bold ${
                                  Number(pos.realizedPnl) >= 0 ? 'text-ok-text' : 'text-bear-text'
                                }`}
                              >
                                {formatSignedCurrency(pos.realizedPnl)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div
                      className="rounded-[14px] border border-border-subtle bg-bg-surface p-4"
                      data-testid="execution-fills-table"
                    >
                      <h2 className="text-sm font-semibold text-text-primary">
                        Broker Fills &amp; Audit Refs ({executionFills.length})
                      </h2>
                      {executionFills.length === 0 ? (
                        <p className="mt-2 text-xs text-text-secondary">
                          No broker fills recorded.
                        </p>
                      ) : (
                        <div className="mt-2 space-y-2">
                          {executionFills.map((fill) => (
                            <div
                              key={fill.id}
                              className="rounded-[10px] border border-border-subtle bg-bg-elevated px-3 py-2 text-xs"
                              data-testid={`execution-fill-row-${fill.id}`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-bold text-text-primary">
                                  {fill.symbol} {fill.side} · {fill.qty} @ {fill.price}
                                </span>
                                <span className="tabular-nums text-[11px] text-text-secondary">
                                  Fee {fill.fee} {fill.feeAsset}
                                </span>
                              </div>
                              <div className="tabular-nums mt-0.5 text-[10px] text-text-muted">
                                brokerFillId: {fill.brokerFillId} ·{' '}
                                {formatTimestampInTimezone(fill.filledUtcMs, uiSettings.timezone)}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Mandatory Two-Step Human Confirmation Modal */}
      <ApprovalConfirmModal
        ticket={confirmTicket}
        liveTradingEnabled={liveTradingEnabled}
        nowUtcMs={nowUtcMs}
        submitting={confirmBusy}
        errorMessage={confirmError}
        onCancel={() => {
          setConfirmTicket(null);
          setConfirmError(null);
        }}
        onConfirm={(ticket) => {
          void handleConfirmApprove(ticket);
        }}
      />
    </section>
  );
}
