import { AlertTriangle, Bot, CheckCircle2, Layers, Minus, ShieldAlert } from 'lucide-react';
import { FEATURE_FLAGS } from '@liqora/contracts';
import { formatProvenanceLabel } from '../lib/provenance.js';
import { formatTimestampInTimezone } from '../lib/timezone.js';
import { useAppState } from '../state/AppStateContext.js';

export interface AnalysisPanelProps {
  readonly compact?: boolean;
}

const PLACEHOLDER_RULES = [
  { name: 'HTF Bias Alignment (4h / 1D)', detail: 'Deterministic structure check — Phase 3' },
  { name: 'Liquidity Sweep (EQH / EQL)', detail: 'Session sweep validation — Phase 3' },
  { name: 'FVG / Order Block POI', detail: 'Unmitigated zone overlap — Phase 3' },
  { name: 'ICT Killzone Window', detail: 'NY AM / London DST-safe window — Phase 3' },
  { name: 'Minimum 1:2 R:R Gate', detail: 'Pre-trade risk ratio check — Phase 3' },
] as const;

export function AnalysisPanel({ compact = false }: AnalysisPanelProps) {
  const { activeSymbol, activeTimeframe, activeFeedProvenance, uiSettings, candles, nowUtcMs } =
    useAppState();

  const latestCandleTime = candles.at(-1)?.openTimeUtcMs ?? nowUtcMs;
  const analyzedAtLabel = formatTimestampInTimezone(latestCandleTime, uiSettings.timezone);
  const aiPlannedLabel = FEATURE_FLAGS.AI_EXPLANATIONS.plannedLabel;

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
            <span>SMC-ICT Baseline v1</span>
            <span className="tabular-nums">Analyzed at {analyzedAtLabel}</span>
          </div>
          <div
            className={`mt-1.5 text-[11px] font-medium ${
              activeFeedProvenance.isMock ? 'text-warn-text' : 'text-text-secondary'
            }`}
          >
            {activeFeedProvenance.isMock
              ? 'MOCK DATA — sample values (Phase 1 placeholder)'
              : 'BINANCE PUBLIC feed active — SMC signals & AI rationale arrive in Phase 3/4'}
          </div>
        </section>

        {/* 2. Setup Direction & Deterministic Grade */}
        <section className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-sm border border-border-strong bg-bg-base px-2 py-1 text-xs font-bold text-neutral-text">
              <Minus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>NO SETUP</span>
            </span>
            <div className="flex items-center gap-1.5">
              <span className="rounded border border-border-strong bg-bg-base px-2 py-0.5 text-[10px] font-semibold text-neutral-text">
                PLACEHOLDER
              </span>
              <span className="rounded border border-border-strong bg-bg-base px-2 py-0.5 text-xs font-bold text-text-primary">
                Grade: Skip
              </span>
            </div>
          </div>
          <p className="mt-2 text-[11px] text-text-secondary">
            Deterministic rule grade — not a probability of profit. No trade signals are generated
            in Phase 1.
          </p>
        </section>

        {/* 3. Rule Confirmation Checklist */}
        <section className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold tracking-wider text-text-secondary uppercase">
              Rule Checklist
            </h3>
            <span className="tabular-nums text-[11px] font-medium text-neutral-text">
              0 of 5 (Phase 3)
            </span>
          </div>

          <ul className="mt-2.5 space-y-2 text-xs">
            {PLACEHOLDER_RULES.map((rule) => (
              <li
                key={rule.name}
                className="flex items-start justify-between gap-2 rounded-[6px] border border-border-subtle bg-bg-base/60 px-2.5 py-2"
              >
                <div>
                  <div className="font-medium text-text-primary">{rule.name}</div>
                  <div className="text-[11px] text-text-secondary">{rule.detail}</div>
                </div>
                <span className="shrink-0 rounded border border-border-subtle bg-bg-elevated px-1.5 py-0.5 text-[10px] font-semibold text-neutral-text">
                  — N/A
                </span>
              </li>
            ))}
          </ul>
        </section>

        {/* 4. Invalidation */}
        <section className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold tracking-wider text-text-secondary uppercase">
              Invalidation
            </h3>
            <span className="tabular-nums text-xs font-semibold text-text-primary">—</span>
          </div>
          <p className="mt-1.5 text-xs text-text-secondary">
            Exact candle-body invalidation level is computed deterministically in Phase 3.
          </p>
        </section>

        {/* 5. Trade Plan */}
        <section className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold tracking-wider text-text-secondary uppercase">
              Trade Plan (Placeholder)
            </h3>
            <span className="rounded border border-border-subtle bg-bg-base px-2 py-0.5 text-[10px] font-semibold text-neutral-text">
              Min 1:2 R:R
            </span>
          </div>

          <dl className="mt-2 grid grid-cols-2 gap-2 text-xs">
            <div className="rounded bg-bg-base/70 px-2.5 py-1.5">
              <dt className="text-[10px] text-text-secondary">Entry</dt>
              <dd className="tabular-nums font-semibold text-text-primary">—</dd>
            </div>
            <div className="rounded bg-bg-base/70 px-2.5 py-1.5">
              <dt className="text-[10px] text-text-secondary">Stop Loss (SL)</dt>
              <dd className="tabular-nums font-semibold text-text-primary">—</dd>
            </div>
            <div className="rounded bg-bg-base/70 px-2.5 py-1.5">
              <dt className="text-[10px] text-text-secondary">Take Profit 1</dt>
              <dd className="tabular-nums font-semibold text-text-primary">—</dd>
            </div>
            <div className="rounded bg-bg-base/70 px-2.5 py-1.5">
              <dt className="text-[10px] text-text-secondary">Take Profit 2</dt>
              <dd className="tabular-nums font-semibold text-text-primary">—</dd>
            </div>
          </dl>

          <p className="tabular-nums mt-2 text-[11px] text-text-secondary">
            R:R = (TP − Entry) ÷ (Entry − SL) = —
          </p>
        </section>

        {/* 6. AI Rationale (`Planned — Phase 4`) */}
        <section className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Bot className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              <h3 className="text-xs font-semibold text-text-primary">AI-generated explanation</h3>
            </div>
            <span className="rounded-full border border-border-strong bg-bg-base px-2 py-0.5 text-[10px] font-semibold text-neutral-text">
              {aiPlannedLabel}
            </span>
          </div>

          <p className="mt-2 text-xs leading-relaxed text-text-secondary">
            Phase 1 placeholder: Gemini primary and Ollama local fallback rationales are{' '}
            <strong className="font-semibold text-text-primary">{aiPlannedLabel}</strong>. No
            fabricated trade signals or confidence scores are displayed.
          </p>
        </section>
      </div>

      {/* 7. Mandatory Caveat Footer (Always Visible, Non-Collapsible) */}
      <footer
        data-testid="ai-caveat-footer"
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
    </aside>
  );
}
