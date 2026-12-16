import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  FlaskConical,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Wallet,
  X,
  XCircle,
} from 'lucide-react';
import {
  FEATURE_FLAGS,
  type DataProvenance,
  type PaperOrderSide,
  type PaperOrderType,
  type RiskPreviewResponse,
} from '@liqora/contracts';
import { ApiClientError, previewRisk } from '../lib/api.js';
import { formatProvenanceLabel } from '../lib/provenance.js';
import { formatStrategyLabel } from '../lib/strategy-ast.js';
import { formatTimestampInTimezone } from '../lib/timezone.js';
import { useAppState } from '../state/AppStateContext.js';

const SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XAUUSD', 'EURUSD', 'NAS100'] as const;
const ORDER_TYPES: readonly PaperOrderType[] = ['MARKET', 'LIMIT', 'STOP'];
const BASELINE_VERSION_ID = '01J00000000000000000000001';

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
  side: PaperOrderSide,
  basePrice: number,
): { entry: string; sl: string; tp: string } {
  const safeBase = basePrice > 0 ? basePrice : (FALLBACK_REF_PRICES[symbol] ?? 100);
  // 2.5% stop & 6.0% target (2.40 R:R) keeps 1x-leverage margin well within 100% free margin at 1% risk
  const slDist = safeBase * 0.025;
  const tpDist = safeBase * 0.06;
  const sl = side === 'BUY' ? safeBase - slDist : safeBase + slDist;
  const tp = side === 'BUY' ? safeBase + tpDist : safeBase - tpDist;
  return {
    entry: formatPriceBySymbol(symbol, safeBase),
    sl: formatPriceBySymbol(symbol, sl),
    tp: formatPriceBySymbol(symbol, tp),
  };
}

function formatSignedCurrency(raw: string): string {
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    return raw;
  }
  const sign = num > 0 ? '+' : num < 0 ? '-' : '';
  return `${sign}$${Math.abs(num).toFixed(2)}`;
}

