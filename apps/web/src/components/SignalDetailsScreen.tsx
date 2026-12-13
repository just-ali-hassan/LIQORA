import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  CandlestickChart,
  CheckCircle2,
  Moon,
  RefreshCw,
} from 'lucide-react';
import {
  FEATURE_FLAGS,
  type SetupGrade,
  type SignalRecord,
  type Timeframe,
} from '@liqora/contracts';
import { fetchSignalById } from '../lib/api.js';
import { formatProvenanceLabel } from '../lib/provenance.js';
import { formatStrategyLabel } from '../lib/strategy-ast.js';
import { formatTimestampInTimezone } from '../lib/timezone.js';
import { useAppState } from '../state/AppStateContext.js';
import {
  AiNarrativeSection,
  CaveatFooter,
  DirectionChip,
  GradeBadge,
  MtfAlignmentStrip,
  RuleChecklistList,
  StaleAnalysisBanner,
  TradePlanCard,
  formatAiProviderBadgeLabel,
  formatGradeDisplay,
  resolveEffectiveAiResult,
} from './SignalPresentation.js';

const SYMBOLS = ['ALL', 'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XAUUSD', 'EURUSD', 'NAS100'] as const;
const TIMEFRAMES: readonly ('ALL' | Timeframe)[] = ['ALL', '15m', '1h', '4h', '1D'];
const GRADES: readonly ('ALL' | SetupGrade)[] = ['ALL', 'A+', 'A', 'B', 'SKIP'];

