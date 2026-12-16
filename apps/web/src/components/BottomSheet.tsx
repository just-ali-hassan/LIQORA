import { useRef, useState, type PointerEvent } from 'react';
import { ChevronDown, ChevronUp, ShieldAlert } from 'lucide-react';
import { useAppState } from '../state/AppStateContext.js';
import { AnalysisPanel } from './AnalysisPanel.js';
import {
  formatAiProviderBadgeLabel,
  formatGradeDisplay,
  resolveEffectiveAiResult,
} from './SignalPresentation.js';
import { WatchlistRail } from './WatchlistRail.js';

export type MobileSheetSnap = 'peek' | 'half' | 'full';
export type MobileSheetTab = 'analysis' | 'watchlist';

const SNAP_CLASSES: Record<MobileSheetSnap, string> = {
  peek: 'h-[96px]',
  half: 'h-[50vh]',
  full: 'h-[min(92vh,calc(100dvh-88px))]',
};

export function BottomSheet() {
  const { zenMode, activeSymbol, activeTimeframe, analysisSnapshot, aiExplanationsBySignalId } =
    useAppState();
  const [snap, setSnap] = useState<MobileSheetSnap>('peek');
  const [activeTab, setActiveTab] = useState<MobileSheetTab>('analysis');
  const dragStartYRef = useRef<number | null>(null);

  if (zenMode) {
    return null;
  }

  const activeSignal = analysisSnapshot?.activeSignal ?? null;
  const effectiveAi = resolveEffectiveAiResult(
    activeSignal,
    activeSignal ? (aiExplanationsBySignalId[activeSignal.id] ?? null) : null,
  );
  const aiBadgeLabel = formatAiProviderBadgeLabel(
    effectiveAi?.provider ?? activeSignal?.aiProvider ?? 'deterministic-only',
  );
  const peekSummary = activeSignal
    ? `${activeSignal.direction} · Grade: ${formatGradeDisplay(activeSignal.grade)} · R:R ${activeSignal.rrRatio.toFixed(2)}`
    : `NO SETUP · Grade: Skip · ${analysisSnapshot?.ltfBias ?? 'NEUTRAL'}`;

  const cycleSnap = () => {
    setSnap((prev) => (prev === 'peek' ? 'half' : prev === 'half' ? 'full' : 'peek'));
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    dragStartYRef.current = event.clientY;
  };

  const handlePointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const startY = dragStartYRef.current;
    dragStartYRef.current = null;
    if (startY === null) {
      return;
    }
    const deltaY = event.clientY - startY;
    if (deltaY < -36) {
      setSnap((prev) => (prev === 'peek' ? 'half' : 'full'));
    } else if (deltaY > 36) {
      setSnap((prev) => (prev === 'full' ? 'half' : 'peek'));
    }
  };

  const isExpanded = snap !== 'peek';

  return (
    <section
      aria-label="Mobile analysis and watchlist sheet"
      data-testid="mobile-bottom-sheet"
      data-snap={snap}
      className={`fixed inset-x-0 bottom-[calc(56px+env(safe-area-inset-bottom))] z-30 flex flex-col overflow-hidden rounded-t-[14px] border-t border-border-strong bg-bg-surface shadow-2xl transition-[height] duration-150 ease-out md:hidden ${SNAP_CLASSES[snap]}`}
    >
      {/* Dedicated Drag Handle + Peek Summary (never overlaps chart gestures) */}
      <div
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
        data-testid="mobile-sheet-drag-handle"
        className="flex shrink-0 touch-none flex-col border-b border-border-subtle bg-bg-elevated px-3 pt-1.5 pb-2 select-none"
      >
        <div className="mx-auto mb-1.5 h-1 w-10 rounded-full bg-border-strong" aria-hidden="true" />
        <div className="flex min-h-[44px] items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-text-primary">
              <span>{activeSymbol}</span>
              <span className="tabular-nums text-text-secondary">{activeTimeframe}</span>
              <span
                className="tabular-nums rounded border border-border-strong bg-bg-base px-1.5 py-0.5 text-[10px] text-text-primary"
                data-testid="mobile-sheet-peek-summary"
              >
                {peekSummary}
              </span>
              <span
                className="rounded border border-border-strong bg-bg-base px-1.5 py-0.5 text-[10px] font-bold text-text-primary"
                data-testid="mobile-sheet-peek-ai-badge"
              >
                {aiBadgeLabel}
              </span>
            </div>
            <div className="mt-0.5 flex items-center gap-1 text-[11px] text-text-secondary">
              <ShieldAlert className="h-3 w-3 shrink-0 text-warn-text" aria-hidden="true" />
              <span className="truncate">
                Deterministic SMC · {aiBadgeLabel} · Not financial advice
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={cycleSnap}
            aria-expanded={isExpanded}
            aria-label={
              snap === 'full'
                ? 'Minimize analysis sheet'
                : snap === 'half'
                  ? 'Full analysis sheet'
                  : 'Open analysis sheet'
            }
            data-testid="mobile-sheet-toggle-btn"
            className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center gap-1 rounded-[8px] border border-border-strong bg-bg-surface px-2.5 text-xs font-semibold text-text-primary"
          >
            <span>{snap === 'full' ? 'Minimize' : snap === 'half' ? 'Full' : 'Open'}</span>
            {snap === 'full' ? (
              <ChevronDown className="h-4 w-4" aria-hidden="true" />
            ) : (
              <ChevronUp className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {isExpanded && (
        <>
          <div
            className="flex shrink-0 items-center gap-1 border-b border-border-subtle bg-bg-base px-3 py-1.5"
            role="tablist"
            aria-label="Mobile sheet views"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'analysis'}
              onClick={() => setActiveTab('analysis')}
              data-testid="mobile-sheet-tab-analysis"
              className={`min-h-[44px] flex-1 rounded-[6px] px-3 text-xs font-semibold ${
                activeTab === 'analysis'
                  ? 'bg-accent-strong text-accent-on-fill'
                  : 'text-text-secondary hover:text-text-primary'
              }`}
            >
              AI Analysis
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'watchlist'}
              onClick={() => setActiveTab('watchlist')}
              data-testid="mobile-sheet-tab-watchlist"
              className={`min-h-[44px] flex-1 rounded-[6px] px-3 text-xs font-semibold ${
                activeTab === 'watchlist'
                  ? 'bg-accent-strong text-accent-on-fill'
                  : 'text-text-secondary hover:text-text-primary'
              }`}
            >
              Watchlist (6)
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-hidden">
            {activeTab === 'analysis' ? (
              <AnalysisPanel compact />
            ) : (
              <WatchlistRail
                compact
                onSelectSymbol={() => {
                  setSnap('peek');
                }}
              />
            )}
          </div>
        </>
      )}
    </section>
  );
}
