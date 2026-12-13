import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Bot,
  CheckCircle2,
  Minus,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import {
  FEATURE_FLAGS,
  type ChecklistItem,
  type DisplayTimezone,
  type GradingRuleKey,
  type MtfConfluence,
  type SetupGrade,
  type SignalDirection,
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

export function AiExplanationNotice() {
  const aiPlannedLabel = FEATURE_FLAGS.AI_EXPLANATIONS.plannedLabel;
  return (
    <section
      className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3"
      data-testid="ai-explanation-section"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Bot className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
          <h3 className="text-xs font-semibold text-text-primary">AI-generated explanation</h3>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="rounded border border-border-strong bg-bg-base px-2 py-0.5 text-[10px] font-semibold text-text-primary">
            DETERMINISTIC_ONLY
          </span>
          <span className="rounded-full border border-border-strong bg-bg-base px-2 py-0.5 text-[10px] font-semibold text-neutral-text">
            {aiPlannedLabel}
          </span>
        </div>
      </div>

      <p className="mt-2 text-xs leading-relaxed text-text-secondary">
        Deterministic analysis only (
        <code className="font-mono text-[11px]">DETERMINISTIC_ONLY</code>
        ). Gemini primary and Ollama local fallback setup narratives arrive in{' '}
        <strong className="font-semibold text-text-primary">{aiPlannedLabel}</strong>. Zero
        fabricated LLM commentary or profit probabilities are shown.
      </p>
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
