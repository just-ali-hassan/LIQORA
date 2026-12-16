import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  FlaskConical,
  Hash,
  Layers,
  Lock,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SkipBack,
  SkipForward,
  StepForward,
  Wallet,
} from 'lucide-react';
import {
  FEATURE_FLAGS,
  type AnalysisSnapshotPayload,
  type BacktestMinGrade,
  type BacktestRunDetail,
  type BacktestRunSummary,
  type BacktestTradeRecord,
  type DataProvenance,
  type ReplaySessionState,
  type ReplayStepSnapshot,
  type StrategySummary,
  type Timeframe,
} from '@liqora/contracts';
import { ChartCanvas } from '../charting/ChartCanvas.js';
import { buildDeterministicOverlays } from '../charting/smc-overlays.js';
import {
  ApiClientError,
  createBacktestRun,
  createReplaySession,
  fetchBacktestRunDetail,
  fetchBacktestRuns,
  stepReplaySession,
} from '../lib/api.js';
import { formatProvenanceLabel } from '../lib/provenance.js';
import { formatShortHash, formatStrategyLabel } from '../lib/strategy-ast.js';
import { formatTimestampInTimezone } from '../lib/timezone.js';
import { useAppState } from '../state/AppStateContext.js';
import { EquityCurveChart, type EquityPointInput } from './EquityCurveChart.js';

const SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XAUUSD', 'EURUSD', 'NAS100'] as const;
const TIMEFRAMES: readonly Timeframe[] = ['15m', '1h', '4h', '1D'];
const MIN_GRADES: readonly BacktestMinGrade[] = ['B', 'A', 'A+'];
const WINDOW_PRESETS = [
  { label: '24h', hours: 24 },
  { label: '48h', hours: 48 },
  { label: '72h', hours: 72 },
  { label: '96h', hours: 96 },
] as const;

const BASELINE_VERSION_ID = '01J00000000000000000000001';

function toUtcInputValue(utcMs: number): string {
  return new Date(utcMs).toISOString().slice(0, 16);
}

function parseUtcInputValue(raw: string, fallbackMs: number): number {
  if (!raw.trim()) {
    return fallbackMs;
  }
  const normalized = raw.endsWith('Z') ? raw : `${raw}:00.000Z`;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : fallbackMs;
}

function resolveStrategyVersionId(strategy: StrategySummary | undefined): string {
  return strategy?.activeVersionId ?? strategy?.activeVersion?.id ?? BASELINE_VERSION_ID;
}

function formatSignedCurrency(raw: string): string {
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    return raw;
  }
  const sign = num > 0 ? '+' : num < 0 ? '-' : '';
  return `${sign}$${Math.abs(num).toFixed(2)}`;
}

export interface BacktestingScreenProps {
  readonly initialRuns?: readonly BacktestRunSummary[];
  readonly initialSelectedRun?: BacktestRunDetail | null;
}

