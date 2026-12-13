import { useEffect, useMemo } from 'react';
import { AlertTriangle, ArrowUpRight, CheckCircle2, Layers } from 'lucide-react';
import { FEATURE_FLAGS } from '@liqora/contracts';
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
} from './SignalPresentation.js';

export interface AnalysisPanelProps {
  readonly compact?: boolean;
}

export function AnalysisPanel({ compact = false }: AnalysisPanelProps) {
  const {
    activeSymbol,
    activeTimeframe,
    activeFeedProvenance,
    analysisSnapshot,
    signals,
    uiSettings,
    candles,
    nowUtcMs,
    setScreen,
    setSelectedSignalId,
    resolveStrategyDisplay,
    systemStatus,
    aiExplanationsBySignalId,
    aiExplanationLoadingIds,
    aiExplanationErrors,
    requestSignalExplanation,
  } = useAppState();

  const displayedSignal = useMemo(() => {
    if (analysisSnapshot?.activeSignal) {
      return analysisSnapshot.activeSignal;
    }
    // If latest evaluation yielded a SKIP setup persisted in signals, surface its checklist honestly
    return signals.find((sig) => sig.symbol === activeSymbol && sig.tf === activeTimeframe) ?? null;
  }, [activeSymbol, activeTimeframe, analysisSnapshot?.activeSignal, signals]);

  useEffect(() => {
    if (displayedSignal) {
      void requestSignalExplanation(displayedSignal.id, { silent: true });
    }
  }, [displayedSignal, requestSignalExplanation]);

  const analyzedAtUtc =
    analysisSnapshot?.evaluationNowUtc ?? candles.at(-1)?.openTimeUtcMs ?? nowUtcMs;
  const analyzedAtLabel = formatTimestampInTimezone(analyzedAtUtc, uiSettings.timezone);
  const aiPlannedLabel = FEATURE_FLAGS.AI_EXPLANATIONS.plannedLabel;
  const isStale = activeFeedProvenance.feedState === 'STALE';

  const direction = displayedSignal ? displayedSignal.direction : 'NO_SETUP';
  const grade = displayedSignal ? displayedSignal.grade : 'SKIP';
  const passedCount = displayedSignal ? displayedSignal.evidence.passedRulesCount : 0;
  const mtfConfluence =
    displayedSignal?.evidence.mtfConfluence ?? analysisSnapshot?.mtfConfluence ?? null;
  const strategyDisplay = resolveStrategyDisplay(
    analysisSnapshot?.strategyVersionId ?? displayedSignal?.strategyVersionId,
  );

  return (
    <aside
      aria-label="Honest AI Analysis panel"
      data-testid="ai-analysis-panel"
      className={`flex h-full flex-col bg-bg-surface ${compact ? '' : 'w-[360px] shrink-0 border-l border-border-subtle'}`}
    >
      <div
        tabIndex={0}
        aria-label="AI analysis details"
        className="flex-1 space-y-3 overflow-y-auto p-3.5"
      >
        {/* 1. Header (`DESIGN.md §9`) */}
        <section className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-sm font-bold text-text-primary">{activeSymbol}</span>
              <span className="tabular-nums rounded border border-border-strong bg-bg-base px-1.5 py-0.5 text-[11px] font-semibold text-text-primary">
                {activeTimeframe}
              </span>
              {activeFeedProvenance.isMock ? (
                <span className="warn-striped-badge inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-[10px] font-bold">
                  <AlertTriangle className="h-2.5 w-2.5" aria-hidden="true" />
                  <span>{formatProvenanceLabel(activeFeedProvenance)}</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-sm border border-ok/40 bg-bg-base px-1.5 py-0.5 text-[10px] font-bold text-ok-text">
                  <CheckCircle2 className="h-2.5 w-2.5" aria-hidden="true" />
                  <span>{formatProvenanceLabel(activeFeedProvenance)}</span>
                </span>
              )}
            </div>

            <span className="inline-flex items-center gap-1 rounded-full border border-border-strong bg-bg-base px-2 py-0.5 text-[10px] font-semibold text-neutral-text">
              <Layers className="h-3 w-3" aria-hidden="true" />
              <span>{aiPlannedLabel}</span>
            </span>
          </div>

          <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-[11px] text-text-secondary">
            <span
              data-testid="analysis-active-strategy"
              className="font-semibold text-text-primary"
            >
              {formatStrategyLabel(strategyDisplay.name, strategyDisplay.versionNumber)}
            </span>
            <span className="tabular-nums">Analyzed at {analyzedAtLabel}</span>
          </div>
          <div
            className={`mt-1.5 text-[11px] font-medium ${
              activeFeedProvenance.isMock ? 'text-warn-text' : 'text-ok-text'
            }`}
          >
            {activeFeedProvenance.isMock
              ? 'MOCK DATA — deterministic SMC analysis on seeded candles'
              : 'BINANCE PUBLIC — deterministic SMC analysis on verified feed'}
          </div>
        </section>

        {isStale && <StaleAnalysisBanner />}

        {/* 2. Setup Direction & Deterministic Grade */}
        <section className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <DirectionChip direction={direction} />
            <div className="flex items-center gap-1.5">
              <span className="rounded border border-border-strong bg-bg-base px-2 py-0.5 text-[10px] font-semibold text-accent-strong">
                DETERMINISTIC
              </span>
              <GradeBadge grade={grade} testId="analysis-panel-grade-badge" />
            </div>
          </div>
          <p className="mt-2 text-[11px] text-text-secondary">
            Deterministic rule grade — not a probability of profit.
          </p>

          {mtfConfluence && (
            <div className="mt-3 border-t border-border-subtle pt-2.5">
              <MtfAlignmentStrip
                confluence={mtfConfluence}
                ltfLabel={activeTimeframe}
                columns={2}
              />
            </div>
          )}

          {displayedSignal && (
            <button
              type="button"
              onClick={() => {
                setSelectedSignalId(displayedSignal.id);
                setScreen('signals');
              }}
              data-testid="analysis-inspect-signal-btn"
              className="mt-2.5 inline-flex min-h-[34px] w-full items-center justify-center gap-1.5 rounded-[6px] border border-border-strong bg-bg-base px-2.5 text-xs font-semibold text-text-primary hover:bg-bg-overlay"
            >
              <span>Inspect in Signal Details</span>
              <ArrowUpRight className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            </button>
          )}
        </section>

        {/* 3. Rule Confirmation Checklist */}
        <section className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold tracking-wider text-text-secondary uppercase">
              Rule Checklist
            </h3>
            <span
              className="tabular-nums text-[11px] font-medium text-text-primary"
              data-testid="analysis-panel-rule-count"
            >
              {passedCount} of 6 confirmed
            </span>
          </div>

          <RuleChecklistList
            checklist={displayedSignal ? displayedSignal.evidence.checklist : null}
            confirmedAtUtc={displayedSignal?.evidence.confirmedAtUtc}
            timezone={uiSettings.timezone}
          />
        </section>

        {/* 4 & 5. Invalidation + Trade Plan */}
        <TradePlanCard
          entryPrice={displayedSignal ? displayedSignal.entryPrice : null}
          slPrice={displayedSignal ? displayedSignal.slPrice : null}
          tp1Price={displayedSignal ? displayedSignal.tp1Price : null}
          tp2Price={displayedSignal ? displayedSignal.tp2Price : null}
          rrRatio={displayedSignal ? displayedSignal.rrRatio : null}
          invalidationPrice={displayedSignal ? displayedSignal.invalidationPrice : null}
          invalidationRule={displayedSignal ? displayedSignal.evidence.invalidationRule : null}
        />

        {/* 6. AI Rationale (`GEMINI` / `OLLAMA LOCAL` / `DETERMINISTIC ONLY`) */}
        <AiNarrativeSection
          signal={displayedSignal}
          result={displayedSignal ? (aiExplanationsBySignalId[displayedSignal.id] ?? null) : null}
          loading={displayedSignal ? Boolean(aiExplanationLoadingIds[displayedSignal.id]) : false}
          error={displayedSignal ? (aiExplanationErrors[displayedSignal.id] ?? null) : null}
          aiStatus={systemStatus?.watchdog.aiStatus}
          timezone={uiSettings.timezone}
          compact={compact}
          onExplain={(forceRefresh) => {
            if (displayedSignal) {
              void requestSignalExplanation(displayedSignal.id, { forceRefresh });
            }
          }}
        />
      </div>

      {/* 7. Mandatory Caveat Footer (Always Visible, Non-Collapsible) */}
      <CaveatFooter testId="ai-caveat-footer" />
    </aside>
  );
}