export function PaperTradingScreen() {
  const {
    watchlist,
    strategies,
    activeStrategy,
    systemStatus,
    emergencyStopEngaged,
    activeSymbol,
    uiSettings,
    paperAccount,
    paperOrders,
    paperPositions,
    paperFills,
    paperLoading,
    paperError,
    refreshPaperState,
    submitPaperOrder,
    cancelPaperOrderById,
    closePaperPositionById,
    resetPaperAccountByRequest,
    overridePaperTiltByReason,
    setScreen,
    pushToast,
    isOffline,
  } = useAppState();

  const [symbol, setSymbol] = useState<string>(activeSymbol || 'BTCUSDT');
  const [side, setSide] = useState<PaperOrderSide>('BUY');
  const [orderType, setOrderType] = useState<PaperOrderType>('MARKET');
  const [selectedStrategyId, setSelectedStrategyId] = useState<string>('');
  const [sizingMode, setSizingMode] = useState<'riskPct' | 'qty'>('riskPct');
  const [riskPct, setRiskPct] = useState<string>('1.0');
  const [qty, setQty] = useState<string>('0.0500');

  const resolveReferencePrice = (sym: string): number => {
    const wlItem = watchlist.find((w) => w.symbol === sym);
    const parsed = wlItem ? Number(wlItem.lastPrice) : NaN;
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
    return FALLBACK_REF_PRICES[sym] ?? 100;
  };

  const initialSuggested = buildSuggestedPrices(symbol, side, resolveReferencePrice(symbol));
  const [entryPrice, setEntryPrice] = useState<string>(initialSuggested.entry);
  const [slPrice, setSlPrice] = useState<string>(initialSuggested.sl);
  const [tpPrice, setTpPrice] = useState<string>(initialSuggested.tp);

  const [riskPreview, setRiskPreview] = useState<RiskPreviewResponse | null>(null);
  const [previewBusy, setPreviewBusy] = useState<boolean>(false);
  const [submitBusy, setSubmitBusy] = useState<boolean>(false);
  const [orderFeedbackError, setOrderFeedbackError] = useState<string | null>(null);
  const [mutatingId, setMutatingId] = useState<string | null>(null);

  // Reset confirmation dialog
  const [resetDialogOpen, setResetDialogOpen] = useState<boolean>(false);
  const [resetBalanceInput, setResetBalanceInput] = useState<string>('10000.00');
  const [resetReasonInput, setResetReasonInput] = useState<string>('Owner reset paper account');
  const [resetBusy, setResetBusy] = useState<boolean>(false);
  const resetCancelRef = useRef<HTMLButtonElement | null>(null);

  // Paper Tilt override dialog
  const [tiltOverrideOpen, setTiltOverrideOpen] = useState<boolean>(false);
  const [tiltReason, setTiltReason] = useState<string>('');
  const [tiltOverrideError, setTiltOverrideError] = useState<string | null>(null);
  const [tiltOverrideBusy, setTiltOverrideBusy] = useState<boolean>(false);

  const nonArchivedStrategies = useMemo(
    () => strategies.filter((s) => !s.isArchived),
    [strategies],
  );

  useEffect(() => {
    if (!selectedStrategyId && nonArchivedStrategies.length > 0) {
      const preferred =
        activeStrategy ??
        nonArchivedStrategies.find((s) => s.isEnabled) ??
        nonArchivedStrategies[0];
      if (preferred) {
        setSelectedStrategyId(preferred.id);
      }
    }
  }, [activeStrategy, nonArchivedStrategies, selectedStrategyId]);

  useEffect(() => {
    if (resetDialogOpen) {
      resetCancelRef.current?.focus();
    }
  }, [resetDialogOpen]);

  const effectiveStrategy =
    nonArchivedStrategies.find((s) => s.id === selectedStrategyId) ?? activeStrategy ?? undefined;
  const effectiveStrategyVersionId =
    effectiveStrategy?.activeVersionId ??
    effectiveStrategy?.activeVersion?.id ??
    BASELINE_VERSION_ID;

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

  const handleSymbolOrSideChange = (nextSymbol: string, nextSide: PaperOrderSide) => {
    setSymbol(nextSymbol);
    setSide(nextSide);
    setRiskPreview(null);
    setOrderFeedbackError(null);
    const suggested = buildSuggestedPrices(nextSymbol, nextSide, resolveReferencePrice(nextSymbol));
    setEntryPrice(suggested.entry);
    setSlPrice(suggested.sl);
    setTpPrice(suggested.tp);
  };

  const handleAutofillFromQuote = () => {
    const suggested = buildSuggestedPrices(symbol, side, resolveReferencePrice(symbol));
    setEntryPrice(suggested.entry);
    setSlPrice(suggested.sl);
    setTpPrice(suggested.tp);
    setRiskPreview(null);
    setOrderFeedbackError(null);
  };

  const buildOrderPayload = () => ({
    symbol,
    side,
    orderType,
    ...(sizingMode === 'riskPct'
      ? { riskPct: Math.min(5, Math.max(0.1, Number(riskPct) || 1.0)) }
      : { qty: qty.trim() || '0.0100' }),
    entryPrice: entryPrice.trim(),
    slPrice: slPrice.trim(),
    tpPrice: tpPrice.trim(),
    strategyVersionId: effectiveStrategyVersionId,
    sourceContext: 'PAPER' as const,
  });

  const handlePreviewRisk = async () => {
    setOrderFeedbackError(null);
    setPreviewBusy(true);
    try {
      const res = await previewRisk({
        scope: 'PAPER',
        symbol,
        side,
        orderType,
        ...(sizingMode === 'riskPct'
          ? { riskPct: Math.min(5, Math.max(0.1, Number(riskPct) || 1.0)) }
          : { qty: qty.trim() || '0.0100' }),
        entryPrice: entryPrice.trim(),
        slPrice: slPrice.trim(),
        tpPrice: tpPrice.trim(),
      });
      setRiskPreview(res);
    } catch (err) {
      setOrderFeedbackError(
        err instanceof ApiClientError || err instanceof Error
          ? err.message
          : 'Risk preview failed.',
      );
    } finally {
      setPreviewBusy(false);
    }
  };

  const handleSubmitOrder = async (event: FormEvent) => {
    event.preventDefault();
    setOrderFeedbackError(null);
    setSubmitBusy(true);
    try {
      const res = await submitPaperOrder(buildOrderPayload());
      setRiskPreview(null);
      pushToast(
        'info',
        `Paper ${res.order.orderType} ${res.order.side} ${res.order.symbol} (${res.order.status})`,
      );
    } catch (err) {
      setOrderFeedbackError(
        err instanceof ApiClientError || err instanceof Error
          ? err.message
          : 'Paper order submission failed.',
      );
    } finally {
      setSubmitBusy(false);
    }
  };

  const handleCancelOrder = async (orderId: string) => {
    setMutatingId(orderId);
    setOrderFeedbackError(null);
    try {
      await cancelPaperOrderById(orderId);
      pushToast('info', 'Working paper order cancelled.');
    } catch (err) {
      setOrderFeedbackError(err instanceof Error ? err.message : 'Failed to cancel paper order.');
    } finally {
      setMutatingId(null);
    }
  };

  const handleClosePosition = async (positionId: string) => {
    setMutatingId(positionId);
    setOrderFeedbackError(null);
    try {
      await closePaperPositionById(positionId);
      pushToast('info', 'Simulated paper position closed.');
    } catch (err) {
      setOrderFeedbackError(err instanceof Error ? err.message : 'Failed to close paper position.');
    } finally {
      setMutatingId(null);
    }
  };

  const handleConfirmReset = async (event: FormEvent) => {
    event.preventDefault();
    setResetBusy(true);
    setOrderFeedbackError(null);
    try {
      await resetPaperAccountByRequest({
        initialBalance: resetBalanceInput.trim() || '10000.00',
        reason: resetReasonInput.trim() || 'Owner reset paper account',
      });
      setResetDialogOpen(false);
      setRiskPreview(null);
      pushToast('info', 'Virtual paper account reset cleanly.');
    } catch (err) {
      setOrderFeedbackError(err instanceof Error ? err.message : 'Failed to reset paper account.');
    } finally {
      setResetBusy(false);
    }
  };

  const handleTiltOverride = async (event: FormEvent) => {
    event.preventDefault();
    setTiltOverrideError(null);
    if (tiltReason.trim().length < 10) {
      setTiltOverrideError('Provide a written audit reason of at least 10 characters.');
      return;
    }
    setTiltOverrideBusy(true);
    try {
      await overridePaperTiltByReason(tiltReason.trim());
      setTiltOverrideOpen(false);
      setTiltReason('');
      pushToast('warn', 'Paper Tilt lock overridden and immutably audited.');
    } catch (err) {
      setTiltOverrideError(err instanceof Error ? err.message : 'Failed to override Paper Tilt.');
    } finally {
      setTiltOverrideBusy(false);
    }
  };

  const openPositions = useMemo(
    () => paperPositions.filter((p) => p.status === 'OPEN'),
    [paperPositions],
  );
  const closedPositions = useMemo(
    () => paperPositions.filter((p) => p.status === 'CLOSED'),
    [paperPositions],
  );
  const workingOrders = useMemo(
    () => paperOrders.filter((o) => o.status === 'PENDING'),
    [paperOrders],
  );

  const liveTradingEnabled = systemStatus?.liveTradingEnabled ?? false;

  return (
    <section
      className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-bg-base p-4 md:p-6"
      aria-labelledby="paper-heading"
      data-testid="paper-trading-screen"
    >
      <div className="mx-auto w-full max-w-7xl space-y-5">
        {/* Persistent Neutral PAPER / SIMULATED Safety Banner (`DESIGN.md §14`) */}
        <div
          className="rounded-[14px] border border-border-strong bg-bg-surface p-4"
          data-testid="paper-simulated-banner"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Wallet className="h-5 w-5 text-accent-strong" aria-hidden="true" />
              <h1 id="paper-heading" className="text-xl font-semibold text-text-primary">
                Paper Trading Blotter
              </h1>
              <span
                className="rounded-full border border-border-strong bg-bg-elevated px-2.5 py-0.5 text-xs font-semibold text-accent-strong"
                data-testid="paper-phase-badge"
              >
                {FEATURE_FLAGS.BACKTEST_REPLAY_PAPER.plannedLabel}
              </span>
              <span
                className="inline-flex items-center gap-1 rounded-full border border-border-strong bg-bg-elevated px-3 py-0.5 text-xs font-bold text-text-primary"
                data-testid="paper-simulated-badge"
              >
                <ShieldCheck className="h-3.5 w-3.5 text-accent-strong" aria-hidden="true" />
                <span>PAPER / SIMULATED</span>
              </span>
              <span
                className={
                  symbolProvenance.isMock
                    ? 'warn-striped-badge inline-flex items-center gap-1 rounded px-2.5 py-0.5 text-xs font-bold'
                    : 'inline-flex items-center gap-1 rounded border border-ok/40 bg-bg-elevated px-2.5 py-0.5 text-xs font-semibold text-ok-text'
                }
                data-testid="paper-symbol-provenance-badge"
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
              <span
                className="inline-flex items-center gap-1 rounded-full border border-border-subtle bg-bg-elevated px-2.5 py-0.5 text-xs font-semibold text-text-secondary"
                data-testid="paper-exec-lock-badge"
              >
                <Lock className="h-3 w-3" aria-hidden="true" />
                <span>EXEC LOCKED · LIVE_TRADING_ENABLED={String(liveTradingEnabled)}</span>
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setScreen('backtest')}
                data-testid="paper-open-backtest-btn"
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] border border-border-strong bg-bg-elevated px-3 py-2 text-xs font-semibold text-text-primary hover:bg-bg-overlay"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <FlaskConical className="h-3.5 w-3.5 text-accent-strong" aria-hidden="true" />
                <span>Backtest &amp; Replay</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  void refreshPaperState();
                }}
                disabled={paperLoading}
                data-testid="paper-refresh-btn"
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] border border-border-subtle bg-bg-elevated px-3 py-2 text-xs font-medium text-text-primary hover:bg-bg-overlay"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Refresh</span>
              </button>

              <button
                type="button"
                onClick={() => setResetDialogOpen(true)}
                disabled={isOffline}
                data-testid="paper-reset-account-btn"
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] border border-border-strong bg-bg-elevated px-3 py-2 text-xs font-semibold text-text-primary hover:bg-bg-overlay disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Reset Paper Account</span>
              </button>
            </div>
          </div>

          <p className="mt-2 text-xs text-text-secondary">
            Physically isolated simulated ledger (<code>/api/v1/paper/*</code>). Virtual orders
            never touch broker execution or live capital; Risk Engine limits and Paper Tilt
            guardrails remain active.
          </p>
        </div>

        {/* Paper Tilt Guardrail Banner */}
        {paperAccount?.tiltLocked && (
          <div
            role="alert"
            className="warn-striped-subtle flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-warn p-3.5 text-xs"
            data-testid="paper-tilt-banner"
          >
            <div className="flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
              <div>
                <span className="font-bold">PAPER TILT LOCK ACTIVE:</span>{' '}
                <span>
                  {paperAccount.tiltLockReason ?? 'Consecutive losses or daily loss cap reached.'}
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setTiltOverrideOpen(true)}
              disabled={isOffline}
              data-testid="paper-override-tilt-btn"
              className="min-h-[44px] rounded-[8px] border border-border-strong bg-bg-surface px-3 py-1.5 font-semibold text-text-primary hover:bg-bg-overlay disabled:opacity-50"
            >
              Override Paper Tilt…
            </button>
          </div>
        )}

        {emergencyStopEngaged && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-[12px] border border-danger bg-danger px-4 py-2.5 text-xs font-semibold text-danger-on-fill"
            data-testid="paper-estop-alert"
          >
            <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              Emergency Stop engaged — new simulated paper entries are blocked until disarmed.
            </span>
          </div>
        )}

        {paperError && (
          <div
            role="alert"
            className="rounded-[12px] border border-danger bg-bg-surface px-4 py-2.5 text-xs text-text-primary"
          >
            {paperError}
          </div>
        )}

        {/* Paper Account KPI Cards */}
        <div
          className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5"
          data-testid="paper-kpi-grid"
        >
          <div className="rounded-[12px] border border-border-subtle bg-bg-surface p-3.5">
            <div className="text-xs text-text-secondary">Virtual Balance</div>
            <div
              className="tabular-nums mt-1 text-lg font-bold text-text-primary"
              data-testid="paper-kpi-balance"
            >
              ${paperAccount?.currentBalance ?? '10000.00'}
            </div>
            <div className="tabular-nums text-[11px] text-text-secondary">
              Initial: ${paperAccount?.initialBalance ?? '10000.00'}
            </div>
          </div>

          <div className="rounded-[12px] border border-border-subtle bg-bg-surface p-3.5">
            <div className="text-xs text-text-secondary">Virtual Equity</div>
            <div
              className="tabular-nums mt-1 text-lg font-bold text-text-primary"
              data-testid="paper-kpi-equity"
            >
              ${paperAccount?.equity ?? '10000.00'}
            </div>
            <div className="tabular-nums text-[11px] text-text-secondary">
              Mode: PAPER_SIMULATED
            </div>
          </div>

          <div className="rounded-[12px] border border-border-subtle bg-bg-surface p-3.5">
            <div className="text-xs text-text-secondary">Unrealized PnL</div>
            <div
              className={`tabular-nums mt-1 text-lg font-bold ${
                Number(paperAccount?.unrealizedPnl ?? '0') >= 0 ? 'text-ok-text' : 'text-bear-text'
              }`}
              data-testid="paper-kpi-unrealized-pnl"
            >
              {formatSignedCurrency(paperAccount?.unrealizedPnl ?? '0.00')}
            </div>
            <div className="tabular-nums text-[11px] text-text-secondary">
              Open Pos: {openPositions.length}
            </div>
          </div>

          <div className="rounded-[12px] border border-border-subtle bg-bg-surface p-3.5">
            <div className="text-xs text-text-secondary">Realized PnL</div>
            <div
              className={`tabular-nums mt-1 text-lg font-bold ${
                Number(paperAccount?.realizedPnl ?? '0') >= 0 ? 'text-ok-text' : 'text-bear-text'
              }`}
              data-testid="paper-kpi-realized-pnl"
            >
              {formatSignedCurrency(paperAccount?.realizedPnl ?? '0.00')}
            </div>
            <div className="tabular-nums text-[11px] text-text-secondary">
              Daily Loss: {(paperAccount?.dailyLossPct ?? 0).toFixed(2)}%
            </div>
          </div>

          <div className="col-span-2 rounded-[12px] border border-border-subtle bg-bg-surface p-3.5 sm:col-span-1">
            <div className="text-xs text-text-secondary">Margin &amp; Exposure</div>
            <div
              className="tabular-nums mt-1 text-base font-bold text-text-primary"
              data-testid="paper-kpi-margin"
            >
              ${paperAccount?.usedMargin ?? '0.00'} / ${paperAccount?.freeMargin ?? '10000.00'}
            </div>
            <div className="tabular-nums text-[11px] text-text-secondary">
              Open Risk: {(paperAccount?.openRiskPct ?? 0).toFixed(2)}% · Losses:{' '}
              {paperAccount?.consecutiveLosses ?? 0}
            </div>
          </div>
        </div>

        {/* Main Workspace: Order Ticket (Left) + Blotter (Right) */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Simulated Order Ticket */}
          <form
            onSubmit={(e) => {
              void handleSubmitOrder(e);
            }}
            className="space-y-3.5 rounded-[14px] border border-border-subtle bg-bg-surface p-4 lg:col-span-4"
            data-testid="paper-order-ticket"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-text-primary">Simulated Order Ticket</h2>
              <span className="rounded bg-bg-elevated px-2 py-0.5 text-[10px] font-bold text-text-primary">
                PAPER / SIMULATED
              </span>
            </div>

            {/* Order Type Segmented */}
            <div
              className="grid grid-cols-3 gap-1 rounded-[8px] border border-border-strong bg-bg-base p-1"
              role="group"
              aria-label="Paper order type"
            >
              {ORDER_TYPES.map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setOrderType(t)}
                  data-testid={`paper-type-${t}`}
                  aria-pressed={orderType === t}
                  className={`min-h-[40px] rounded-[6px] text-xs font-semibold ${
                    orderType === t
                      ? 'bg-accent-strong text-accent-on-fill'
                      : 'text-text-secondary hover:text-text-primary'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>

            {/* Side Segmented */}
            <div className="grid grid-cols-2 gap-2" role="group" aria-label="Paper order side">
              <button
                type="button"
                onClick={() => handleSymbolOrSideChange(symbol, 'BUY')}
                data-testid="paper-side-BUY"
                aria-pressed={side === 'BUY'}
                className={`min-h-[44px] rounded-[8px] border text-xs font-bold ${
                  side === 'BUY'
                    ? 'border-ok bg-bg-overlay text-ok-text'
                    : 'border-border-subtle bg-bg-elevated text-text-secondary'
                }`}
              >
                BUY / LONG
              </button>
              <button
                type="button"
                onClick={() => handleSymbolOrSideChange(symbol, 'SELL')}
                data-testid="paper-side-SELL"
                aria-pressed={side === 'SELL'}
                className={`min-h-[44px] rounded-[8px] border text-xs font-bold ${
                  side === 'SELL'
                    ? 'border-bear bg-bg-overlay text-bear-text'
                    : 'border-border-subtle bg-bg-elevated text-text-secondary'
                }`}
              >
                SELL / SHORT
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="paper-symbol-select"
                  className="block text-xs font-medium text-text-secondary"
                >
                  Symbol
                </label>
                <select
                  id="paper-symbol-select"
                  value={symbol}
                  onChange={(e) => handleSymbolOrSideChange(e.target.value, side)}
                  data-testid="paper-symbol-select"
                  className="mt-1 min-h-[44px] w-full rounded-[8px] border border-border-strong bg-bg-base px-3 py-2 text-sm text-text-primary"
                >
                  {SYMBOLS.map((sym) => (
                    <option key={sym} value={sym}>
                      {sym}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="paper-strategy-select"
                  className="block text-xs font-medium text-text-secondary"
                >
                  Strategy Tag
                </label>
                <select
                  id="paper-strategy-select"
                  value={effectiveStrategy?.id ?? ''}
                  onChange={(e) => setSelectedStrategyId(e.target.value)}
                  data-testid="paper-strategy-select"
                  className="mt-1 min-h-[44px] w-full rounded-[8px] border border-border-strong bg-bg-base px-3 py-2 text-xs text-text-primary"
                >
                  {nonArchivedStrategies.length === 0 ? (
                    <option value="">SMC-ICT Baseline v1</option>
                  ) : (
                    nonArchivedStrategies.map((strat) => (
                      <option key={strat.id} value={strat.id}>
                        {formatStrategyLabel(strat.name, strat.activeVersion?.versionNumber ?? 1)}
                      </option>
                    ))
                  )}
                </select>
              </div>
            </div>

            {/* Sizing Mode */}
            <div>
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-text-secondary">Position Sizing</span>
                <div className="inline-flex gap-1">
                  <button
                    type="button"
                    onClick={() => setSizingMode('riskPct')}
                    className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
                      sizingMode === 'riskPct'
                        ? 'bg-accent-strong text-accent-on-fill'
                        : 'bg-bg-elevated text-text-secondary'
                    }`}
                  >
                    Risk %
                  </button>
                  <button
                    type="button"
                    onClick={() => setSizingMode('qty')}
                    className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
                      sizingMode === 'qty'
                        ? 'bg-accent-strong text-accent-on-fill'
                        : 'bg-bg-elevated text-text-secondary'
                    }`}
                  >
                    Fixed Qty
                  </button>
                </div>
              </div>

              {sizingMode === 'riskPct' ? (
                <div className="mt-1">
                  <label htmlFor="paper-risk-pct-input" className="sr-only">
                    Risk Percentage
                  </label>
                  <input
                    id="paper-risk-pct-input"
                    type="number"
                    step="0.1"
                    min="0.1"
                    max="5"
                    value={riskPct}
                    onChange={(e) => setRiskPct(e.target.value)}
                    data-testid="paper-risk-pct-input"
                    className="tabular-nums min-h-[44px] w-full rounded-[8px] border border-border-strong bg-bg-base px-3 py-2 text-sm text-text-primary"
                  />
                </div>
              ) : (
                <div className="mt-1">
                  <label htmlFor="paper-qty-input" className="sr-only">
                    Order Quantity
                  </label>
                  <input
                    id="paper-qty-input"
                    type="text"
                    inputMode="decimal"
                    value={qty}
                    onChange={(e) => setQty(e.target.value)}
                    data-testid="paper-qty-input"
                    className="tabular-nums min-h-[44px] w-full rounded-[8px] border border-border-strong bg-bg-base px-3 py-2 text-sm text-text-primary"
                  />
                </div>
              )}
            </div>

            {/* Entry / SL / TP */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-text-secondary">Price Plan</span>
                <button
                  type="button"
                  onClick={handleAutofillFromQuote}
                  data-testid="paper-autofill-btn"
                  className="text-[11px] font-semibold text-accent-strong hover:underline"
                >
                  Autofill 1:2.5 from Quote
                </button>
              </div>

              <div>
                <label
                  htmlFor="paper-entry-input"
                  className="block text-xs font-medium text-text-secondary"
                >
                  Entry Price
                </label>
                <input
                  id="paper-entry-input"
                  type="text"
                  inputMode="decimal"
                  value={entryPrice}
                  onChange={(e) => setEntryPrice(e.target.value)}
                  data-testid="paper-entry-input"
                  className="tabular-nums mt-1 min-h-[44px] w-full rounded-[8px] border border-border-strong bg-bg-base px-3 py-2 text-sm text-text-primary"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label
                    htmlFor="paper-sl-input"
                    className="block text-xs font-medium text-text-secondary"
                  >
                    Stop Loss (SL)
                  </label>
                  <input
                    id="paper-sl-input"
                    type="text"
                    inputMode="decimal"
                    value={slPrice}
                    onChange={(e) => setSlPrice(e.target.value)}
                    data-testid="paper-sl-input"
                    className="tabular-nums mt-1 min-h-[44px] w-full rounded-[8px] border border-border-strong bg-bg-base px-3 py-2 text-sm text-text-primary"
                  />
                </div>
                <div>
                  <label
                    htmlFor="paper-tp-input"
                    className="block text-xs font-medium text-text-secondary"
                  >
                    Take Profit (TP)
                  </label>
                  <input
                    id="paper-tp-input"
                    type="text"
                    inputMode="decimal"
                    value={tpPrice}
                    onChange={(e) => setTpPrice(e.target.value)}
                    data-testid="paper-tp-input"
                    className="tabular-nums mt-1 min-h-[44px] w-full rounded-[8px] border border-border-strong bg-bg-base px-3 py-2 text-sm text-text-primary"
                  />
                </div>
              </div>
            </div>

            {orderFeedbackError && (
              <div
                role="alert"
                data-testid="paper-order-error"
                className="rounded-[8px] border border-danger bg-bg-elevated px-3 py-2 text-xs font-medium text-text-primary"
              >
                {orderFeedbackError}
              </div>
            )}

            {riskPreview && (
              <div
                className="rounded-[10px] border border-border-strong bg-bg-elevated p-3 text-xs"
                data-testid="paper-risk-preview-card"
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-text-primary">Risk Engine Dry-Run</span>
                  <span
                    className={`font-bold ${
                      riskPreview.decision === 'APPROVED' ? 'text-ok-text' : 'text-bear-text'
                    }`}
                  >
                    {riskPreview.decision}
                  </span>
                </div>
                <div className="tabular-nums mt-1.5 flex flex-wrap gap-3 text-text-secondary">
                  <span>Qty: {riskPreview.recommendedQty}</span>
                  <span>
                    Risk: ${riskPreview.riskAmount} ({riskPreview.riskPct.toFixed(2)}%)
                  </span>
                  <span>R:R {riskPreview.rrRatio.toFixed(2)}</span>
                </div>
                <ul className="mt-2 space-y-1 text-[11px]">
                  {riskPreview.checks
                    .filter((c) => !c.passed)
                    .map((check) => (
                      <li key={check.rule} className="text-bear-text">
                        ✗ {check.rule}: {check.actual} (limit {check.limit})
                      </li>
                    ))}
                </ul>
              </div>
            )}

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => {
                  void handlePreviewRisk();
                }}
                disabled={previewBusy}
                data-testid="paper-preview-risk-btn"
                className="min-h-[44px] rounded-[8px] border border-border-strong bg-bg-elevated px-3 py-2 text-xs font-semibold text-text-primary hover:bg-bg-overlay disabled:opacity-60"
              >
                {previewBusy ? 'Checking…' : 'Preview Risk'}
              </button>
              <button
                type="submit"
                disabled={submitBusy || emergencyStopEngaged || isOffline}
                data-testid="paper-submit-order-btn"
                className="min-h-[44px] rounded-[8px] bg-accent-strong px-3 py-2 text-xs font-semibold text-accent-on-fill hover:opacity-90 disabled:opacity-60"
              >
                {submitBusy ? 'Submitting…' : `Submit ${orderType} Paper`}
              </button>
            </div>
          </form>

          {/* Right Blotter: Open Positions, Working Orders & Fill History */}
          <div className="space-y-4 lg:col-span-8">
            {/* Open Positions */}
            <div
              className="rounded-[14px] border border-border-subtle bg-bg-surface p-4"
              data-testid="paper-open-positions-section"
            >
              <div className="mb-3 flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-text-primary">
                  Open Positions ({openPositions.length})
                </h2>
                <span className="text-xs text-text-secondary">
                  Closed positions: {closedPositions.length}
                </span>
              </div>

              {openPositions.length === 0 ? (
                <p className="text-xs text-text-secondary" data-testid="paper-positions-empty">
                  No open simulated positions. Submit a MARKET paper order or fill a LIMIT/STOP
                  order to open a virtual position.
                </p>
              ) : (
                <div
                  className="overflow-x-auto"
                  tabIndex={0}
                  role="region"
                  aria-label="Open simulated paper positions table"
                >
                  <table className="w-full min-w-[600px] border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-border-subtle text-text-secondary">
                        <th className="py-2 pr-3 font-semibold">Symbol</th>
                        <th className="py-2 pr-3 font-semibold">Side / Qty</th>
                        <th className="py-2 pr-3 font-semibold">Entry</th>
                        <th className="py-2 pr-3 font-semibold">SL / TP</th>
                        <th className="py-2 pr-3 text-right font-semibold">Unrealized</th>
                        <th className="py-2 text-right font-semibold">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {openPositions.map((pos) => {
                        const uPnl = Number(pos.unrealizedPnl);
                        return (
                          <tr
                            key={pos.id}
                            className="border-b border-border-subtle/60"
                            data-testid={`paper-position-row-${pos.id}`}
                          >
                            <td className="py-2 pr-3 font-bold text-text-primary">{pos.symbol}</td>
                            <td className="tabular-nums py-2 pr-3">
                              <span
                                className={`font-semibold ${
                                  pos.side === 'LONG' ? 'text-ok-text' : 'text-bear-text'
                                }`}
                              >
                                {pos.side}
                              </span>{' '}
                              <span className="text-text-primary">{pos.qty}</span>
                            </td>
                            <td className="tabular-nums py-2 pr-3 text-text-primary">
                              {pos.avgEntryPrice}
                            </td>
                            <td className="tabular-nums py-2 pr-3 text-text-secondary">
                              {pos.slPrice} / {pos.tpPrice}
                            </td>
                            <td
                              className={`tabular-nums py-2 pr-3 text-right font-semibold ${
                                uPnl >= 0 ? 'text-ok-text' : 'text-bear-text'
                              }`}
                            >
                              {formatSignedCurrency(pos.unrealizedPnl)}
                            </td>
                            <td className="py-2 text-right">
                              <button
                                type="button"
                                onClick={() => {
                                  void handleClosePosition(pos.id);
                                }}
                                disabled={mutatingId === pos.id || isOffline}
                                data-testid={`close-paper-position-${pos.id}`}
                                className="inline-flex min-h-[44px] items-center gap-1 rounded-[6px] border border-border-strong bg-bg-elevated px-2.5 py-1 text-xs font-semibold text-text-primary hover:bg-bg-overlay disabled:opacity-50 md:min-h-[36px]"
                              >
                                <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Close</span>
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Working & Recent Orders */}
            <div
              className="rounded-[14px] border border-border-subtle bg-bg-surface p-4"
              data-testid="paper-orders-section"
            >
              <div className="mb-3 flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-text-primary">
                  Orders Blotter ({workingOrders.length} Working / {paperOrders.length} Total)
                </h2>
              </div>

              {paperOrders.length === 0 ? (
                <p className="text-xs text-text-secondary" data-testid="paper-orders-empty">
                  No simulated orders in this account epoch yet.
                </p>
              ) : (
                <div
                  className="overflow-x-auto"
                  tabIndex={0}
                  role="region"
                  aria-label="Simulated paper orders blotter table"
                >
                  <table className="w-full min-w-[620px] border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-border-subtle text-text-secondary">
                        <th className="py-2 pr-3 font-semibold">Symbol / Type</th>
                        <th className="py-2 pr-3 font-semibold">Side / Qty</th>
                        <th className="py-2 pr-3 font-semibold">Entry / SL / TP</th>
                        <th className="py-2 pr-3 font-semibold">Status</th>
                        <th className="py-2 pr-3 font-semibold">Created</th>
                        <th className="py-2 text-right font-semibold">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {paperOrders.map((ord) => (
                        <tr
                          key={ord.id}
                          className="border-b border-border-subtle/60"
                          data-testid={`paper-order-row-${ord.id}`}
                        >
                          <td className="py-2 pr-3 font-semibold text-text-primary">
                            {ord.symbol}{' '}
                            <span className="text-text-secondary">({ord.orderType})</span>
                          </td>
                          <td className="tabular-nums py-2 pr-3">
                            <span
                              className={`font-semibold ${
                                ord.side === 'BUY' ? 'text-ok-text' : 'text-bear-text'
                              }`}
                            >
                              {ord.side}
                            </span>{' '}
                            {ord.qty}
                          </td>
                          <td className="tabular-nums py-2 pr-3 text-text-secondary">
                            {ord.entryPrice} / {ord.slPrice} / {ord.tpPrice}
                          </td>
                          <td className="py-2 pr-3">
                            <span className="rounded border border-border-strong bg-bg-elevated px-1.5 py-0.5 text-[11px] font-semibold text-text-primary">
                              {ord.status}
                            </span>
                          </td>
                          <td className="tabular-nums py-2 pr-3 text-text-secondary">
                            {formatTimestampInTimezone(ord.createdUtcMs, uiSettings.timezone)}
                          </td>
                          <td className="py-2 text-right">
                            {ord.status === 'PENDING' ? (
                              <button
                                type="button"
                                onClick={() => {
                                  void handleCancelOrder(ord.id);
                                }}
                                disabled={mutatingId === ord.id || isOffline}
                                data-testid={`cancel-paper-order-${ord.id}`}
                                className="min-h-[44px] rounded-[6px] border border-border-strong bg-bg-elevated px-2.5 py-1 text-xs font-semibold text-text-primary hover:bg-bg-overlay disabled:opacity-50 md:min-h-[36px]"
                              >
                                Cancel
                              </button>
                            ) : (
                              <span className="text-[11px] text-text-muted">—</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Fill History */}
            <div
              className="rounded-[14px] border border-border-subtle bg-bg-surface p-4"
              data-testid="paper-fills-section"
            >
              <h2 className="mb-3 text-sm font-semibold text-text-primary">
                Fill History ({paperFills.length})
              </h2>
              {paperFills.length === 0 ? (
                <p className="text-xs text-text-secondary" data-testid="paper-fills-empty">
                  No simulated fills recorded in this account epoch.
                </p>
              ) : (
                <div
                  className="overflow-x-auto"
                  tabIndex={0}
                  role="region"
                  aria-label="Simulated paper fill history table"
                >
                  <table className="w-full min-w-[560px] border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-border-subtle text-text-secondary">
                        <th className="py-2 pr-3 font-semibold">Symbol</th>
                        <th className="py-2 pr-3 font-semibold">Side</th>
                        <th className="py-2 pr-3 font-semibold">Fill Price</th>
                        <th className="py-2 pr-3 font-semibold">Qty</th>
                        <th className="py-2 pr-3 font-semibold">Fee / Slip</th>
                        <th className="py-2 text-right font-semibold">Time</th>
                      </tr>
                    </thead>
                    <tbody>
                      {paperFills.map((fill) => (
                        <tr
                          key={fill.id}
                          className="border-b border-border-subtle/60"
                          data-testid={`paper-fill-row-${fill.id}`}
                        >
                          <td className="py-2 pr-3 font-semibold text-text-primary">
                            {fill.symbol}{' '}
                            <span className="text-[10px] text-text-secondary">
                              {fill.isExit ? '(EXIT)' : '(ENTRY)'}
                            </span>
                          </td>
                          <td
                            className={`py-2 pr-3 font-semibold ${
                              fill.side === 'BUY' ? 'text-ok-text' : 'text-bear-text'
                            }`}
                          >
                            {fill.side}
                          </td>
                          <td className="tabular-nums py-2 pr-3 text-text-primary">{fill.price}</td>
                          <td className="tabular-nums py-2 pr-3 text-text-primary">{fill.qty}</td>
                          <td className="tabular-nums py-2 pr-3 text-text-secondary">
                            ${fill.fee} / ${fill.slippage}
                          </td>
                          <td className="tabular-nums py-2 text-right text-text-secondary">
                            {formatTimestampInTimezone(fill.filledUtcMs, uiSettings.timezone)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Explicit Reset Paper Account Confirmation Dialog */}
      {resetDialogOpen && (
        <div
          className="fixed inset-0 z-60 flex items-center justify-center bg-bg-base/80 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="paper-reset-title"
          data-testid="paper-reset-dialog"
        >
          <div className="w-full max-w-md rounded-[14px] border border-border-strong bg-bg-surface p-5 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2">
                <RotateCcw className="h-5 w-5 text-accent-strong" aria-hidden="true" />
                <h2 id="paper-reset-title" className="text-base font-semibold text-text-primary">
                  Reset Virtual Paper Account
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setResetDialogOpen(false)}
                className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-sm text-text-secondary hover:bg-bg-overlay hover:text-text-primary"
                aria-label="Close reset dialog"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <p className="mt-2 text-xs leading-relaxed text-text-secondary">
              Starts a fresh simulated paper epoch with clean virtual funds, zero active positions,
              and reset Paper Tilt counters while preserving Emergency Stop and audit history.
            </p>

            <form
              onSubmit={(e) => {
                void handleConfirmReset(e);
              }}
              className="mt-4 space-y-3"
            >
              <div>
                <label
                  htmlFor="paper-reset-balance-input"
                  className="block text-xs font-medium text-text-secondary"
                >
                  New Initial Virtual Balance ($)
                </label>
                <input
                  id="paper-reset-balance-input"
                  type="text"
                  inputMode="decimal"
                  value={resetBalanceInput}
                  onChange={(e) => setResetBalanceInput(e.target.value)}
                  data-testid="paper-reset-balance-input"
                  className="tabular-nums mt-1 min-h-[44px] w-full rounded-[6px] border border-border-strong bg-bg-base px-3 py-2 text-sm text-text-primary"
                />
              </div>

              <div>
                <label
                  htmlFor="paper-reset-reason-input"
                  className="block text-xs font-medium text-text-secondary"
                >
                  Audit Reason
                </label>
                <input
                  id="paper-reset-reason-input"
                  type="text"
                  value={resetReasonInput}
                  onChange={(e) => setResetReasonInput(e.target.value)}
                  data-testid="paper-reset-reason-input"
                  className="mt-1 min-h-[44px] w-full rounded-[6px] border border-border-strong bg-bg-base px-3 py-2 text-sm text-text-primary"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  ref={resetCancelRef}
                  type="button"
                  onClick={() => setResetDialogOpen(false)}
                  data-testid="paper-reset-cancel-btn"
                  className="min-h-[44px] rounded-[6px] border border-border-strong bg-bg-elevated px-4 py-2 text-sm font-medium text-text-primary hover:bg-bg-overlay"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={resetBusy}
                  data-testid="paper-reset-confirm-btn"
                  className="min-h-[44px] rounded-[6px] bg-accent-strong px-4 py-2 text-sm font-semibold text-accent-on-fill hover:opacity-90 disabled:opacity-60"
                >
                  {resetBusy ? 'Resetting…' : 'Confirm Account Reset'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Paper Tilt Override Dialog */}
      {tiltOverrideOpen && (
        <div
          className="fixed inset-0 z-60 flex items-center justify-center bg-bg-base/80 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="paper-tilt-override-title"
          data-testid="paper-tilt-override-dialog"
        >
          <div className="w-full max-w-md rounded-[14px] border border-border-strong bg-bg-surface p-5 shadow-xl">
            <h2
              id="paper-tilt-override-title"
              className="text-base font-semibold text-text-primary"
            >
              Override Paper Tilt Lock
            </h2>
            <p className="mt-2 text-xs text-text-secondary">
              Overriding the simulated Paper Tilt cooldown requires an explicit written audit reason
              (minimum 10 characters) and submits <code>OVERRIDE_TILT</code>.
            </p>
            <form
              onSubmit={(e) => {
                void handleTiltOverride(e);
              }}
              className="mt-4 space-y-3"
            >
              <div>
                <label
                  htmlFor="paper-tilt-reason-input"
                  className="block text-xs font-medium text-text-secondary"
                >
                  Written Reason (min 10 chars)
                </label>
                <input
                  id="paper-tilt-reason-input"
                  type="text"
                  value={tiltReason}
                  onChange={(e) => setTiltReason(e.target.value)}
                  data-testid="paper-tilt-reason-input"
                  placeholder="Reviewed paper drawdowns and adjusted plan"
                  className="mt-1 min-h-[44px] w-full rounded-[6px] border border-border-strong bg-bg-base px-3 py-2 text-sm text-text-primary"
                />
              </div>

              {tiltOverrideError && (
                <div
                  role="alert"
                  className="rounded-[6px] border border-danger bg-bg-elevated px-3 py-2 text-xs text-text-primary"
                >
                  {tiltOverrideError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setTiltOverrideOpen(false)}
                  className="min-h-[44px] rounded-[6px] border border-border-strong bg-bg-elevated px-4 py-2 text-sm font-medium text-text-primary hover:bg-bg-overlay"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={tiltOverrideBusy}
                  data-testid="paper-tilt-override-confirm-btn"
                  className="min-h-[44px] rounded-[6px] bg-accent-strong px-4 py-2 text-sm font-semibold text-accent-on-fill hover:opacity-90"
                >
                  {tiltOverrideBusy ? 'Overriding…' : 'Confirm Override'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}
