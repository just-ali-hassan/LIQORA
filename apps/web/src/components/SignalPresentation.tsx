import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Bot,
  CheckCircle2,
  Database,
  Loader2,
  Minus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  XCircle,
} from 'lucide-react';
import {
  AI_EXPLAIN_PROMPT_VERSION,
  AiStructuredExplanationSchema,
  type AiExplanationResult,
  type AiProvenanceProvider,
  type AiStatus,
  type ChecklistItem,
  type DisplayTimezone,
  type GradingRuleKey,
  type MtfConfluence,
  type SetupGrade,
  type SignalDirection,
  type SignalRecord,
  type TrendBias,
} from '@liqora/contracts';
import { formatTimestampInTimezone } from '../lib/timezone.js';

export const RULE_DISPLAY_LABELS: Record<GradingRuleKey, string> = {
  HTF_BIAS_ALIGNED: 'HTF Bias Alignment (1D / 4h)',
  LIQUIDITY_SWEEP: 'Liquidity Sweep (PDH/PDL, EQH/EQL)',
  DISPLACEMENT_STRUCTURE: 'Displacement + BOS / CHoCH',
  UNMITIGATED_POI: 'Unmitigated OB / FVG POI',
  ACTIVE_KILLZONE: 'Active ICT Killzone (NY)',
  MIN_RR_SATISFIED: 'Minimum 1:2 R:R Gate',
};

export const ALL_RULE_KEYS: readonly GradingRuleKey[] = [
  'HTF_BIAS_ALIGNED',
  'LIQUIDITY_SWEEP',
  'DISPLACEMENT_STRUCTURE',
  'UNMITIGATED_POI',
  'ACTIVE_KILLZONE',
  'MIN_RR_SATISFIED',
];

export function formatGradeDisplay(grade: SetupGrade): string {
  return grade === 'SKIP' ? 'Skip' : grade;
}

