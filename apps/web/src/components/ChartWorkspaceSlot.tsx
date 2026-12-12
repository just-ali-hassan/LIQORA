import {
  AlertTriangle,
  CandlestickChart,
  Command,
  Maximize2,
  Minimize2,
  RefreshCw,
} from 'lucide-react';
import { getTimezoneShortLabel } from '../lib/timezone.js';
import { useAppState } from '../state/AppStateContext.js';

export function ChartWorkspaceSlot() {
  const {
    activeSymbol,
    activeFeedProvenance,
    watchlist,
    uiSettings,
    zenMode,
    toggleZenMode,
    cycleDisplayTimezone,
    setCommandPaletteOpen,
    setScreen,
    backendError,
    refreshBootstrap,
  } = useAppState();

  return (
    <section
      className="flex flex-1 flex-col overflow-hidden bg-bg-base"
      aria-label="Chart workspace shell"
      data-testid="chart-workspace-slot"
    >
      {/* Chart Shell Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-bg-surface px-3 py-2">
        <div className="flex items-center gap-2.5">
          <span className="tabular-nums text-sm font-bold tracking-wide text-text-primary">
            {activeSymbol}
          </span>
          <span className="warn-striped-badge inline-flex items-center gap-1 rounded-sm px-2 py-0.5 text-[11px] font-bold">
            <AlertTriangle className="h-3 w-3" aria-hidden="true" />
            <span>{activeFeedProvenance.isMock ? 'MOCK DATA' : activeFeedProvenance.source}</span>
          </span>
          <span className="rounded-sm border border-border-subtle bg-bg-elevated px-2 py-0.5 text-[11px] font-medium text-text-secondary">
            {activeFeedProvenance.feedState}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              void cycleDisplayTimezone();
            }}
            className="tabular-nums inline-flex min-h-[36px] items-center gap-1 rounded-[6px] border border-border-strong bg-bg-elevated px-2.5 py-1 text-xs font-medium text-text-primary hover:bg-bg-overlay"
            title="Cycle display timezone (T)"
            data-testid="chart-tz-toggle"
          >
            <span>TZ: {getTimezoneShortLabel(uiSettings.timezone)}</span>
          </button>

          <button
            type="button"
            onClick={() => setCommandPaletteOpen(true)}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[6px] border border-border-strong bg-bg-elevated px-2.5 py-1 text-xs font-medium text-text-primary hover:bg-bg-overlay"
            title="Open Command Palette (Ctrl+K)"
            data-testid="open-palette-btn"
          >
            <Command className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            <span className="hidden sm:inline">Palette</span>
            <kbd className="tabular-nums hidden rounded bg-bg-base px-1 text-[10px] text-text-secondary sm:inline">
              Ctrl+K
            </kbd>
          </button>

          <button
            type="button"
            onClick={toggleZenMode}
            aria-pressed={zenMode}
            className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-[6px] border px-2.5 py-1 text-xs font-medium ${
              zenMode
                ? 'border-accent bg-bg-overlay text-accent'
                : 'border-border-strong bg-bg-elevated text-text-primary hover:bg-bg-overlay'
            }`}
            title="Toggle Zen Mode (Z)"
            data-testid="zen-mode-toggle"
          >
            {zenMode ? (
              <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{zenMode ? 'Exit Zen' : 'Zen'}</span>
          </button>
        </div>
      </div>

      {/* Main Placeholder Workspace Body */}
      <div className="flex flex-1 items-center justify-center overflow-y-auto p-4 md:p-8">
        <div className="w-full max-w-2xl rounded-[14px] border border-border-subtle bg-bg-surface p-6 md:p-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 items-center justify-center rounded-[10px] border border-border-strong bg-bg-elevated text-accent">
                <CandlestickChart className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <h1 className="text-lg font-semibold text-text-primary">
                  Chart Workspace Slot — Slice 1C Shell Ready
                </h1>
                <p className="text-xs text-text-secondary">
                  Persistent Safety Status Bar, themes, timezone, and keyboard navigation active
                </p>
              </div>
            </div>

            <span className="rounded-full border border-border-strong bg-bg-elevated px-3 py-1 text-xs font-semibold text-neutral-text">
              Chart Canvas — Slice 1D
            </span>
          </div>

          {backendError && (
            <div
              role="alert"
              className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-warn bg-bg-elevated px-3 py-2 text-xs text-warn-text"
              data-testid="backend-connection-alert"
            >
              <span>Backend sync notice: {backendError}</span>
              <button
                type="button"
                onClick={() => {
                  void refreshBootstrap();
                }}
                className="inline-flex items-center gap-1 rounded border border-border-strong bg-bg-surface px-2 py-1 text-text-primary hover:bg-bg-overlay"
              >
                <RefreshCw className="h-3 w-3" aria-hidden="true" />
                <span>Retry</span>
              </button>
            </div>
          )}

          <p className="mt-4 text-sm leading-relaxed text-text-secondary">
            This slot hosts the isolated{' '}
            <code className="rounded bg-bg-elevated px-1.5 py-0.5 font-mono text-xs text-text-primary">
              ChartingModule
            </code>{' '}
            (TradingView Lightweight Charts canvas, starter watchlist rail, striped SMC/ICT
            placeholder overlays, and the 7-section AI Analysis side panel) in{' '}
            <strong className="font-semibold text-text-primary">Slice 1D</strong>.
          </p>

          <div className="mt-5 grid gap-3 sm:grid-cols-2">
            <div className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3.5">
              <div className="text-xs font-semibold text-text-secondary uppercase">
                Active Preferences
              </div>
              <dl className="mt-2 space-y-1 text-xs">
                <div className="flex justify-between gap-2">
                  <dt className="text-text-secondary">Theme</dt>
                  <dd className="font-semibold text-text-primary capitalize">{uiSettings.theme}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-text-secondary">Candle Palette</dt>
                  <dd className="font-semibold text-text-primary">
                    {uiSettings.colorBlindMode ? 'Color-Blind Safe' : 'Default'}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-text-secondary">Display Timezone</dt>
                  <dd className="tabular-nums font-semibold text-text-primary">
                    {uiSettings.timezone}
                  </dd>
                </div>
              </dl>
            </div>

            <div className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3.5">
              <div className="text-xs font-semibold text-text-secondary uppercase">
                Backend Feed Snapshot
              </div>
              <dl className="mt-2 space-y-1 text-xs">
                <div className="flex justify-between gap-2">
                  <dt className="text-text-secondary">Provenance</dt>
                  <dd className="font-semibold text-warn-text">
                    {activeFeedProvenance.isMock ? 'MOCK DATA' : activeFeedProvenance.source}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-text-secondary">Watchlist Symbols</dt>
                  <dd className="tabular-nums font-semibold text-text-primary">
                    {watchlist.length > 0 ? watchlist.length : 6} seeded
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-text-secondary">Shortcuts</dt>
                  <dd className="tabular-nums font-semibold text-text-primary">
                    Ctrl+K · T · Z · ?
                  </dd>
                </div>
              </dl>
            </div>
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setScreen('settings')}
              className="inline-flex min-h-[40px] items-center rounded-[8px] border border-border-strong bg-bg-elevated px-4 py-2 text-xs font-semibold text-text-primary hover:bg-bg-overlay"
            >
              Open Settings
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