export function BacktestingScreen({
  initialRuns = [],
  initialSelectedRun = null,
}: BacktestingScreenProps) {
  const {
    strategies,
    activeStrategy,
    activeSymbol,
    activeTimeframe,
    activeFeedProvenance,
    systemStatus,
    uiSettings,
    nowUtcMs,
    setScreen,
    pushToast,
    resolveStrategyDisplay,
    isOffline,
  } = useAppState();

  const [modeTab, setModeTab] = useState<'backtest' | 'replay'>('backtest');

  const anchorEndMs =
    activeFeedProvenance.asOfUtcMs > 0 ? activeFeedProvenance.asOfUtcMs : nowUtcMs;
  const [initialWindow] = useState<{ readonly start: number; readonly end: number }>(() => ({
    start: anchorEndMs - 72 * 60 * 60 * 1000,
    end: anchorEndMs,
  }));

  // Backtest configuration state
  const [selectedStrategyId, setSelectedStrategyId] = useState<string>('');
  const [symbol, setSymbol] = useState<string>(activeSymbol || 'BTCUSDT');
  const [tf, setTf] = useState<Timeframe>(activeTimeframe || '15m');
  const [startUtcInput, setStartUtcInput] = useState<string>(() =>
    toUtcInputValue(initialWindow.start),
  );
  const [endUtcInput, setEndUtcInput] = useState<string>(() => toUtcInputValue(initialWindow.end));
  const [initialBalance, setInitialBalance] = useState<string>('10000.00');
  const [riskPerTradePct, setRiskPerTradePct] = useState<string>('1.0');
  const [maxConcurrentPositions, setMaxConcurrentPositions] = useState<string>('1');
  const [minGrade, setMinGrade] = useState<BacktestMinGrade>('B');
  const [spreadBps, setSpreadBps] = useState<string>('2');
  const [commissionBps, setCommissionBps] = useState<string>('4');
  const [slippageBps, setSlippageBps] = useState<string>('1');

  // Backtest runs & detail state
  const [runs, setRuns] = useState<readonly BacktestRunSummary[]>(initialRuns);
  const [runsLoading, setRunsLoading] = useState<boolean>(false);
  const [runsError, setRunsError] = useState<string | null>(null);
  const [selectedRun, setSelectedRun] = useState<BacktestRunDetail | null>(initialSelectedRun);
  const [detailLoading, setDetailLoading] = useState<boolean>(false);
  const [isRunningBacktest, setIsRunningBacktest] = useState<boolean>(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [selectedTradeId, setSelectedTradeId] = useState<string | null>(
    initialSelectedRun?.trades[0]?.id ?? null,
  );

  // Bar-by-Bar Replay state
  const [replaySession, setReplaySession] = useState<ReplaySessionState | null>(null);
  const [replaySnapshots, setReplaySnapshots] = useState<readonly ReplayStepSnapshot[]>([]);
  const [replayViewIndex, setReplayViewIndex] = useState<number>(0);
  const [replayProvenance, setReplayProvenance] = useState<DataProvenance>(activeFeedProvenance);
  const [replayBusy, setReplayBusy] = useState<boolean>(false);
  const [replayPlaying, setReplayPlaying] = useState<boolean>(false);
  const [replayError, setReplayError] = useState<string | null>(null);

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

  const effectiveStrategy = useMemo(
    () =>
      nonArchivedStrategies.find((s) => s.id === selectedStrategyId) ?? activeStrategy ?? undefined,
    [activeStrategy, nonArchivedStrategies, selectedStrategyId],
  );
  const effectiveStrategyVersionId = resolveStrategyVersionId(effectiveStrategy);

  const loadRuns = useCallback(async () => {
    setRunsLoading(true);
    setRunsError(null);
    try {
      const list = await fetchBacktestRuns({ limit: 30 });
      setRuns(list.items);
      if (!selectedRun && list.items[0]) {
        setDetailLoading(true);
        try {
          const detail = await fetchBacktestRunDetail(list.items[0].id);
          setSelectedRun(detail);
          setSelectedTradeId(detail.trades[0]?.id ?? null);
        } finally {
          setDetailLoading(false);
        }
      }
    } catch (err) {
      setRunsError(err instanceof Error ? err.message : 'Failed to load saved backtest runs.');
    } finally {
      setRunsLoading(false);
    }
  }, [selectedRun]);

  useEffect(() => {
    if (initialRuns.length === 0) {
      void loadRuns();
    }
    // Load once on mount when no test fixture runs were injected
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const applyWindowPreset = (hours: number) => {
    const endMs = activeFeedProvenance.asOfUtcMs > 0 ? activeFeedProvenance.asOfUtcMs : nowUtcMs;
    const startMs = endMs - hours * 60 * 60 * 1000;
    setStartUtcInput(toUtcInputValue(startMs));
    setEndUtcInput(toUtcInputValue(endMs));
  };

  const handleSelectSavedRun = async (runId: string) => {
    setDetailLoading(true);
    setRunError(null);
    try {
      const detail = await fetchBacktestRunDetail(runId);
      setSelectedRun(detail);
      setSelectedTradeId(detail.trades[0]?.id ?? null);
    } catch (err) {
      setRunError(err instanceof Error ? err.message : 'Failed to load backtest run detail.');
    } finally {
      setDetailLoading(false);
    }
  };

  const handleRunBacktest = async () => {
    setRunError(null);
    const startUtcMs = parseUtcInputValue(startUtcInput, initialWindow.start);
    const endUtcMs = parseUtcInputValue(endUtcInput, initialWindow.end);
    if (endUtcMs <= startUtcMs) {
      setRunError('End UTC must be strictly after Start UTC.');
      return;
    }

    setIsRunningBacktest(true);
    try {
      const detail = await createBacktestRun({
        strategyVersionId: effectiveStrategyVersionId,
        symbol,
        tf,
        startUtcMs,
        endUtcMs,
        initialBalance: initialBalance.trim() || '10000.00',
        riskPerTradePct: Math.min(5, Math.max(0.1, Number(riskPerTradePct) || 1.0)),
        maxConcurrentPositions: Math.min(10, Math.max(1, Number(maxConcurrentPositions) || 1)),
        minGrade,
        costModel: {
          spreadBps: Math.max(0, Number(spreadBps) || 0),
          commissionBps: Math.max(0, Number(commissionBps) || 0),
          slippageBps: Math.max(0, Number(slippageBps) || 0),
        },
      });
      setSelectedRun(detail);
      setSelectedTradeId(detail.trades[0]?.id ?? null);
      setRuns((prev) => [detail, ...prev.filter((r) => r.id !== detail.id)]);
      pushToast(
        'info',
        `Backtest completed: ${detail.symbol} ${detail.tf} (${detail.tradeCount} trades)`,
      );
    } catch (err) {
      const msg =
        err instanceof ApiClientError || err instanceof Error
          ? err.message
          : 'Failed to execute backtest.';
      setRunError(msg);
    } finally {
      setIsRunningBacktest(false);
    }
  };

  // ============================================================================
  // Bar-by-Bar Replay Handlers
  // ============================================================================

  const handleStartReplay = async () => {
    setReplayError(null);
    setReplayPlaying(false);
    const startUtcMs = parseUtcInputValue(startUtcInput, initialWindow.start);
    const endUtcMs = parseUtcInputValue(endUtcInput, initialWindow.end);
    if (endUtcMs <= startUtcMs) {
      setReplayError('End UTC must be strictly after Start UTC.');
      return;
    }

    setReplayBusy(true);
    try {
      const created = await createReplaySession({
        strategyVersionId: effectiveStrategyVersionId,
        symbol,
        tf,
        startUtcMs,
        endUtcMs,
        initialBalance: initialBalance.trim() || '10000.00',
        riskPerTradePct: Math.min(5, Math.max(0.1, Number(riskPerTradePct) || 1.0)),
        maxConcurrentPositions: Math.min(10, Math.max(1, Number(maxConcurrentPositions) || 1)),
        minGrade,
        costModel: {
          spreadBps: Math.max(0, Number(spreadBps) || 0),
          commissionBps: Math.max(0, Number(commissionBps) || 0),
          slippageBps: Math.max(0, Number(slippageBps) || 0),
        },
      });
      const stepped = await stepReplaySession(created.id, 1);
      setReplaySession(stepped.session);
      setReplayProvenance(stepped.provenance);
      setReplaySnapshots(stepped.snapshots);
      setReplayViewIndex(0);
      setModeTab('replay');
    } catch (err) {
      setReplayError(err instanceof Error ? err.message : 'Unable to start Bar-by-Bar Replay.');
    } finally {
      setReplayBusy(false);
    }
  };

  const handleStepBack = useCallback(() => {
    setReplayPlaying(false);
    setReplayViewIndex((prev) => Math.max(0, prev - 1));
  }, []);

  const handleStepForward = useCallback(async () => {
    if (!replaySession) {
      return;
    }
    // If inspecting an earlier bar already stepped, advance deterministically inside cached history
    if (replayViewIndex < replaySnapshots.length - 1) {
      setReplayViewIndex((prev) => prev + 1);
      return;
    }
    if (replaySession.status === 'COMPLETED' || replaySnapshots.at(-1)?.completed) {
      setReplayPlaying(false);
      return;
    }

    setReplayBusy(true);
    setReplayError(null);
    try {
      const stepped = await stepReplaySession(replaySession.id, 1);
      setReplaySession(stepped.session);
      setReplayProvenance(stepped.provenance);
      setReplaySnapshots((prev) => {
        const next = [...prev, ...stepped.snapshots];
        setReplayViewIndex(next.length - 1);
        return next;
      });
      if (stepped.latestSnapshot.completed) {
        setReplayPlaying(false);
      }
    } catch (err) {
      setReplayPlaying(false);
      setReplayError(err instanceof Error ? err.message : 'Replay step failed.');
    } finally {
      setReplayBusy(false);
    }
  }, [replaySession, replaySnapshots, replayViewIndex]);

  const handleJumpToNextTrade = async () => {
    if (!replaySession) {
      return;
    }
    setReplayPlaying(false);
    setReplayError(null);

    // Check buffered future snapshots first
    const cachedHitIndex = replaySnapshots.findIndex(
      (snap, idx) =>
        idx > replayViewIndex &&
        (snap.fillsDelta.length > 0 || snap.closedPositionsDelta.length > 0),
    );
    if (cachedHitIndex >= 0) {
      setReplayViewIndex(cachedHitIndex);
      return;
    }

    if (replaySession.status === 'COMPLETED' || replaySnapshots.at(-1)?.completed) {
      setReplayViewIndex(Math.max(0, replaySnapshots.length - 1));
      return;
    }

    setReplayBusy(true);
    try {
      let accumulated = [...replaySnapshots];
      let latestSession = replaySession;
      let latestProv = replayProvenance;
      let targetIdx = -1;

      for (let batch = 0; batch < 30; batch += 1) {
        const res = await stepReplaySession(latestSession.id, 12);
        latestSession = res.session;
        latestProv = res.provenance;
        const offset = accumulated.length;
        accumulated = [...accumulated, ...res.snapshots];
        const hitRel = res.snapshots.findIndex(
          (s) => s.fillsDelta.length > 0 || s.closedPositionsDelta.length > 0,
        );
        if (hitRel >= 0) {
          targetIdx = offset + hitRel;
          break;
        }
        if (res.latestSnapshot.completed || latestSession.status === 'COMPLETED') {
          targetIdx = accumulated.length - 1;
          break;
        }
      }

      setReplaySession(latestSession);
      setReplayProvenance(latestProv);
      setReplaySnapshots(accumulated);
      setReplayViewIndex(targetIdx >= 0 ? targetIdx : Math.max(0, accumulated.length - 1));
    } catch (err) {
      setReplayError(err instanceof Error ? err.message : 'Unable to jump to next trade.');
    } finally {
      setReplayBusy(false);
    }
  };

  // Auto-play timer for Bar-by-Bar Replay
  useEffect(() => {
    if (!replayPlaying || replayBusy) {
      return;
    }
    const atEnd =
      replayViewIndex >= replaySnapshots.length - 1 &&
      (replaySession?.status === 'COMPLETED' || replaySnapshots.at(-1)?.completed);
    if (atEnd) {
      setReplayPlaying(false);
      return;
    }
    const timer = setTimeout(() => {
      void handleStepForward();
    }, 550);
    return () => clearTimeout(timer);
  }, [
    handleStepForward,
    replayBusy,
    replayPlaying,
    replaySession?.status,
    replaySnapshots,
    replayViewIndex,
  ]);

  const currentReplaySnap = replaySnapshots[replayViewIndex] ?? null;

  const replayVisibleCandles = useMemo(() => {
    if (replaySnapshots.length === 0) {
      return [];
    }
    return replaySnapshots.slice(0, replayViewIndex + 1).map((s) => s.candle);
  }, [replaySnapshots, replayViewIndex]);

  const replayVisibleOverlays = useMemo(() => {
    if (!currentReplaySnap || !replaySession) {
      return [];
    }
    const barCloseUtc = currentReplaySnap.candle.closeTimeUtcMs;
    const confirmedOnly = currentReplaySnap.overlays.filter((o) => o.startUtcMs <= barCloseUtc);
    const snapshotPayload: AnalysisSnapshotPayload = {
      symbol: replaySession.symbol,
      tf: replaySession.tf,
      provenance: replayProvenance,
      strategyVersionId: replaySession.strategyVersionId,
      evaluationNowUtc: currentReplaySnap.evaluationNowUtc,
      inputHash: currentReplaySnap.inputHash,
      explanationMode: 'DETERMINISTIC_ONLY',
      atrLatest: null,
      ltfBias: currentReplaySnap.ltfBias,
      mtfConfluence: currentReplaySnap.mtfConfluence,
      overlays: confirmedOnly,
      activeSignal: null,
      grades: [],
      referenceLevels: [],
    };
    return buildDeterministicOverlays(snapshotPayload, replaySession.tf);
  }, [currentReplaySnap, replayProvenance, replaySession]);

  const replayEquityPoints = useMemo<EquityPointInput[]>(() => {
    if (replaySnapshots.length === 0) {
      return [];
    }
    let peak = Number(replaySnapshots[0]!.paperAccount.initialBalance) || 0;
    return replaySnapshots.slice(0, replayViewIndex + 1).map((snap) => {
      const eq = Number(snap.paperAccount.equity) || 0;
      if (eq > peak) {
        peak = eq;
      }
      const ddPct = peak > 0 ? Math.max(0, ((peak - eq) / peak) * 100) : 0;
      return {
        timeUtcMs: snap.candle.closeTimeUtcMs,
        equity: snap.paperAccount.equity,
        drawdownPct: ddPct,
      };
    });
  }, [replaySnapshots, replayViewIndex]);

  const selectedTrade: BacktestTradeRecord | null = useMemo(() => {
    if (!selectedRun) {
      return null;
    }
    return (
      selectedRun.trades.find((t) => t.id === selectedTradeId) ?? selectedRun.trades[0] ?? null
    );
  }, [selectedRun, selectedTradeId]);

  const selectedRunStrategyDisplay = resolveStrategyDisplay(selectedRun?.strategyVersionId);
  const liveTradingEnabled = systemStatus?.liveTradingEnabled ?? false;

  return (
    <section
      className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-bg-base p-4 md:p-6"
      aria-labelledby="backtest-heading"
      data-testid="backtesting-screen"
    >
      <div className="mx-auto w-full max-w-7xl space-y-5">
        {/* Header + Persistent Safety/Provenance Posture */}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <FlaskConical className="h-5 w-5 text-accent-strong" aria-hidden="true" />
              <h1 id="backtest-heading" className="text-xl font-semibold text-text-primary">
                Backtest &amp; Bar-by-Bar Replay
              </h1>
              <span
                className="rounded-full border border-border-strong bg-bg-surface px-2.5 py-0.5 text-xs font-semibold text-accent-strong"
                data-testid="backtest-phase-badge"
              >
                {FEATURE_FLAGS.BACKTEST_REPLAY_PAPER.plannedLabel}
              </span>
              <span
                className="inline-flex items-center gap-1 rounded-full border border-border-strong bg-bg-elevated px-2.5 py-0.5 text-xs font-bold text-text-primary"
                data-testid="backtest-paper-simulated-badge"
              >
                <ShieldCheck className="h-3.5 w-3.5 text-accent-strong" aria-hidden="true" />
                <span>PAPER / SIMULATED</span>
              </span>
              <span
                className="inline-flex items-center gap-1 rounded-full border border-border-subtle bg-bg-surface px-2.5 py-0.5 text-xs font-semibold text-text-secondary"
                data-testid="backtest-exec-lock-badge"
              >
                <Lock className="h-3 w-3" aria-hidden="true" />
                <span>EXEC LOCKED · LIVE_TRADING_ENABLED={String(liveTradingEnabled)}</span>
              </span>
            </div>
            <p className="mt-1 text-sm text-text-secondary">
              Zero-lookahead deterministic simulation (`onCandleClosed`) with spread, fee, and
              slippage costs, plus bar-by-bar replay isolated from live broker execution.
            </p>
          </div>

          {/* Sub-mode tabs + quick link to Paper Trading */}
          <div className="flex flex-wrap items-center gap-2">
            <div
              className="inline-flex rounded-[10px] border border-border-strong bg-bg-surface p-1"
              role="tablist"
              aria-label="Backtest and Replay modes"
            >
              <button
                type="button"
                role="tab"
                aria-selected={modeTab === 'backtest'}
                onClick={() => setModeTab('backtest')}
                data-testid="backtest-tab-runner"
                className={`min-h-[44px] rounded-[7px] px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                  modeTab === 'backtest'
                    ? 'bg-accent-strong text-accent-on-fill'
                    : 'text-text-secondary hover:text-text-primary'
                }`}
              >
                Historical Backtest
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={modeTab === 'replay'}
                onClick={() => setModeTab('replay')}
                data-testid="backtest-tab-replay"
                className={`min-h-[44px] rounded-[7px] px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                  modeTab === 'replay'
                    ? 'bg-accent-strong text-accent-on-fill'
                    : 'text-text-secondary hover:text-text-primary'
                }`}
              >
                Bar-by-Bar Replay
              </button>
            </div>

            <button
              type="button"
              onClick={() => setScreen('paper')}
              data-testid="backtest-open-paper-btn"
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[10px] border border-border-strong bg-bg-elevated px-3.5 py-2 text-xs font-semibold text-text-primary hover:bg-bg-overlay"
            >
              <Wallet className="h-3.5 w-3.5 text-accent-strong" aria-hidden="true" />
              <span>Paper Trading</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Shared Simulation Configuration Card */}
        <div
          className="rounded-[14px] border border-border-subtle bg-bg-surface p-4"
          data-testid="simulation-config-card"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-text-primary">
              Simulation Parameters (Deterministic UTC)
            </h2>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-text-secondary">Window Preset:</span>
              {WINDOW_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => applyWindowPreset(preset.hours)}
                  data-testid={`window-preset-${preset.label}`}
                  className="min-h-[36px] rounded-[6px] border border-border-subtle bg-bg-elevated px-2.5 py-1 text-xs font-medium text-text-primary hover:bg-bg-overlay"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label
                htmlFor="bt-strategy-select"
                className="block text-xs font-medium text-text-secondary"
              >
                Strategy Version
              </label>
              <select
                id="bt-strategy-select"
                value={effectiveStrategy?.id ?? ''}
                onChange={(e) => setSelectedStrategyId(e.target.value)}
                data-testid="bt-strategy-select"
                className="mt-1 min-h-[44px] w-full rounded-[8px] border border-border-strong bg-bg-base px-3 py-2 text-sm text-text-primary"
              >
                {nonArchivedStrategies.length === 0 ? (
                  <option value="">SMC-ICT Baseline v1 (Default)</option>
                ) : (
                  nonArchivedStrategies.map((strat) => (
                    <option key={strat.id} value={strat.id}>
                      {formatStrategyLabel(strat.name, strat.activeVersion?.versionNumber ?? 1)}
                      {strat.isDefault ? ' (Protected)' : strat.isEnabled ? ' (Active)' : ''}
                    </option>
                  ))
                )}
              </select>
            </div>

            <div>
              <label
                htmlFor="bt-symbol-select"
                className="block text-xs font-medium text-text-secondary"
              >
                Symbol
              </label>
              <select
                id="bt-symbol-select"
                value={symbol}
                onChange={(e) => setSymbol(e.target.value)}
                data-testid="bt-symbol-select"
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
                htmlFor="bt-tf-select"
                className="block text-xs font-medium text-text-secondary"
              >
                Timeframe
              </label>
              <select
                id="bt-tf-select"
                value={tf}
                onChange={(e) => setTf(e.target.value as Timeframe)}
                data-testid="bt-tf-select"
                className="mt-1 min-h-[44px] w-full rounded-[8px] border border-border-strong bg-bg-base px-3 py-2 text-sm text-text-primary"
              >
                {TIMEFRAMES.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="bt-min-grade-select"
                className="block text-xs font-medium text-text-secondary"
              >
                Minimum Grade
              </label>
              <select
                id="bt-min-grade-select"
                value={minGrade}
                onChange={(e) => setMinGrade(e.target.value as BacktestMinGrade)}
                data-testid="bt-min-grade-select"
                className="mt-1 min-h-[44px] w-full rounded-[8px] border border-border-strong bg-bg-base px-3 py-2 text-sm text-text-primary"
              >
                {MIN_GRADES.map((g) => (
                  <option key={g} value={g}>
                    {g} or higher
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="bt-start-utc"
                className="block text-xs font-medium text-text-secondary"
              >
                Start (UTC)
              </label>
              <input
                id="bt-start-utc"
                type="datetime-local"
                value={startUtcInput}
                onChange={(e) => setStartUtcInput(e.target.value)}
                data-testid="bt-start-utc-input"
                className="tabular-nums mt-1 min-h-[44px] w-full rounded-[8px] border border-border-strong bg-bg-base px-3 py-2 text-xs text-text-primary"
              />
            </div>

            <div>
              <label htmlFor="bt-end-utc" className="block text-xs font-medium text-text-secondary">
                End (UTC)
              </label>
              <input
                id="bt-end-utc"
                type="datetime-local"
                value={endUtcInput}
                onChange={(e) => setEndUtcInput(e.target.value)}
                data-testid="bt-end-utc-input"
                className="tabular-nums mt-1 min-h-[44px] w-full rounded-[8px] border border-border-strong bg-bg-base px-3 py-2 text-xs text-text-primary"
              />
            </div>

            <div>
              <label
                htmlFor="bt-initial-balance"
                className="block text-xs font-medium text-text-secondary"
              >
                Initial Capital ($)
              </label>
              <input
                id="bt-initial-balance"
                type="text"
                inputMode="decimal"
                value={initialBalance}
                onChange={(e) => setInitialBalance(e.target.value)}
                data-testid="bt-initial-balance-input"
                className="tabular-nums mt-1 min-h-[44px] w-full rounded-[8px] border border-border-strong bg-bg-base px-3 py-2 text-sm text-text-primary"
              />
            </div>

            <div>
              <label
                htmlFor="bt-risk-pct"
                className="block text-xs font-medium text-text-secondary"
              >
                Risk / Trade (%)
              </label>
              <input
                id="bt-risk-pct"
                type="number"
                step="0.1"
                min="0.1"
                max="5"
                value={riskPerTradePct}
                onChange={(e) => setRiskPerTradePct(e.target.value)}
                data-testid="bt-risk-pct-input"
                className="tabular-nums mt-1 min-h-[44px] w-full rounded-[8px] border border-border-strong bg-bg-base px-3 py-2 text-sm text-text-primary"
              />
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-end justify-between gap-3 border-t border-border-subtle pt-3">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div>
                <label
                  htmlFor="bt-max-conc"
                  className="block text-[11px] font-medium text-text-secondary"
                >
                  Max Positions
                </label>
                <input
                  id="bt-max-conc"
                  type="number"
                  min="1"
                  max="10"
                  value={maxConcurrentPositions}
                  onChange={(e) => setMaxConcurrentPositions(e.target.value)}
                  className="tabular-nums mt-1 min-h-[40px] w-24 rounded-[6px] border border-border-strong bg-bg-base px-2.5 py-1 text-xs text-text-primary"
                />
              </div>
              <div>
                <label
                  htmlFor="bt-spread-bps"
                  className="block text-[11px] font-medium text-text-secondary"
                >
                  Spread (bps)
                </label>
                <input
                  id="bt-spread-bps"
                  type="number"
                  min="0"
                  max="1000"
                  value={spreadBps}
                  onChange={(e) => setSpreadBps(e.target.value)}
                  className="tabular-nums mt-1 min-h-[40px] w-24 rounded-[6px] border border-border-strong bg-bg-base px-2.5 py-1 text-xs text-text-primary"
                />
              </div>
              <div>
                <label
                  htmlFor="bt-fee-bps"
                  className="block text-[11px] font-medium text-text-secondary"
                >
                  Fee (bps)
                </label>
                <input
                  id="bt-fee-bps"
                  type="number"
                  min="0"
                  max="1000"
                  value={commissionBps}
                  onChange={(e) => setCommissionBps(e.target.value)}
                  className="tabular-nums mt-1 min-h-[40px] w-24 rounded-[6px] border border-border-strong bg-bg-base px-2.5 py-1 text-xs text-text-primary"
                />
              </div>
              <div>
                <label
                  htmlFor="bt-slip-bps"
                  className="block text-[11px] font-medium text-text-secondary"
                >
                  Slippage (bps)
                </label>
                <input
                  id="bt-slip-bps"
                  type="number"
                  min="0"
                  max="1000"
                  value={slippageBps}
                  onChange={(e) => setSlippageBps(e.target.value)}
                  className="tabular-nums mt-1 min-h-[40px] w-24 rounded-[6px] border border-border-strong bg-bg-base px-2.5 py-1 text-xs text-text-primary"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {modeTab === 'backtest' ? (
                <button
                  type="button"
                  onClick={() => {
                    void handleRunBacktest();
                  }}
                  disabled={isRunningBacktest || isOffline}
                  data-testid="run-backtest-btn"
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-[8px] bg-accent-strong px-4 py-2 text-sm font-semibold text-accent-on-fill hover:opacity-90 disabled:opacity-60"
                >
                  <Play className="h-4 w-4" aria-hidden="true" />
                  <span>{isRunningBacktest ? 'Running Simulation…' : 'Run Backtest'}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    void handleStartReplay();
                  }}
                  disabled={replayBusy || isOffline}
                  data-testid="replay-start-btn"
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-[8px] bg-accent-strong px-4 py-2 text-sm font-semibold text-accent-on-fill hover:opacity-90 disabled:opacity-60"
                >
                  <RotateCcw className="h-4 w-4" aria-hidden="true" />
                  <span>{replayBusy ? 'Starting Replay…' : 'Start Replay Session'}</span>
                </button>
              )}
            </div>
          </div>

          {runError && modeTab === 'backtest' && (
            <div
              role="alert"
              data-testid="backtest-error-alert"
              className="mt-3 rounded-[8px] border border-danger bg-bg-elevated px-3 py-2 text-xs font-medium text-text-primary"
            >
              {runError}
            </div>
          )}
          {replayError && modeTab === 'replay' && (
            <div
              role="alert"
              data-testid="replay-error-alert"
              className="mt-3 rounded-[8px] border border-danger bg-bg-elevated px-3 py-2 text-xs font-medium text-text-primary"
            >
              {replayError}
            </div>
          )}
        </div>

        {/* ===================================================================== */}
        {/* TAB 1: HISTORICAL BACKTEST RUNNER & ANALYTICS                         */}
        {/* ===================================================================== */}
        {modeTab === 'backtest' && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Saved Runs History Column */}
            <aside
              className="space-y-3 rounded-[14px] border border-border-subtle bg-bg-surface p-4 lg:col-span-4"
              aria-label="Saved backtest runs"
              data-testid="backtest-runs-history"
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-text-primary">Saved Runs</h2>
                <button
                  type="button"
                  onClick={() => {
                    void loadRuns();
                  }}
                  disabled={runsLoading}
                  data-testid="refresh-backtests-btn"
                  className="inline-flex min-h-[36px] items-center gap-1 rounded-[6px] border border-border-subtle bg-bg-elevated px-2.5 py-1 text-xs font-medium text-text-primary hover:bg-bg-overlay"
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Refresh</span>
                </button>
              </div>

              {runsError && (
                <div className="rounded-[8px] border border-warn bg-bg-elevated p-2.5 text-xs text-warn-text">
                  {runsError}
                </div>
              )}

              {runs.length === 0 ? (
                <div
                  className="rounded-[10px] border border-border-subtle bg-bg-elevated p-4 text-xs text-text-secondary"
                  data-testid="backtest-runs-empty"
                >
                  No persisted backtest runs yet. Configure parameters above and click{' '}
                  <strong className="text-text-primary">Run Backtest</strong>.
                </div>
              ) : (
                <ul className="space-y-2" data-testid="backtest-runs-list">
                  {runs.map((run) => {
                    const isSelected = selectedRun?.id === run.id;
                    const pnlNum = Number(run.netPnl);
                    return (
                      <li key={run.id}>
                        <button
                          type="button"
                          onClick={() => {
                            void handleSelectSavedRun(run.id);
                          }}
                          data-testid={`backtest-run-item-${run.id}`}
                          className={`w-full rounded-[10px] border p-3 text-left transition-colors ${
                            isSelected
                              ? 'border-accent bg-bg-overlay'
                              : 'border-border-subtle bg-bg-elevated hover:bg-bg-overlay'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-bold text-text-primary">
                              {run.symbol} · {run.tf}
                            </span>
                            <span
                              className={`tabular-nums text-xs font-bold ${
                                pnlNum >= 0 ? 'text-ok-text' : 'text-bear-text'
                              }`}
                            >
                              {formatSignedCurrency(run.netPnl)} ({run.netPnlPct.toFixed(2)}%)
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-text-secondary">
                            <span>
                              v{run.strategyVersion} · {run.tradeCount} trades · WR{' '}
                              {run.winRate.toFixed(1)}%
                            </span>
                            <span
                              className={
                                run.isMock
                                  ? 'warn-striped-badge rounded px-1.5 py-0.5 text-[10px] font-bold'
                                  : 'rounded border border-ok/40 bg-bg-surface px-1.5 py-0.5 text-[10px] font-semibold text-ok-text'
                              }
                            >
                              {formatProvenanceLabel(run.provenance)}
                            </span>
                          </div>
                          <div className="tabular-nums mt-1.5 flex flex-wrap items-center gap-2 text-[10px] text-text-muted">
                            <span title={`runHash: ${run.runHash}`}>
                              run:{formatShortHash(run.runHash)}
                            </span>
                            <span title={`strategyHash: ${run.strategyHash}`}>
                              strat:{formatShortHash(run.strategyHash)}
                            </span>
                          </div>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </aside>

            {/* Analytics & Trade-by-Trade Log Column */}
            <div className="space-y-4 lg:col-span-8">
              {detailLoading ? (
                <div className="rounded-[14px] border border-border-subtle bg-bg-surface p-6 text-sm text-text-secondary">
                  Loading backtest metrics and trade log…
                </div>
              ) : !selectedRun ? (
                <div
                  className="rounded-[14px] border border-border-subtle bg-bg-surface p-6 text-sm text-text-secondary"
                  data-testid="backtest-detail-empty"
                >
                  Select a saved run or run a new historical backtest to inspect deterministic KPIs,
                  equity curve, grade breakdown, and trade-by-trade log.
                </div>
              ) : (
                <>
                  {/* Run Provenance & Hash Audit Header */}
                  <div
                    className="rounded-[14px] border border-border-subtle bg-bg-surface p-4"
                    data-testid="backtest-run-summary-header"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-base font-bold text-text-primary">
                          {selectedRun.symbol} ({selectedRun.tf})
                        </span>
                        <span className="rounded-full border border-border-strong bg-bg-elevated px-2.5 py-0.5 text-xs font-semibold text-text-primary">
                          {formatStrategyLabel(
                            selectedRunStrategyDisplay.name,
                            selectedRun.strategyVersion,
                          )}
                        </span>
                        <span
                          className={
                            selectedRun.isMock
                              ? 'warn-striped-badge inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-bold'
                              : 'inline-flex items-center gap-1 rounded border border-ok/40 bg-bg-elevated px-2 py-0.5 text-xs font-semibold text-ok-text'
                          }
                          data-testid="backtest-run-provenance-badge"
                        >
                          {selectedRun.isMock ? (
                            <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                          ) : (
                            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                          )}
                          <span>{formatProvenanceLabel(selectedRun.provenance)}</span>
                        </span>
                      </div>
                      <span className="tabular-nums text-xs text-text-secondary">
                        {selectedRun.equityCurve.length} bars · Engine v{selectedRun.engineVersion}
                      </span>
                    </div>

                    <div className="tabular-nums mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-text-secondary">
                      <span
                        className="inline-flex items-center gap-1"
                        data-testid="backtest-run-hash"
                      >
                        <Hash className="h-3 w-3 text-accent-strong" aria-hidden="true" />
                        runHash: {formatShortHash(selectedRun.runHash)}
                      </span>
                      <span data-testid="backtest-strategy-hash">
                        strategyHash: {formatShortHash(selectedRun.strategyHash)}
                      </span>
                      <span>datasetHash: {formatShortHash(selectedRun.datasetHash)}</span>
                    </div>
                  </div>

                  {/* Summary KPI Cards */}
                  <div
                    className="grid grid-cols-2 gap-3 sm:grid-cols-3"
                    data-testid="backtest-kpi-grid"
                  >
                    <div className="rounded-[12px] border border-border-subtle bg-bg-surface p-3.5">
                      <div className="text-xs text-text-secondary">Total Trades</div>
                      <div
                        className="tabular-nums mt-1 text-lg font-bold text-text-primary"
                        data-testid="kpi-total-trades"
                      >
                        {selectedRun.metrics.tradeCount}
                      </div>
                      <div className="tabular-nums text-[11px] text-text-secondary">
                        {selectedRun.metrics.winCount}W / {selectedRun.metrics.lossCount}L
                      </div>
                    </div>

                    <div className="rounded-[12px] border border-border-subtle bg-bg-surface p-3.5">
                      <div className="text-xs text-text-secondary">Win Rate</div>
                      <div
                        className="tabular-nums mt-1 text-lg font-bold text-text-primary"
                        data-testid="kpi-win-rate"
                      >
                        {selectedRun.metrics.winRate.toFixed(1)}%
                      </div>
                      <div className="tabular-nums text-[11px] text-text-secondary">
                        Avg R: {selectedRun.metrics.avgRealizedRr.toFixed(2)}R
                      </div>
                    </div>

                    <div className="rounded-[12px] border border-border-subtle bg-bg-surface p-3.5">
                      <div className="text-xs text-text-secondary">Profit Factor</div>
                      <div
                        className="tabular-nums mt-1 text-lg font-bold text-text-primary"
                        data-testid="kpi-profit-factor"
                      >
                        {selectedRun.metrics.profitFactor.toFixed(2)}
                      </div>
                      <div className="tabular-nums text-[11px] text-text-secondary">
                        Fees ${selectedRun.metrics.totalFees} · Slip $
                        {selectedRun.metrics.totalSlippage}
                      </div>
                    </div>

                    <div className="rounded-[12px] border border-border-subtle bg-bg-surface p-3.5">
                      <div className="text-xs text-text-secondary">Expectancy</div>
                      <div
                        className={`tabular-nums mt-1 text-lg font-bold ${
                          Number(selectedRun.metrics.expectancy) >= 0
                            ? 'text-ok-text'
                            : 'text-bear-text'
                        }`}
                        data-testid="kpi-expectancy"
                      >
                        {formatSignedCurrency(selectedRun.metrics.expectancy)}
                      </div>
                      <div className="tabular-nums text-[11px] text-text-secondary">
                        Avg Win ${selectedRun.metrics.avgWin} / Loss ${selectedRun.metrics.avgLoss}
                      </div>
                    </div>

                    <div className="rounded-[12px] border border-border-subtle bg-bg-surface p-3.5">
                      <div className="text-xs text-text-secondary">Net PnL &amp; Net R</div>
                      <div
                        className={`tabular-nums mt-1 text-lg font-bold ${
                          Number(selectedRun.metrics.netPnl) >= 0
                            ? 'text-ok-text'
                            : 'text-bear-text'
                        }`}
                        data-testid="kpi-net-pnl"
                      >
                        {formatSignedCurrency(selectedRun.metrics.netPnl)}
                      </div>
                      <div className="tabular-nums text-[11px] text-text-secondary">
                        {selectedRun.metrics.netPnlPct.toFixed(2)}% ·{' '}
                        {selectedRun.metrics.netR.toFixed(2)}R
                      </div>
                    </div>

                    <div className="rounded-[12px] border border-border-subtle bg-bg-surface p-3.5">
                      <div className="text-xs text-text-secondary">Max Drawdown</div>
                      <div
                        className="tabular-nums mt-1 text-lg font-bold text-bear-text"
                        data-testid="kpi-max-drawdown"
                      >
                        -{selectedRun.metrics.maxDrawdownPct.toFixed(2)}%
                      </div>
                      <div className="tabular-nums text-[11px] text-text-secondary">
                        -${selectedRun.metrics.maxDrawdownAbs} abs
                      </div>
                    </div>
                  </div>

                  {/* Grade Breakdown (`A+`, `A`, `B`) */}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    {(['A+', 'A', 'B'] as const).map((gradeKey) => {
                      const bucket = selectedRun.metrics.gradeBreakdown[gradeKey];
                      return (
                        <div
                          key={gradeKey}
                          className="rounded-[10px] border border-border-subtle bg-bg-surface p-3 text-xs"
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-bold text-text-primary">Grade {gradeKey}</span>
                            <span className="tabular-nums text-text-secondary">
                              {bucket.tradeCount} trades
                            </span>
                          </div>
                          <div className="tabular-nums mt-1 flex items-center justify-between">
                            <span
                              className={
                                Number(bucket.netPnl) >= 0 ? 'text-ok-text' : 'text-bear-text'
                              }
                            >
                              {formatSignedCurrency(bucket.netPnl)}
                            </span>
                            <span className="text-text-secondary">
                              WR {bucket.winRate.toFixed(1)}% · PF {bucket.profitFactor.toFixed(2)}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Equity Curve SVG */}
                  <EquityCurveChart
                    points={selectedRun.equityCurve}
                    initialBalance={selectedRun.initialBalance}
                    timezone={uiSettings.timezone}
                    testId="backtest-equity-curve"
                  />

                  {/* Auditable Trade-by-Trade Log */}
                  <div
                    className="rounded-[14px] border border-border-subtle bg-bg-surface p-4"
                    data-testid="backtest-trade-log"
                  >
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-text-primary">
                        Auditable Trade-by-Trade Log ({selectedRun.trades.length})
                      </h3>
                      <span className="text-xs text-text-secondary">
                        Subsequent-bar fills · Conservative SL-first conflict resolution
                      </span>
                    </div>

                    {selectedRun.trades.length === 0 ? (
                      <p className="text-xs text-text-secondary">
                        Zero setups met the configured minimum grade and rule AST gates in this
                        window.
                      </p>
                    ) : (
                      <div
                        className="overflow-x-auto"
                        tabIndex={0}
                        role="region"
                        aria-label="Auditable backtest trade log table"
                      >
                        <table className="w-full min-w-[680px] border-collapse text-left text-xs">
                          <thead>
                            <tr className="border-b border-border-subtle text-text-secondary">
                              <th className="py-2 pr-3 font-semibold">#</th>
                              <th className="py-2 pr-3 font-semibold">Side / Grade</th>
                              <th className="py-2 pr-3 font-semibold">Entry Time</th>
                              <th className="py-2 pr-3 font-semibold">Exit Time</th>
                              <th className="py-2 pr-3 font-semibold">Entry / SL / TP</th>
                              <th className="py-2 pr-3 font-semibold">Exit Reason</th>
                              <th className="py-2 pr-3 text-right font-semibold">PnL</th>
                              <th className="py-2 text-right font-semibold">R-Mult</th>
                            </tr>
                          </thead>
                          <tbody>
                            {selectedRun.trades.map((trade) => {
                              const isSelected = selectedTrade?.id === trade.id;
                              const pnlNum = Number(trade.pnl);
                              return (
                                <tr
                                  key={trade.id}
                                  onClick={() => setSelectedTradeId(trade.id)}
                                  data-testid={`backtest-trade-row-${trade.tradeNumber}`}
                                  className={`cursor-pointer border-b border-border-subtle/60 transition-colors ${
                                    isSelected ? 'bg-bg-overlay' : 'hover:bg-bg-elevated'
                                  }`}
                                >
                                  <td className="tabular-nums py-2 pr-3 font-semibold text-text-primary">
                                    #{trade.tradeNumber}
                                  </td>
                                  <td className="py-2 pr-3">
                                    <span
                                      className={`font-semibold ${
                                        trade.side === 'BUY' ? 'text-ok-text' : 'text-bear-text'
                                      }`}
                                    >
                                      {trade.side === 'BUY' ? 'LONG' : 'SHORT'}
                                    </span>{' '}
                                    <span className="rounded border border-border-strong bg-bg-elevated px-1.5 py-0.5 text-[10px] font-bold text-text-primary">
                                      {trade.grade}
                                    </span>
                                  </td>
                                  <td className="tabular-nums py-2 pr-3 text-text-secondary">
                                    {formatTimestampInTimezone(
                                      trade.entryUtcMs,
                                      uiSettings.timezone,
                                    )}
                                  </td>
                                  <td className="tabular-nums py-2 pr-3 text-text-secondary">
                                    {formatTimestampInTimezone(
                                      trade.exitUtcMs,
                                      uiSettings.timezone,
                                    )}
                                  </td>
                                  <td className="tabular-nums py-2 pr-3 text-text-primary">
                                    {trade.effectiveEntryPrice} / {trade.slPrice} / {trade.tpPrice}
                                  </td>
                                  <td className="py-2 pr-3">
                                    <span className="rounded bg-bg-elevated px-1.5 py-0.5 text-[11px] font-medium text-text-primary">
                                      {trade.exitReason}
                                    </span>
                                  </td>
                                  <td
                                    className={`tabular-nums py-2 pr-3 text-right font-semibold ${
                                      pnlNum >= 0 ? 'text-ok-text' : 'text-bear-text'
                                    }`}
                                  >
                                    {formatSignedCurrency(trade.pnl)}
                                  </td>
                                  <td
                                    className={`tabular-nums py-2 text-right font-semibold ${
                                      trade.realizedRr >= 0 ? 'text-ok-text' : 'text-bear-text'
                                    }`}
                                  >
                                    {trade.realizedRr >= 0 ? '+' : ''}
                                    {trade.realizedRr.toFixed(2)}R
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {selectedTrade && (
                      <div
                        className="mt-3 rounded-[10px] border border-border-subtle bg-bg-elevated p-3 text-xs"
                        data-testid="backtest-trade-evidence"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-text-primary">
                            Trade #{selectedTrade.tradeNumber} Deterministic Evidence (
                            {selectedTrade.evidence.poiKind} · {selectedTrade.evidence.direction})
                          </span>
                          <span className="tabular-nums text-[11px] text-text-secondary">
                            inputHash: {formatShortHash(selectedTrade.evidence.signalInputHash)} ·
                            Planned R:R {selectedTrade.evidence.plannedRrRatio.toFixed(2)}
                          </span>
                        </div>
                        <p className="mt-1 text-text-secondary">
                          {selectedTrade.evidence.rootReason} — Invalidation:{' '}
                          <span className="tabular-nums text-text-primary">
                            {selectedTrade.evidence.invalidationPrice}
                          </span>{' '}
                          ({selectedTrade.evidence.invalidationRule})
                        </p>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* ===================================================================== */}
        {/* TAB 2: BAR-BY-BAR REPLAY MODE                                         */}
        {/* ===================================================================== */}
        {modeTab === 'replay' && (
          <div className="space-y-4" data-testid="replay-workspace">
            {!replaySession || !currentReplaySnap ? (
              <div
                className="rounded-[14px] border border-border-subtle bg-bg-surface p-6 text-center"
                data-testid="replay-empty-state"
              >
                <Layers className="mx-auto h-8 w-8 text-accent-strong" aria-hidden="true" />
                <h2 className="mt-2 text-base font-semibold text-text-primary">
                  Deterministic Bar-by-Bar Replay
                </h2>
                <p className="mx-auto mt-1 max-w-xl text-xs text-text-secondary">
                  Step candle-by-candle through historical bars using the identical{' '}
                  <code>onCandleClosed</code> pipeline bound to an isolated replay account (
                  <code>is_replay = 1</code>). Zero future bars or unconfirmed HTF swings are ever
                  visible.
                </p>
                <div className="mt-4">
                  <button
                    type="button"
                    onClick={() => {
                      void handleStartReplay();
                    }}
                    disabled={replayBusy}
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-[8px] bg-accent-strong px-4 py-2 text-sm font-semibold text-accent-on-fill hover:opacity-90"
                  >
                    <Play className="h-4 w-4" aria-hidden="true" />
                    <span>Start Replay Session</span>
                  </button>
                </div>
              </div>
            ) : (
              <>
                {/* Replay Controls Bar */}
                <div
                  className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-border-subtle bg-bg-surface p-3.5"
                  data-testid="replay-controls-bar"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleStepBack}
                      disabled={replayViewIndex <= 0 || replayBusy}
                      data-testid="replay-step-back-btn"
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] border border-border-strong bg-bg-elevated px-3 py-2 text-xs font-semibold text-text-primary hover:bg-bg-overlay disabled:opacity-50"
                    >
                      <SkipBack className="h-4 w-4" aria-hidden="true" />
                      <span>Step Back</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        void handleStepForward();
                      }}
                      disabled={
                        replayBusy ||
                        (replayViewIndex >= replaySnapshots.length - 1 &&
                          (replaySession.status === 'COMPLETED' || currentReplaySnap.completed))
                      }
                      data-testid="replay-step-forward-btn"
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] bg-accent-strong px-3.5 py-2 text-xs font-semibold text-accent-on-fill hover:opacity-90 disabled:opacity-50"
                    >
                      <StepForward className="h-4 w-4" aria-hidden="true" />
                      <span>Step Forward</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        void handleJumpToNextTrade();
                      }}
                      disabled={
                        replayBusy ||
                        (replayViewIndex >= replaySnapshots.length - 1 &&
                          (replaySession.status === 'COMPLETED' || currentReplaySnap.completed))
                      }
                      data-testid="replay-next-trade-btn"
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] border border-border-strong bg-bg-elevated px-3 py-2 text-xs font-semibold text-text-primary hover:bg-bg-overlay disabled:opacity-50"
                    >
                      <SkipForward className="h-4 w-4" aria-hidden="true" />
                      <span>Jump to Next Trade</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setReplayPlaying((prev) => !prev)}
                      disabled={
                        replayViewIndex >= replaySnapshots.length - 1 &&
                        (replaySession.status === 'COMPLETED' || currentReplaySnap.completed)
                      }
                      data-testid="replay-play-pause-btn"
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] border border-border-strong bg-bg-elevated px-3 py-2 text-xs font-semibold text-text-primary hover:bg-bg-overlay disabled:opacity-50"
                    >
                      {replayPlaying ? (
                        <>
                          <Pause className="h-4 w-4" aria-hidden="true" />
                          <span>Pause</span>
                        </>
                      ) : (
                        <>
                          <Play className="h-4 w-4" aria-hidden="true" />
                          <span>Play</span>
                        </>
                      )}
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span
                      className="tabular-nums rounded border border-border-strong bg-bg-elevated px-2.5 py-1 font-semibold text-text-primary"
                      data-testid="replay-bar-counter"
                    >
                      Bar {currentReplaySnap.barIndex + 1} / {currentReplaySnap.totalBars}
                    </span>
                    <span
                      className="tabular-nums rounded border border-border-subtle bg-bg-elevated px-2.5 py-1 text-text-secondary"
                      data-testid="replay-bar-timestamp"
                    >
                      {formatTimestampInTimezone(
                        currentReplaySnap.candle.closeTimeUtcMs,
                        uiSettings.timezone,
                      )}
                    </span>
                    <span className="inline-flex items-center gap-1 rounded border border-ok/40 bg-bg-elevated px-2 py-1 text-[11px] font-semibold text-ok-text">
                      <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>NO LOOKAHEAD</span>
                    </span>
                  </div>
                </div>

                {/* Current Bar OHLCV + Confirmed SMC Readout */}
                <div
                  className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-border-subtle bg-bg-surface px-4 py-2.5 text-xs"
                  data-testid="replay-bar-readout"
                >
                  <div className="tabular-nums flex flex-wrap items-center gap-3">
                    <span className="font-bold text-text-primary">
                      {replaySession.symbol} · {replaySession.tf}
                    </span>
                    <span>O: {currentReplaySnap.candle.open}</span>
                    <span>H: {currentReplaySnap.candle.high}</span>
                    <span>L: {currentReplaySnap.candle.low}</span>
                    <span className="font-semibold text-text-primary">
                      C: {currentReplaySnap.candle.close}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-text-secondary">
                    <span>
                      LTF Bias:{' '}
                      <strong className="text-text-primary">{currentReplaySnap.ltfBias}</strong>
                    </span>
                    <span>
                      HTF 4h:{' '}
                      <strong className="text-text-primary">
                        {currentReplaySnap.htfBias.byTimeframe['4h']}
                      </strong>
                    </span>
                    <span data-testid="replay-confirmed-overlays-count">
                      Confirmed SMC Overlays: {replayVisibleOverlays.length}
                    </span>
                  </div>
                </div>

                {/* Replay Chart Canvas + Equity Progression */}
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                  <div className="flex min-h-[340px] flex-col overflow-hidden rounded-[14px] border border-border-subtle bg-bg-surface lg:col-span-8">
                    <ChartCanvas
                      symbol={replaySession.symbol}
                      tf={replaySession.tf}
                      candles={replayVisibleCandles}
                      provenance={replayProvenance}
                      overlays={replayVisibleOverlays}
                      theme={uiSettings.theme}
                      colorBlindMode={uiSettings.colorBlindMode}
                      timezone={uiSettings.timezone}
                      showVolume={false}
                      loading={false}
                      error={null}
                      onRetry={() => {
                        void handleStartReplay();
                      }}
                    />
                  </div>

                  {/* Replay Account State & Fills */}
                  <div className="space-y-3 lg:col-span-4">
                    <div
                      className="rounded-[14px] border border-border-subtle bg-bg-surface p-4"
                      data-testid="replay-account-card"
                    >
                      <div className="flex items-center justify-between">
                        <h3 className="text-sm font-semibold text-text-primary">
                          Replay Paper Account
                        </h3>
                        <span className="rounded bg-bg-elevated px-2 py-0.5 text-[10px] font-bold text-text-primary">
                          PAPER / SIMULATED
                        </span>
                      </div>

                      <div className="mt-3 grid grid-cols-2 gap-2.5 text-xs">
                        <div className="rounded-[8px] border border-border-subtle bg-bg-elevated p-2.5">
                          <div className="text-text-secondary">Balance</div>
                          <div className="tabular-nums mt-0.5 font-bold text-text-primary">
                            ${currentReplaySnap.paperAccount.currentBalance}
                          </div>
                        </div>
                        <div className="rounded-[8px] border border-border-subtle bg-bg-elevated p-2.5">
                          <div className="text-text-secondary">Equity</div>
                          <div
                            className="tabular-nums mt-0.5 font-bold text-text-primary"
                            data-testid="replay-equity-value"
                          >
                            ${currentReplaySnap.paperAccount.equity}
                          </div>
                        </div>
                        <div className="rounded-[8px] border border-border-subtle bg-bg-elevated p-2.5">
                          <div className="text-text-secondary">Realized PnL</div>
                          <div
                            className={`tabular-nums mt-0.5 font-bold ${
                              Number(currentReplaySnap.paperAccount.realizedPnl) >= 0
                                ? 'text-ok-text'
                                : 'text-bear-text'
                            }`}
                          >
                            {formatSignedCurrency(currentReplaySnap.paperAccount.realizedPnl)}
                          </div>
                        </div>
                        <div className="rounded-[8px] border border-border-subtle bg-bg-elevated p-2.5">
                          <div className="text-text-secondary">Open / Pending</div>
                          <div className="tabular-nums mt-0.5 font-bold text-text-primary">
                            {currentReplaySnap.openPositions.length} /{' '}
                            {currentReplaySnap.openOrders.length}
                          </div>
                        </div>
                      </div>

                      <div className="tabular-nums mt-2 text-[10px] text-text-muted">
                        inputHash: {formatShortHash(currentReplaySnap.inputHash)} · runHash:{' '}
                        {formatShortHash(currentReplaySnap.runHash)}
                      </div>
                    </div>

                    <EquityCurveChart
                      points={replayEquityPoints}
                      initialBalance={currentReplaySnap.paperAccount.initialBalance}
                      timezone={uiSettings.timezone}
                      height={160}
                      testId="replay-equity-curve"
                    />

                    {/* Active Positions / Fills on Bar */}
                    <div className="rounded-[14px] border border-border-subtle bg-bg-surface p-3.5 text-xs">
                      <div className="flex items-center gap-1.5 font-semibold text-text-primary">
                        <Activity className="h-3.5 w-3.5 text-accent-strong" aria-hidden="true" />
                        <span>Bar Activity</span>
                      </div>
                      <div className="mt-2 space-y-1.5 text-text-secondary">
                        <div>
                          Matched Setups:{' '}
                          <strong className="text-text-primary">
                            {currentReplaySnap.matchedSetups.filter((s) => s.matched).length}
                          </strong>
                        </div>
                        <div>
                          Fills This Bar:{' '}
                          <strong className="text-text-primary">
                            {currentReplaySnap.fillsDelta.length}
                          </strong>
                        </div>
                        {currentReplaySnap.openPositions.map((pos) => (
                          <div
                            key={pos.id}
                            className="tabular-nums rounded border border-border-subtle bg-bg-elevated p-2"
                          >
                            <div className="flex justify-between font-semibold text-text-primary">
                              <span>
                                {pos.symbol} {pos.side} ({pos.qty})
                              </span>
                              <span
                                className={
                                  Number(pos.unrealizedPnl) >= 0 ? 'text-ok-text' : 'text-bear-text'
                                }
                              >
                                {formatSignedCurrency(pos.unrealizedPnl)}
                              </span>
                            </div>
                            <div className="text-[11px] text-text-secondary">
                              Entry {pos.avgEntryPrice} · SL {pos.slPrice} · TP {pos.tpPrice}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