export function DirectionChip({ direction }: { readonly direction: SignalDirection }) {
  if (direction === 'LONG') {
    return (
      <span className="inline-flex items-center gap-1 rounded-sm border border-ok/50 bg-bg-base px-2 py-0.5 text-xs font-bold text-ok-text">
        <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
        <span>LONG</span>
      </span>
    );
  }
  if (direction === 'SHORT') {
    return (
      <span className="inline-flex items-center gap-1 rounded-sm border border-bear/50 bg-bg-base px-2 py-0.5 text-xs font-bold text-bear-text">
        <ArrowDownRight className="h-3.5 w-3.5" aria-hidden="true" />
        <span>SHORT</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-sm border border-border-strong bg-bg-base px-2 py-0.5 text-xs font-bold text-neutral-text">
      <Minus className="h-3.5 w-3.5" aria-hidden="true" />
      <span>NO SETUP</span>
    </span>
  );
}

export function GradeBadge({
  grade,
  testId,
}: {
  readonly grade: SetupGrade;
  readonly testId?: string | undefined;
}) {
  const label = formatGradeDisplay(grade);
  const styleClass =
    grade === 'A+'
      ? 'border-accent bg-accent-strong text-accent-on-fill'
      : grade === 'A'
        ? 'border-ok/60 bg-bg-base text-ok-text'
        : grade === 'B'
          ? 'border-border-strong bg-bg-base text-text-primary'
          : 'border-border-subtle bg-bg-base text-neutral-text';

  return (
    <span
      data-testid={testId}
      className={`tabular-nums inline-flex items-center rounded border px-2 py-0.5 text-xs font-bold ${styleClass}`}
    >
      Grade: {label}
    </span>
  );
}

function BiasPill({ tfLabel, bias }: { readonly tfLabel: string; readonly bias: TrendBias }) {
  const colorClass =
    bias === 'BULLISH'
      ? 'border-ok/40 text-ok-text'
      : bias === 'BEARISH'
        ? 'border-bear/40 text-bear-text'
        : 'border-border-subtle text-neutral-text';
  return (
    <div
      className={`flex items-center justify-between gap-1.5 rounded-[6px] border bg-bg-base px-2 py-1 text-[11px] ${colorClass}`}
    >
      <span className="tabular-nums shrink-0 font-semibold text-text-secondary">{tfLabel}</span>
      <span className="truncate font-bold">{bias}</span>
    </div>
  );
}

export function MtfAlignmentStrip({
  confluence,
  ltfLabel = '15m',
  columns = 4,
}: {
  readonly confluence: MtfConfluence;
  readonly ltfLabel?: string;
  readonly columns?: 2 | 4;
}) {
  const gridClass =
    columns === 2 ? 'grid grid-cols-2 gap-1.5' : 'grid grid-cols-2 gap-1.5 sm:grid-cols-4';
  return (
    <div className="space-y-2" data-testid="mtf-confluence-strip">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-semibold text-text-secondary uppercase">MTF Confluence</span>
        <span className="tabular-nums rounded border border-border-strong bg-bg-base px-2 py-0.5 text-[11px] font-semibold text-text-primary">
          {confluence.alignment.replace('_', ' ')} · {confluence.confluenceScore}/100
        </span>
      </div>

      <div className={gridClass}>
        <BiasPill tfLabel="1D" bias={confluence.htfBias.byTimeframe['1D']} />
        <BiasPill tfLabel="4h" bias={confluence.htfBias.byTimeframe['4h']} />
        <BiasPill tfLabel="1h" bias={confluence.htfBias.byTimeframe['1h']} />
        <BiasPill tfLabel={`LTF ${ltfLabel}`} bias={confluence.ltfBias} />
      </div>
    </div>
  );
}

export function RuleChecklistList({
  checklist,
  confirmedAtUtc,
  timezone,
  showTimestamps = false,
}: {
  readonly checklist: readonly ChecklistItem[] | null;
  readonly confirmedAtUtc?: number | undefined;
  readonly timezone: DisplayTimezone;
  readonly showTimestamps?: boolean;
}) {
  const confirmedLabel =
    confirmedAtUtc !== undefined ? formatTimestampInTimezone(confirmedAtUtc, timezone) : null;

  if (!checklist) {
    return (
      <ul className="mt-2.5 space-y-2 text-xs" data-testid="deterministic-rule-checklist">
        {ALL_RULE_KEYS.map((ruleKey) => (
          <li
            key={ruleKey}
            className="flex items-start justify-between gap-2 rounded-[6px] border border-border-subtle bg-bg-base/60 px-2.5 py-2"
          >
            <div>
              <div className="font-medium text-text-primary">{RULE_DISPLAY_LABELS[ruleKey]}</div>
              <div className="text-[11px] text-text-secondary">
                No qualified setup on active closed-candle window
              </div>
            </div>
            <span className="shrink-0 rounded border border-border-subtle bg-bg-elevated px-1.5 py-0.5 text-[10px] font-semibold text-neutral-text">
              — N/A
            </span>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <ul className="mt-2.5 space-y-2 text-xs" data-testid="deterministic-rule-checklist">
      {checklist.map((item) => (
        <li
          key={item.ruleKey}
          data-testid={`checklist-rule-${item.ruleKey}`}
          className="flex items-start justify-between gap-2 rounded-[6px] border border-border-subtle bg-bg-base/70 px-2.5 py-2"
        >
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium text-text-primary">
                {RULE_DISPLAY_LABELS[item.ruleKey]}
              </span>
              <span className="rounded border border-border-subtle bg-bg-elevated px-1 py-0.5 text-[9px] font-semibold text-text-secondary uppercase">
                {item.gateType}
              </span>
              {item.chochOverride && (
                <span className="rounded border border-accent/40 bg-bg-elevated px-1 py-0.5 text-[9px] font-semibold text-accent-strong">
                  CHoCH Override
                </span>
              )}
            </div>
            <div className="text-[11px] leading-snug text-text-secondary">{item.reason}</div>
            {showTimestamps && confirmedLabel && (
              <div className="tabular-nums text-[10px] text-text-secondary">
                Confirmed: {confirmedLabel}
                {item.evidenceRefIds.length > 0 ? ` · Refs: ${item.evidenceRefIds.join(', ')}` : ''}
              </div>
            )}
          </div>

          {item.passed ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded border border-ok/40 bg-bg-elevated px-1.5 py-0.5 text-[10px] font-semibold text-ok-text">
              <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
              <span>Confirmed</span>
            </span>
          ) : (
            <span className="inline-flex shrink-0 items-center gap-1 rounded border border-bear/40 bg-bg-elevated px-1.5 py-0.5 text-[10px] font-semibold text-bear-text">
              <XCircle className="h-3 w-3" aria-hidden="true" />
              <span>Not met</span>
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

export function TradePlanCard({
  entryPrice,
  slPrice,
  tp1Price,
  tp2Price,
  rrRatio,
  invalidationPrice,
  invalidationRule,
}: {
  readonly entryPrice: string | null;
  readonly slPrice: string | null;
  readonly tp1Price: string | null;
  readonly tp2Price: string | null;
  readonly rrRatio: number | null;
  readonly invalidationPrice: string | null;
  readonly invalidationRule: string | null;
}) {
  const passesMinRr = rrRatio !== null && rrRatio >= 2.0;

  return (
    <div className="space-y-3">
      {/* Invalidation */}
      <section className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold tracking-wider text-text-secondary uppercase">
            Invalidation
          </h3>
          <span className="tabular-nums text-xs font-bold text-bear-text">
            {invalidationPrice ?? '—'}
          </span>
        </div>
        <p className="mt-1.5 text-xs text-text-secondary">
          {invalidationRule ??
            'No active setup on this closed-candle window; invalidation level updates when a qualified POI forms.'}
        </p>
      </section>

      {/* Trade Plan */}
      <section className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold tracking-wider text-text-secondary uppercase">
            Trade Plan
          </h3>
          <span
            className={`tabular-nums rounded border px-2 py-0.5 text-[10px] font-semibold ${
              rrRatio === null
                ? 'border-border-subtle bg-bg-base text-neutral-text'
                : passesMinRr
                  ? 'border-ok/40 bg-bg-base text-ok-text'
                  : 'border-bear/40 bg-bg-base text-bear-text'
            }`}
          >
            {rrRatio === null
              ? 'Min 1:2 R:R'
              : passesMinRr
                ? `R:R ${rrRatio.toFixed(2)} >= 2.0 Pass`
                : `R:R ${rrRatio.toFixed(2)} < 2.0 Fail`}
          </span>
        </div>

        <dl className="mt-2 grid grid-cols-2 gap-2 text-xs">
          <div className="rounded bg-bg-base/70 px-2.5 py-1.5">
            <dt className="text-[10px] text-text-secondary">Entry</dt>
            <dd className="tabular-nums font-semibold text-text-primary">{entryPrice ?? '—'}</dd>
          </div>
          <div className="rounded bg-bg-base/70 px-2.5 py-1.5">
            <dt className="text-[10px] text-text-secondary">Stop Loss (SL)</dt>
            <dd className="tabular-nums font-semibold text-bear-text">{slPrice ?? '—'}</dd>
          </div>
          <div className="rounded bg-bg-base/70 px-2.5 py-1.5">
            <dt className="text-[10px] text-text-secondary">Take Profit 1</dt>
            <dd className="tabular-nums font-semibold text-ok-text">{tp1Price ?? '—'}</dd>
          </div>
          <div className="rounded bg-bg-base/70 px-2.5 py-1.5">
            <dt className="text-[10px] text-text-secondary">Take Profit 2</dt>
            <dd className="tabular-nums font-semibold text-ok-text">{tp2Price ?? '—'}</dd>
          </div>
        </dl>

        <p className="tabular-nums mt-2 text-[11px] text-text-secondary">
          R:R = (TP1 − Entry) ÷ (Entry − SL) = {rrRatio !== null ? rrRatio.toFixed(2) : '—'}
        </p>
      </section>
    </div>
  );
}

export function formatAiProviderBadgeLabel(
  provider: AiProvenanceProvider | null | undefined,
): 'GEMINI' | 'OLLAMA LOCAL' | 'DETERMINISTIC ONLY' {
  if (provider === 'gemini') {
    return 'GEMINI';
  }
  if (provider === 'ollama') {
    return 'OLLAMA LOCAL';
  }
  return 'DETERMINISTIC ONLY';
}

export function resolveEffectiveAiResult(
  signal: SignalRecord | null,
  explicitResult: AiExplanationResult | null,
): AiExplanationResult | null {
  if (explicitResult) {
    return explicitResult;
  }
  if (!signal || !signal.aiRationale || !signal.aiProvider) {
    return null;
  }
  const parsed = AiStructuredExplanationSchema.safeParse(signal.aiRationale);
  if (!parsed.success) {
    return null;
  }
  return {
    signalId: signal.id,
    promptVersion: AI_EXPLAIN_PROMPT_VERSION,
    inputHash: signal.inputHash,
    explanationMode: 'AI_ENRICHED',
    provider: signal.aiProvider,
    model: signal.aiProvider === 'gemini' ? 'gemini-2.5-flash' : 'ollama-local',
    cached: true,
    generatedUtcMs: signal.aiGeneratedUtcMs ?? signal.createdUtcMs,
    latencyMs: 0,
    degradedReason: null,
    explanation: parsed.data,
  };
}

function formatConfidenceLabel(level: 'LOW' | 'MODERATE' | 'HIGH'): string {
  if (level === 'HIGH') {
    return 'High';
  }
  if (level === 'MODERATE') {
    return 'Moderate';
  }
  return 'Low';
}

export interface AiNarrativeSectionProps {
  readonly signal: SignalRecord | null;
  readonly result: AiExplanationResult | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly aiStatus?: AiStatus | undefined;
  readonly timezone: DisplayTimezone;
  readonly compact?: boolean;
  readonly onExplain: (forceRefresh: boolean) => void;
}

export function AiNarrativeSection({
  signal,
  result,
  loading,
  error,
  aiStatus,
  timezone,
  compact = false,
  onExplain,
}: AiNarrativeSectionProps) {
  const effectiveResult = resolveEffectiveAiResult(signal, result);
  const activeProvider: AiProvenanceProvider =
    effectiveResult?.provider ?? signal?.aiProvider ?? 'deterministic-only';
  const badgeLabel = formatAiProviderBadgeLabel(activeProvider);
  const isEnriched =
    effectiveResult !== null &&
    effectiveResult.explanationMode === 'AI_ENRICHED' &&
    (effectiveResult.provider === 'gemini' || effectiveResult.provider === 'ollama');
  const isDegraded =
    (effectiveResult !== null && effectiveResult.provider === 'deterministic-only') ||
    error !== null;

  const badgeClass =
    activeProvider === 'gemini'
      ? 'border-ok/40 bg-bg-base text-ok-text'
      : activeProvider === 'ollama'
        ? 'border-accent bg-bg-base text-accent-strong'
        : isDegraded && effectiveResult?.degradedReason
          ? 'border-warn bg-bg-base text-warn-text'
          : 'border-border-strong bg-bg-base text-text-primary';

  const statusHint =
    aiStatus === 'GEMINI_READY'
      ? 'Gemini primary ready'
      : aiStatus === 'OLLAMA_FALLBACK'
        ? 'Ollama local fallback active'
        : 'Deterministic-only mode';

  return (
    <section
      className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3"
      data-testid="ai-explanation-section"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Bot className="h-3.5 w-3.5 text-accent-strong" aria-hidden="true" />
          <h3 className="text-xs font-semibold text-text-primary">AI-generated explanation</h3>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span
            data-testid="ai-provider-badge"
            className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] font-bold ${badgeClass}`}
          >
            {isEnriched && <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />}
            <span>{badgeLabel}</span>
          </span>

          {effectiveResult?.cached && (
            <span
              data-testid="ai-cache-badge"
              className="inline-flex items-center gap-1 rounded border border-border-strong bg-bg-base px-2 py-0.5 text-[10px] font-semibold text-text-secondary"
            >
              <Database className="h-2.5 w-2.5" aria-hidden="true" />
              <span>CACHED</span>
            </span>
          )}

          {signal && (
            <button
              type="button"
              disabled={loading}
              onClick={() => onExplain(Boolean(effectiveResult))}
              data-testid="explain-setup-btn"
              className={`inline-flex items-center gap-1 rounded-[6px] border border-border-strong bg-bg-base px-2.5 text-[11px] font-semibold text-text-primary hover:bg-bg-overlay disabled:opacity-60 ${
                compact ? 'min-h-[44px]' : 'min-h-[44px] md:min-h-[30px]'
              }`}
            >
              {loading ? (
                <Loader2 className="h-3 w-3 animate-spin text-accent-strong" aria-hidden="true" />
              ) : (
                <RefreshCw className="h-3 w-3 text-accent-strong" aria-hidden="true" />
              )}
              <span>
                {loading ? 'Explaining…' : effectiveResult ? 'Refresh AI' : 'Explain Setup'}
              </span>
            </button>
          )}
        </div>
      </div>

      {!signal ? (
        <p className="mt-2 text-xs leading-relaxed text-text-secondary">
          No qualified setup on this closed-candle window ({statusHint}). Deterministic SMC rules
          remain active; select or generate a setup to request an AI narrative.
        </p>
      ) : loading && !effectiveResult ? (
        <div
          className="mt-2.5 flex items-center gap-2 rounded-[8px] border border-border-subtle bg-bg-base/70 px-3 py-2.5 text-xs text-text-secondary"
          data-testid="ai-loading-state"
        >
          <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-strong" aria-hidden="true" />
          <span>Generating grounded AI narrative ({statusHint})…</span>
        </div>
      ) : error && !effectiveResult ? (
        <div className="mt-2.5 space-y-1.5" data-testid="ai-degraded-notice">
          <div className="warn-striped-subtle rounded-[8px] border border-warn px-2.5 py-2 text-xs font-semibold">
            AI explanation unavailable — deterministic analysis only
          </div>
          <p className="text-[11px] text-text-secondary">{error}</p>
        </div>
      ) : effectiveResult ? (
        <div className="mt-2.5 space-y-2.5" data-testid="ai-structured-narrative">
          {!isEnriched && (
            <div
              className="rounded-[8px] border border-border-strong bg-bg-base/80 px-2.5 py-2 text-xs"
              data-testid="ai-degraded-notice"
            >
              <div className="font-semibold text-text-primary">
                AI explanation unavailable — deterministic analysis only
              </div>
              {effectiveResult.degradedReason && (
                <div className="mt-0.5 text-[11px] text-text-secondary">
                  Reason: {effectiveResult.degradedReason}
                </div>
              )}
            </div>
          )}

          <div className="tabular-nums flex flex-wrap items-center justify-between gap-1 text-[11px] text-text-secondary">
            <span>
              Model:{' '}
              <strong className="font-semibold text-text-primary">{effectiveResult.model}</strong> ·{' '}
              {effectiveResult.promptVersion}
            </span>
            <span>
              {formatTimestampInTimezone(effectiveResult.generatedUtcMs, timezone)} ·{' '}
              {effectiveResult.latencyMs}ms
            </span>
          </div>

          <p className="text-xs leading-relaxed text-text-primary" data-testid="ai-rationale-text">
            {effectiveResult.explanation.rationale}
          </p>

          <div className="grid gap-2 text-[11px] sm:grid-cols-2">
            <div className="rounded-[6px] border border-border-subtle bg-bg-base/70 p-2">
              <div className="font-semibold text-text-secondary uppercase">Invalidation</div>
              <div className="mt-1 text-text-primary">
                {effectiveResult.explanation.invalidationSummary}
              </div>
            </div>
            <div className="rounded-[6px] border border-border-subtle bg-bg-base/70 p-2">
              <div className="font-semibold text-text-secondary uppercase">
                Trade Plan &amp; R:R
              </div>
              <div className="mt-1 text-text-primary">
                {effectiveResult.explanation.riskRewardSummary}
              </div>
            </div>
          </div>

          <div
            className="rounded-[6px] border border-border-subtle bg-bg-base/70 p-2.5 text-xs"
            data-testid="ai-qualified-confidence"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-text-secondary uppercase">
                Model Estimate
              </span>
              <span className="rounded border border-border-strong bg-bg-elevated px-2 py-0.5 text-[11px] font-bold text-text-primary">
                Model estimate:{' '}
                {formatConfidenceLabel(effectiveResult.explanation.qualifiedConfidence.level)}
              </span>
            </div>
            <p className="mt-1 text-[11px] text-text-secondary">
              {effectiveResult.explanation.qualifiedConfidence.evidenceBasis}
            </p>
          </div>

          {effectiveResult.explanation.evidenceChecklist.length > 0 && (
            <ul className="space-y-1 text-[11px] text-text-secondary">
              {effectiveResult.explanation.evidenceChecklist.map((entry, idx) => (
                <li
                  key={`${effectiveResult.signalId}-ev-${idx}`}
                  className="rounded bg-bg-base/50 px-2 py-1"
                >
                  {entry}
                </li>
              ))}
            </ul>
          )}

          {error && (
            <p className="text-[11px] text-warn-text" role="status">
              Refresh failed ({error}) — showing last persisted narrative.
            </p>
          )}
        </div>
      ) : (
        <p className="mt-2 text-xs leading-relaxed text-text-secondary">
          Deterministic analysis ready ({statusHint}). Click{' '}
          <strong className="font-semibold text-text-primary">Explain Setup</strong> to generate a
          grounded narrative for this signal.
        </p>
      )}
    </section>
  );
}

export function StaleAnalysisBanner({ label }: { readonly label?: string }) {
  return (
    <div
      role="status"
      data-testid="analysis-stale-banner"
      className="warn-striped-subtle flex items-center gap-2 rounded-[8px] border border-warn px-3 py-2 text-xs font-semibold"
    >
      <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{label ?? 'STALE feed — data may be outdated; active signal generation paused'}</span>
    </div>
  );
}

export function CaveatFooter({ testId = 'ai-caveat-footer' }: { readonly testId?: string }) {
  return (
    <footer
      data-testid={testId}
      className="shrink-0 border-t border-border-subtle bg-bg-elevated px-3.5 py-2.5 text-[11px] leading-snug text-text-secondary"
    >
      <div className="flex items-start gap-2">
        <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warn-text" aria-hidden="true" />
        <span>
          Analysis only — not financial advice. No outcome is guaranteed. Verify independently
          before acting.
        </span>
      </div>
    </footer>
  );
}