export function SignalDetailsScreen() {
  const {
    signals,
    signalsProvenance,
    signalsLoading,
    signalsError,
    selectedSignalId,
    setSelectedSignalId,
    refreshSignals,
    analyzeSymbolTimeframe,
    openSignalOnChart,
    activeSymbol,
    activeTimeframe,
    activeFeedProvenance,
    uiSettings,
    setScreen,
    activeStrategy,
    resolveStrategyDisplay,
    systemStatus,
    aiExplanationsBySignalId,
    aiExplanationLoadingIds,
    aiExplanationErrors,
    requestSignalExplanation,
  } = useAppState();

  const [symbolFilter, setSymbolFilter] = useState<string>('ALL');
  const [tfFilter, setTfFilter] = useState<'ALL' | Timeframe>('ALL');
  const [gradeFilter, setGradeFilter] = useState<'ALL' | SetupGrade>('ALL');
  const [includeSkip, setIncludeSkip] = useState<boolean>(true);
  const [detailRecord, setDetailRecord] = useState<SignalRecord | null>(null);

  const filteredSignals = useMemo(() => {
    return signals.filter((sig) => {
      if (symbolFilter !== 'ALL' && sig.symbol !== symbolFilter) {
        return false;
      }
      if (tfFilter !== 'ALL' && sig.tf !== tfFilter) {
        return false;
      }
      if (gradeFilter !== 'ALL' && sig.grade !== gradeFilter) {
        return false;
      }
      if (!includeSkip && sig.grade === 'SKIP') {
        return false;
      }
      return true;
    });
  }, [gradeFilter, includeSkip, signals, symbolFilter, tfFilter]);

  const activeSelection = useMemo(() => {
    if (selectedSignalId) {
      const match = filteredSignals.find((s) => s.id === selectedSignalId);
      if (match) {
        return match;
      }
    }
    return filteredSignals[0] ?? null;
  }, [filteredSignals, selectedSignalId]);

  useEffect(() => {
    if (!activeSelection) {
      setDetailRecord(null);
      return;
    }
    setDetailRecord(activeSelection);
    let cancelled = false;
    void fetchSignalById(activeSelection.id)
      .then((fresh) => {
        if (!cancelled) {
          setDetailRecord(fresh);
        }
      })
      .catch(() => {
        // Retain list record if detail fetch is unavailable or mocked
      });
    return () => {
      cancelled = true;
    };
  }, [activeSelection]);

  const inspectedSignal = detailRecord ?? activeSelection;

  useEffect(() => {
    if (inspectedSignal) {
      void requestSignalExplanation(inspectedSignal.id, { silent: true });
    }
  }, [inspectedSignal, requestSignalExplanation]);

  const effectiveAiResult = resolveEffectiveAiResult(
    inspectedSignal,
    inspectedSignal ? (aiExplanationsBySignalId[inspectedSignal.id] ?? null) : null,
  );
  const headerAiLabel = formatAiProviderBadgeLabel(
    effectiveAiResult?.provider ?? inspectedSignal?.aiProvider ?? 'deterministic-only',
  );
  const inspectedStrategyDisplay = resolveStrategyDisplay(inspectedSignal?.strategyVersionId);
  const activeStrategyLabel = formatStrategyLabel(
    activeStrategy?.name ?? 'SMC-ICT Baseline',
    activeStrategy?.activeVersion?.versionNumber ?? 1,
  );

  const hasAnyStale =
    signalsProvenance?.feedState === 'STALE' ||
    inspectedSignal?.provenance.feedState === 'STALE' ||
    activeFeedProvenance.feedState === 'STALE' ||
    Object.values(systemStatus?.feeds ?? {}).some((f) => f.feedState === 'STALE');

  const handleRefresh = () => {
    void refreshSignals({
      ...(symbolFilter !== 'ALL' ? { symbol: symbolFilter } : {}),
      ...(tfFilter !== 'ALL' ? { tf: tfFilter } : {}),
      ...(gradeFilter !== 'ALL' ? { grade: gradeFilter } : {}),
      includeSkip,
    });
  };

  return (
    <section
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-bg-base"
      aria-labelledby="signals-heading"
      data-testid="signal-details-screen"
    >
      <div className="flex-1 overflow-y-auto p-4 md:p-6">
        <div className="mx-auto max-w-6xl space-y-4">
          {/* Header */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <Activity className="h-5 w-5 text-accent" aria-hidden="true" />
                <h1 id="signals-heading" className="text-xl font-semibold text-text-primary">
                  Signal Details
                </h1>
                <span
                  className="rounded-full border border-border-strong bg-bg-surface px-2.5 py-0.5 text-[11px] font-semibold text-accent-strong"
                  data-testid="signals-phase-badge"
                >
                  {FEATURE_FLAGS.DETERMINISTIC_SMC_ENGINE.plannedLabel}
                </span>
                <span
                  className="rounded border border-border-strong bg-bg-surface px-2 py-0.5 text-[11px] font-semibold text-text-primary"
                  data-testid="signals-header-ai-badge"
                >
                  {headerAiLabel}
                </span>
                <span
                  className="rounded border border-ok/40 bg-bg-surface px-2 py-0.5 text-[11px] font-semibold text-ok-text"
                  data-testid="signals-active-strategy-badge"
                >
                  Active Strategy: {activeStrategyLabel}
                </span>
              </div>
              <p className="mt-1 text-xs text-text-secondary">
                Auditable SMC/ICT deterministic setup grades, multi-timeframe alignment, rule
                checklists, and invalidation plans.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  void analyzeSymbolTimeframe(activeSymbol, activeTimeframe);
                }}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] border border-border-strong bg-bg-elevated px-3 text-xs font-semibold text-text-primary hover:bg-bg-overlay md:min-h-[36px]"
                data-testid="signals-analyze-active-btn"
              >
                <Activity className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                <span>
                  Analyze {activeSymbol} ({activeTimeframe})
                </span>
              </button>

              <button
                type="button"
                onClick={handleRefresh}
                disabled={signalsLoading}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] border border-border-strong bg-bg-elevated px-3 text-xs font-semibold text-text-primary hover:bg-bg-overlay disabled:opacity-60 md:min-h-[36px]"
                data-testid="signals-refresh-btn"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${signalsLoading ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>Refresh</span>
              </button>
            </div>
          </div>

          {/* STALE Feed Warning Banner */}
          {hasAnyStale && (
            <StaleAnalysisBanner label="STALE feed detected — new signal persistence is paused until market data recovers." />
          )}

          {/* Error Banner */}
          {signalsError && (
            <div
              role="alert"
              className="rounded-[8px] border border-bear bg-bg-surface px-3 py-2 text-xs text-bear-text"
            >
              {signalsError}
            </div>
          )}

          {/* Filter Bar */}
          <div
            className="flex flex-wrap items-center gap-2 rounded-[10px] border border-border-subtle bg-bg-surface p-3"
            data-testid="signals-filter-bar"
          >
            <div className="flex items-center gap-1.5">
              <label
                htmlFor="sig-filter-symbol"
                className="text-xs font-medium text-text-secondary"
              >
                Symbol
              </label>
              <select
                id="sig-filter-symbol"
                value={symbolFilter}
                onChange={(e) => setSymbolFilter(e.target.value)}
                data-testid="signals-filter-symbol"
                className="min-h-[36px] rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
              >
                {SYMBOLS.map((sym) => (
                  <option key={sym} value={sym}>
                    {sym}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-1.5">
              <label htmlFor="sig-filter-tf" className="text-xs font-medium text-text-secondary">
                TF
              </label>
              <select
                id="sig-filter-tf"
                value={tfFilter}
                onChange={(e) => setTfFilter(e.target.value as 'ALL' | Timeframe)}
                data-testid="signals-filter-tf"
                className="min-h-[36px] rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
              >
                {TIMEFRAMES.map((tf) => (
                  <option key={tf} value={tf}>
                    {tf}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-1.5">
              <label htmlFor="sig-filter-grade" className="text-xs font-medium text-text-secondary">
                Grade
              </label>
              <select
                id="sig-filter-grade"
                value={gradeFilter}
                onChange={(e) => setGradeFilter(e.target.value as 'ALL' | SetupGrade)}
                data-testid="signals-filter-grade"
                className="min-h-[36px] rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
              >
                {GRADES.map((g) => (
                  <option key={g} value={g}>
                    {g === 'SKIP' ? 'Skip' : g}
                  </option>
                ))}
              </select>
            </div>

            <label className="ml-auto inline-flex min-h-[36px] cursor-pointer items-center gap-2 text-xs text-text-primary">
              <input
                type="checkbox"
                checked={includeSkip}
                onChange={(e) => setIncludeSkip(e.target.checked)}
                data-testid="signals-include-skip-toggle"
                className="h-4 w-4 accent-accent"
              />
              <span>Include Skip grades</span>
            </label>
          </div>

          {/* Empty State */}
          {filteredSignals.length === 0 ? (
            <div
              className="rounded-[12px] border border-border-subtle bg-bg-surface p-6 text-center"
              data-testid="signals-empty-state"
            >
              <p className="text-sm font-semibold text-text-primary">
                No deterministic setups match the current filter.
              </p>
              <p className="mt-1 text-xs text-text-secondary">
                Analyze a symbol on the Chart Workspace or adjust symbol/timeframe/grade filters.
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void analyzeSymbolTimeframe(activeSymbol, activeTimeframe);
                  }}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] border border-border-strong bg-bg-elevated px-4 text-xs font-semibold text-text-primary hover:bg-bg-overlay"
                >
                  <Activity className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                  <span>Analyze {activeSymbol}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setScreen('chart')}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] bg-accent-strong px-4 text-xs font-semibold text-accent-on-fill hover:opacity-90"
                >
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Back to Chart</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="grid gap-4 lg:grid-cols-[360px_minmax(0,1fr)]">
              {/* Left: Active & Recent Graded Setups List */}
              <div
                className="space-y-2 rounded-[12px] border border-border-subtle bg-bg-surface p-3"
                data-testid="signals-list"
              >
                <div className="flex items-center justify-between px-1 pb-1">
                  <h2 className="text-xs font-semibold tracking-wider text-text-secondary uppercase">
                    Graded Setups ({filteredSignals.length})
                  </h2>
                </div>

                <ul className="max-h-[560px] space-y-2 overflow-y-auto pr-0.5">
                  {filteredSignals.map((sig) => {
                    const isSelected = inspectedSignal?.id === sig.id;
                    const provLabel = formatProvenanceLabel(sig.provenance);
                    return (
                      <li key={sig.id}>
                        <button
                          type="button"
                          onClick={() => setSelectedSignalId(sig.id)}
                          aria-pressed={isSelected}
                          data-testid={`signal-list-item-${sig.id}`}
                          className={`w-full rounded-[10px] border p-3 text-left ${
                            isSelected
                              ? 'border-accent bg-bg-overlay'
                              : 'border-border-subtle bg-bg-elevated hover:bg-bg-overlay/60'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            <div className="flex items-center gap-1.5">
                              <span className="text-sm font-bold text-text-primary">
                                {sig.symbol}
                              </span>
                              <span className="tabular-nums rounded border border-border-strong bg-bg-base px-1.5 py-0.5 text-[10px] font-semibold text-text-primary">
                                {sig.tf}
                              </span>
                              <DirectionChip direction={sig.direction} />
                            </div>
                            <GradeBadge grade={sig.grade} />
                          </div>

                          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                            <span className="tabular-nums font-semibold text-text-primary">
                              R:R {sig.rrRatio.toFixed(2)} · {sig.evidence.passedRulesCount}/6 rules
                            </span>
                            <span className="rounded border border-border-subtle bg-bg-base px-1.5 py-0.5 text-[10px] font-medium text-text-secondary">
                              {sig.evidence.status}
                            </span>
                          </div>

                          <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5 text-[10px]">
                            {sig.provenance.isMock ? (
                              <span className="warn-striped-badge inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 font-bold">
                                <AlertTriangle className="h-2.5 w-2.5" aria-hidden="true" />
                                <span>{provLabel}</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-sm border border-ok/40 bg-bg-base px-1.5 py-0.5 font-bold text-ok-text">
                                <CheckCircle2 className="h-2.5 w-2.5" aria-hidden="true" />
                                <span>{provLabel}</span>
                              </span>
                            )}
                            {sig.provenance.feedState === 'STALE' && (
                              <span className="warn-striped-badge rounded-sm px-1.5 py-0.5 font-bold">
                                STALE
                              </span>
                            )}
                            {sig.provenance.feedState === 'MARKET_CLOSED' && (
                              <span className="inline-flex items-center gap-1 rounded-sm border border-border-strong bg-bg-base px-1.5 py-0.5 font-medium text-neutral-text">
                                <Moon className="h-2.5 w-2.5" aria-hidden="true" />
                                <span>CLOSED</span>
                              </span>
                            )}
                            <span className="tabular-nums ml-auto text-text-secondary">
                              {formatTimestampInTimezone(
                                sig.evidence.confirmedAtUtc,
                                uiSettings.timezone,
                              )}
                            </span>
                          </div>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>

              {/* Right: Detailed Setup Inspection */}
              {inspectedSignal && (
                <div
                  className="space-y-4 rounded-[12px] border border-border-subtle bg-bg-surface p-4"
                  data-testid="signal-detail-panel"
                >
                  {/* Detail Header */}
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border-subtle pb-3">
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-lg font-bold text-text-primary">
                          {inspectedSignal.symbol}
                        </span>
                        <span className="tabular-nums rounded border border-border-strong bg-bg-elevated px-2 py-0.5 text-xs font-semibold text-text-primary">
                          {inspectedSignal.tf}
                        </span>
                        <DirectionChip direction={inspectedSignal.direction} />
                        <GradeBadge
                          grade={inspectedSignal.grade}
                          testId="signal-detail-grade-badge"
                        />
                        {inspectedSignal.provenance.isMock ? (
                          <span
                            className="warn-striped-badge inline-flex items-center gap-1 rounded-sm px-2 py-0.5 text-[11px] font-bold"
                            data-testid="signal-detail-source-badge"
                          >
                            <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                            <span>{formatProvenanceLabel(inspectedSignal.provenance)}</span>
                          </span>
                        ) : (
                          <span
                            className="inline-flex items-center gap-1 rounded-sm border border-ok/40 bg-bg-elevated px-2 py-0.5 text-[11px] font-bold text-ok-text"
                            data-testid="signal-detail-source-badge"
                          >
                            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                            <span>{formatProvenanceLabel(inspectedSignal.provenance)}</span>
                          </span>
                        )}
                      </div>

                      <div className="tabular-nums flex flex-wrap items-center gap-3 text-[11px] text-text-secondary">
                        <span
                          data-testid="signal-detail-strategy-badge"
                          className="rounded border border-border-strong bg-bg-elevated px-2 py-0.5 font-semibold text-text-primary"
                        >
                          Strategy:{' '}
                          {formatStrategyLabel(
                            inspectedStrategyDisplay.name,
                            inspectedStrategyDisplay.versionNumber,
                          )}
                        </span>
                        <span>
                          Confirmed:{' '}
                          {formatTimestampInTimezone(
                            inspectedSignal.evidence.confirmedAtUtc,
                            uiSettings.timezone,
                          )}
                        </span>
                        <span>Status: {inspectedSignal.evidence.status}</span>
                        <span>POI: {inspectedSignal.evidence.poiKind}</span>
                        {inspectedSignal.evidence.activeKillzones.length > 0 && (
                          <span>KZ: {inspectedSignal.evidence.activeKillzones.join(', ')}</span>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => openSignalOnChart(inspectedSignal)}
                      data-testid="open-signal-on-chart-btn"
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] bg-accent-strong px-3.5 text-xs font-semibold text-accent-on-fill hover:opacity-90 md:min-h-[36px]"
                    >
                      <CandlestickChart className="h-4 w-4" aria-hidden="true" />
                      <span>Open in Chart Workspace</span>
                    </button>
                  </div>

                  {/* MTF Confluence Breakdown */}
                  <div className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3">
                    <MtfAlignmentStrip
                      confluence={inspectedSignal.evidence.mtfConfluence}
                      ltfLabel={inspectedSignal.tf}
                    />
                  </div>

                  {/* Auditable 6-Rule Checklist */}
                  <div className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-xs font-semibold tracking-wider text-text-secondary uppercase">
                        Auditable Rule Checklist
                      </h3>
                      <span className="tabular-nums text-xs font-semibold text-text-primary">
                        {inspectedSignal.evidence.passedRulesCount} of 6 rules confirmed · Grade{' '}
                        {formatGradeDisplay(inspectedSignal.grade)}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-text-secondary">
                      Deterministic rule grade — not a probability of profit.
                    </p>
                    <RuleChecklistList
                      checklist={inspectedSignal.evidence.checklist}
                      confirmedAtUtc={inspectedSignal.evidence.confirmedAtUtc}
                      timezone={uiSettings.timezone}
                      showTimestamps
                    />
                  </div>

                  {inspectedSignal.evidence.strategyAstTrace && (
                    <div
                      data-testid="signal-detail-ast-trace"
                      className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-xs font-semibold tracking-wider text-text-secondary uppercase">
                          Rule AST Evaluation Trace
                        </h3>
                        <span className="tabular-nums text-[11px] text-text-secondary">
                          hash {inspectedSignal.evidence.strategyAstTrace.strategyHash.slice(0, 12)}
                        </span>
                      </div>
                      <p className="mt-1.5 text-xs text-text-primary">
                        Entry Gate (
                        {inspectedSignal.evidence.strategyAstTrace.rootPassed ? 'PASS' : 'FAIL'}):{' '}
                        {inspectedSignal.evidence.strategyAstTrace.rootReason}
                      </p>
                      {inspectedSignal.evidence.strategyAstTrace.confluenceResults.length > 0 && (
                        <ul className="mt-2 space-y-1 text-xs">
                          {inspectedSignal.evidence.strategyAstTrace.confluenceResults.map((cr) => (
                            <li
                              key={cr.key}
                              className="flex flex-wrap items-center justify-between gap-2 rounded bg-bg-base px-2.5 py-1.5"
                            >
                              <span className="font-medium text-text-primary">{cr.label}</span>
                              <span
                                className={`tabular-nums font-semibold ${
                                  cr.passed ? 'text-ok-text' : 'text-bear-text'
                                }`}
                              >
                                {cr.passed ? 'Confirmed' : 'Not met'} — {cr.reason}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}

                  {/* Trade Plan & Invalidation */}
                  <TradePlanCard
                    entryPrice={inspectedSignal.entryPrice}
                    slPrice={inspectedSignal.slPrice}
                    tp1Price={inspectedSignal.tp1Price}
                    tp2Price={inspectedSignal.tp2Price}
                    rrRatio={inspectedSignal.rrRatio}
                    invalidationPrice={inspectedSignal.invalidationPrice}
                    invalidationRule={inspectedSignal.evidence.invalidationRule}
                  />

                  {/* Honest AI Explanation Section (`GEMINI` / `OLLAMA LOCAL` / `DETERMINISTIC ONLY`) */}
                  <AiNarrativeSection
                    signal={inspectedSignal}
                    result={
                      inspectedSignal
                        ? (aiExplanationsBySignalId[inspectedSignal.id] ?? null)
                        : null
                    }
                    loading={
                      inspectedSignal ? Boolean(aiExplanationLoadingIds[inspectedSignal.id]) : false
                    }
                    error={
                      inspectedSignal ? (aiExplanationErrors[inspectedSignal.id] ?? null) : null
                    }
                    aiStatus={systemStatus?.watchdog.aiStatus}
                    timezone={uiSettings.timezone}
                    onExplain={(forceRefresh) => {
                      if (inspectedSignal) {
                        void requestSignalExplanation(inspectedSignal.id, { forceRefresh });
                      }
                    }}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Always-visible Non-Collapsible Caveat Footer */}
      <CaveatFooter testId="signals-caveat-footer" />
    </section>
  );
}
