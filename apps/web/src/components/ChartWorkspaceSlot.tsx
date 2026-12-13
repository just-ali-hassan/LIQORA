import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart2,
  Bot,
  CheckCircle2,
  Command,
  Eye,
  EyeOff,
  Filter,
  Layers,
  List,
  Maximize2,
  Minimize2,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  RefreshCw,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type { Timeframe } from '@liqora/contracts';
import {
  ChartCanvas,
  OVERLAY_LAYER_META,
  buildDeterministicOverlays,
  filterVisibleSmcOverlays,
  type CrosshairReadout,
} from '../charting/index.js';
import { formatProvenanceLabel } from '../lib/provenance.js';
import { formatStrategyLabel } from '../lib/strategy-ast.js';
import { formatTimestampInTimezone, getTimezoneShortLabel } from '../lib/timezone.js';
import { useAppState } from '../state/AppStateContext.js';
import { AnalysisPanel } from './AnalysisPanel.js';
import { BottomSheet } from './BottomSheet.js';
import { WatchlistRail } from './WatchlistRail.js';

const TIMEFRAMES: readonly Timeframe[] = ['15m', '1h', '4h', '1D'];

export function ChartWorkspaceSlot() {
  const {
    activeSymbol,
    activeTimeframe,
    setActiveTimeframe,
    activeFeedProvenance,
    candles,
    candlesLoading,
    candlesError,
    analysisSnapshot,
    isResyncing,
    refreshChartData,
    overlayVisibility,
    toggleOverlayLayer,
    toggleHideAllOverlays,
    toggleActiveOnlyOverlays,
    toggleVolumeSeries,
    uiSettings,
    zenMode,
    toggleZenMode,
    cycleDisplayTimezone,
    setCommandPaletteOpen,
    setScreen,
    resolveStrategyDisplay,
    backendError,
    refreshBootstrap,
  } = useAppState();

  const chartStrategyDisplay = resolveStrategyDisplay(analysisSnapshot?.strategyVersionId);

  const [crosshair, setCrosshair] = useState<CrosshairReadout | null>(null);
  const [desktopWatchlistOpen, setDesktopWatchlistOpen] = useState(true);
  const [desktopAnalysisOpen, setDesktopAnalysisOpen] = useState(true);
  const [tabletWatchlistDrawer, setTabletWatchlistDrawer] = useState(false);
  const [tabletAnalysisDrawer, setTabletAnalysisDrawer] = useState(false);
  const [layersSheetOpen, setLayersSheetOpen] = useState(false);

  const allDeterministicOverlays = useMemo(
    () => buildDeterministicOverlays(analysisSnapshot, activeTimeframe),
    [activeTimeframe, analysisSnapshot],
  );

  const visibleOverlays = useMemo(
    () => filterVisibleSmcOverlays(allDeterministicOverlays, overlayVisibility),
    [allDeterministicOverlays, overlayVisibility],
  );

  const activeLayerCount = useMemo(
    () => OVERLAY_LAYER_META.filter((m) => overlayVisibility.layers[m.key]).length,
    [overlayVisibility.layers],
  );

  const latestCandle = candles.at(-1);
  const hudBar =
    crosshair ??
    (latestCandle
      ? {
          openTimeUtcMs: latestCandle.openTimeUtcMs,
          open: latestCandle.open,
          high: latestCandle.high,
          low: latestCandle.low,
          close: latestCandle.close,
          volume: latestCandle.volume,
          isUp: Number(latestCandle.close) >= Number(latestCandle.open),
          isFromCrosshair: false,
        }
      : null);

  return (
    <section
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-bg-base"
      aria-label="Chart workspace"
      data-testid="chart-workspace-slot"
    >
      {/* Chart Header Row (`DESIGN.md §7`) */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-bg-surface px-3 py-1.5">
        <div className="flex flex-wrap items-center gap-2">
          {/* Tablet / Compact Watchlist Toggle */}
          {!zenMode && (
            <button
              type="button"
              onClick={() => setTabletWatchlistDrawer(true)}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[6px] border border-border-strong bg-bg-elevated px-2.5 text-xs font-semibold text-text-primary hover:bg-bg-overlay md:min-h-[34px] xl:hidden"
              data-testid="tablet-watchlist-btn"
              aria-label="Open watchlist drawer"
            >
              <List className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              <span className="hidden sm:inline">Watchlist</span>
            </button>
          )}

          {/* Desktop Watchlist Collapse Toggle */}
          {!zenMode && (
            <button
              type="button"
              onClick={() => setDesktopWatchlistOpen((prev) => !prev)}
              className="hidden min-h-[34px] items-center justify-center rounded-[6px] border border-border-subtle bg-bg-elevated px-2 text-text-secondary hover:bg-bg-overlay hover:text-text-primary xl:inline-flex"
              aria-label={
                desktopWatchlistOpen ? 'Collapse watchlist rail' : 'Expand watchlist rail'
              }
              title={desktopWatchlistOpen ? 'Collapse watchlist' : 'Expand watchlist'}
              data-testid="desktop-watchlist-toggle"
            >
              {desktopWatchlistOpen ? (
                <PanelLeftClose className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <PanelLeftOpen className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
          )}

          {/* Active Symbol & Provenance */}
          <span
            className="tabular-nums text-sm font-bold tracking-wide text-text-primary"
            data-testid="active-symbol-label"
          >
            {activeSymbol}
          </span>

          {activeFeedProvenance.isMock ? (
            <span
              className="warn-striped-badge inline-flex items-center gap-1 rounded-sm px-2 py-0.5 text-[11px] font-bold"
              data-testid="chart-header-source-badge"
            >
              <AlertTriangle className="h-3 w-3" aria-hidden="true" />
              <span>{formatProvenanceLabel(activeFeedProvenance)}</span>
            </span>
          ) : (
            <span
              className="inline-flex items-center gap-1 rounded-sm border border-ok/40 bg-bg-elevated px-2 py-0.5 text-[11px] font-bold text-ok-text"
              data-testid="chart-header-source-badge"
            >
              <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
              <span>{formatProvenanceLabel(activeFeedProvenance)}</span>
            </span>
          )}

          {activeFeedProvenance.feedState === 'HEALTHY' && (
            <span
              className="hidden items-center gap-1 rounded-sm border border-ok/40 bg-bg-elevated px-2 py-0.5 text-[11px] font-medium text-ok-text sm:inline-flex"
              data-testid="chart-header-feed-badge"
            >
              <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
              <span>HEALTHY</span>
            </span>
          )}
          {activeFeedProvenance.feedState === 'MARKET_CLOSED' && (
            <span
              className="hidden items-center gap-1 rounded-sm border border-border-strong bg-bg-elevated px-2 py-0.5 text-[11px] font-medium text-neutral-text sm:inline-flex"
              data-testid="chart-header-feed-badge"
            >
              <Moon className="h-3 w-3" aria-hidden="true" />
              <span>MARKET_CLOSED</span>
            </span>
          )}
          {activeFeedProvenance.feedState === 'STALE' && (
            <span
              className="warn-striped-badge hidden items-center gap-1 rounded-sm px-2 py-0.5 text-[11px] font-bold sm:inline-flex"
              data-testid="chart-header-feed-badge"
            >
              <AlertTriangle className="h-3 w-3" aria-hidden="true" />
              <span>STALE</span>
            </span>
          )}

          {isResyncing && (
            <span
              className="inline-flex items-center gap-1 rounded-sm border border-accent/40 bg-bg-elevated px-2 py-0.5 text-[11px] font-medium text-accent"
              data-testid="chart-resyncing-badge"
            >
              <RefreshCw className="h-3 w-3 animate-spin" aria-hidden="true" />
              <span>Syncing...</span>
            </span>
          )}

          {/* Active Deterministic Strategy Pill */}
          <button
            type="button"
            onClick={() => setScreen('strategy')}
            data-testid="chart-active-strategy-badge"
            title="Open Strategy Builder"
            className="hidden min-h-[30px] items-center gap-1.5 rounded-sm border border-border-strong bg-bg-elevated px-2 py-0.5 text-[11px] font-semibold text-text-primary hover:bg-bg-overlay md:inline-flex"
          >
            <SlidersHorizontal className="h-3 w-3 text-accent-strong" aria-hidden="true" />
            <span>
              {formatStrategyLabel(chartStrategyDisplay.name, chartStrategyDisplay.versionNumber)}
            </span>
          </button>

          {/* Timeframe Segmented Control (`15m` | `1h` | `4h` | `1D`) */}
          <div
            className="inline-flex rounded-[6px] border border-border-strong bg-bg-base p-0.5"
            role="group"
            aria-label="Chart timeframe"
          >
            {TIMEFRAMES.map((tf) => {
              const active = activeTimeframe === tf;
              return (
                <button
                  key={tf}
                  type="button"
                  onClick={() => setActiveTimeframe(tf)}
                  aria-pressed={active}
                  data-testid={`tf-btn-${tf}`}
                  className={`tabular-nums min-h-[44px] min-w-[44px] rounded-[4px] px-2 text-xs font-semibold md:min-h-[30px] md:min-w-[36px] ${
                    active
                      ? 'bg-accent-strong text-accent-on-fill'
                      : 'text-text-secondary hover:text-text-primary'
                  }`}
                >
                  {tf}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Timezone Toggle (`NY` | `KHI` | `UTC`) */}
          <button
            type="button"
            onClick={() => {
              void cycleDisplayTimezone();
            }}
            className="tabular-nums inline-flex min-h-[44px] items-center gap-1 rounded-[6px] border border-border-strong bg-bg-elevated px-2.5 py-1 text-xs font-medium text-text-primary hover:bg-bg-overlay md:min-h-[34px]"
            title="Cycle display timezone (T)"
            data-testid="chart-tz-toggle"
          >
            <span>TZ: {getTimezoneShortLabel(uiSettings.timezone)}</span>
          </button>

          {/* Compact Layers Sheet Trigger (< lg) */}
          <button
            type="button"
            onClick={() => setLayersSheetOpen(true)}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[6px] border border-border-strong bg-bg-elevated px-2.5 text-xs font-medium text-text-primary hover:bg-bg-overlay md:min-h-[34px] lg:hidden"
            data-testid="mobile-layers-btn"
            aria-label="Open SMC/ICT overlay layers"
          >
            <Layers className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            <span>Layers</span>
          </button>

          {/* Command Palette (`Ctrl+K`) */}
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(true)}
            className="hidden min-h-[34px] items-center gap-1.5 rounded-[6px] border border-border-strong bg-bg-elevated px-2.5 py-1 text-xs font-medium text-text-primary hover:bg-bg-overlay sm:inline-flex"
            title="Open Command Palette (Ctrl+K)"
            data-testid="open-palette-btn"
          >
            <Command className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            <span>Palette</span>
            <kbd className="tabular-nums rounded bg-bg-base px-1 text-[10px] text-text-secondary">
              Ctrl+K
            </kbd>
          </button>

          {/* Zen Mode (`Z`) */}
          <button
            type="button"
            onClick={toggleZenMode}
            aria-pressed={zenMode}
            className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-[6px] border px-2.5 py-1 text-xs font-medium md:min-h-[34px] ${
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
            <span className="hidden sm:inline">{zenMode ? 'Exit Zen' : 'Zen'}</span>
          </button>

          {/* Tablet Analysis Drawer Trigger */}
          {!zenMode && (
            <button
              type="button"
              onClick={() => setTabletAnalysisDrawer(true)}
              className="hidden min-h-[34px] items-center gap-1.5 rounded-[6px] border border-border-strong bg-bg-elevated px-2.5 text-xs font-semibold text-text-primary hover:bg-bg-overlay md:inline-flex xl:hidden"
              data-testid="tablet-analysis-btn"
            >
              <Bot className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              <span>Analysis</span>
            </button>
          )}

          {/* Desktop Analysis Panel Collapse Toggle */}
          {!zenMode && (
            <button
              type="button"
              onClick={() => setDesktopAnalysisOpen((prev) => !prev)}
              className="hidden min-h-[34px] items-center justify-center rounded-[6px] border border-border-subtle bg-bg-elevated px-2 text-text-secondary hover:bg-bg-overlay hover:text-text-primary xl:inline-flex"
              aria-label={
                desktopAnalysisOpen ? 'Collapse AI analysis panel' : 'Expand AI analysis panel'
              }
              title={desktopAnalysisOpen ? 'Collapse analysis panel' : 'Expand analysis panel'}
              data-testid="desktop-analysis-toggle"
            >
              {desktopAnalysisOpen ? (
                <PanelRightClose className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <PanelRightOpen className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
          )}
        </div>
      </div>

      {/* Desktop Deterministic SMC/ICT Overlay De-Cluttering Toolbar (`lg:flex`) */}
      <div
        className="hidden flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-bg-surface/90 px-3 py-1.5 lg:flex"
        data-testid="overlay-toolbar"
        role="toolbar"
        aria-label="Deterministic SMC/ICT overlay toggles"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            data-testid="deterministic-smc-badge"
            className="mr-1 rounded border border-accent/50 bg-bg-elevated px-1.5 py-0.5 text-[10px] font-bold text-accent-strong"
          >
            DETERMINISTIC SMC
          </span>

          {OVERLAY_LAYER_META.map((layer) => {
            const active = !overlayVisibility.hideAll && overlayVisibility.layers[layer.key];
            return (
              <button
                key={layer.key}
                type="button"
                onClick={() => toggleOverlayLayer(layer.key)}
                aria-pressed={active}
                title={layer.label}
                data-testid={`overlay-toggle-${layer.key}`}
                className={`min-h-[28px] rounded-[6px] border px-2 text-[11px] font-medium ${
                  active
                    ? 'border-accent bg-bg-overlay text-text-primary'
                    : 'border-border-subtle bg-bg-base text-text-secondary hover:text-text-primary'
                }`}
              >
                {layer.shortLabel}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={toggleVolumeSeries}
            aria-pressed={overlayVisibility.showVolume}
            data-testid="overlay-volume-btn"
            className={`inline-flex min-h-[28px] items-center gap-1 rounded-[6px] border px-2 text-[11px] font-medium ${
              overlayVisibility.showVolume
                ? 'border-accent bg-bg-overlay text-text-primary'
                : 'border-border-subtle bg-bg-base text-text-secondary'
            }`}
          >
            <BarChart2 className="h-3 w-3" aria-hidden="true" />
            <span>Vol</span>
          </button>

          <button
            type="button"
            onClick={toggleActiveOnlyOverlays}
            aria-pressed={overlayVisibility.activeOnly}
            data-testid="overlay-active-only-btn"
            className={`inline-flex min-h-[28px] items-center gap-1 rounded-[6px] border px-2 text-[11px] font-medium ${
              overlayVisibility.activeOnly
                ? 'border-accent bg-bg-overlay text-text-primary'
                : 'border-border-subtle bg-bg-base text-text-secondary'
            }`}
          >
            <Filter className="h-3 w-3" aria-hidden="true" />
            <span>Active Only</span>
          </button>

          <button
            type="button"
            onClick={toggleHideAllOverlays}
            aria-pressed={overlayVisibility.hideAll}
            title="Hide or restore all overlays (O)"
            data-testid="overlay-hide-all-btn"
            className={`inline-flex min-h-[28px] items-center gap-1 rounded-[6px] border px-2 text-[11px] font-semibold ${
              overlayVisibility.hideAll
                ? 'border-warn bg-bg-elevated text-warn-text'
                : 'border-border-strong bg-bg-elevated text-text-primary hover:bg-bg-overlay'
            }`}
          >
            {overlayVisibility.hideAll ? (
              <EyeOff className="h-3 w-3" aria-hidden="true" />
            ) : (
              <Eye className="h-3 w-3" aria-hidden="true" />
            )}
            <span>{overlayVisibility.hideAll ? 'Show All (O)' : 'Hide All (O)'}</span>
          </button>
        </div>
      </div>

      {/* OHLCV Readout & Accessible Overlay Summary HUD */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-bg-base px-3 py-1 text-[11px]">
        <div
          className="tabular-nums flex flex-wrap items-center gap-2.5 text-text-secondary"
          data-testid="ohlcv-hud"
          aria-live="polite"
        >
          {hudBar ? (
            <>
              <span className="font-medium text-text-primary">
                {formatTimestampInTimezone(hudBar.openTimeUtcMs, uiSettings.timezone)}
              </span>
              <span>
                O <strong className="text-text-primary">{hudBar.open}</strong>
              </span>
              <span>
                H <strong className="text-text-primary">{hudBar.high}</strong>
              </span>
              <span>
                L <strong className="text-text-primary">{hudBar.low}</strong>
              </span>
              <span>
                C{' '}
                <strong className={hudBar.isUp ? 'text-ok-text' : 'text-bear-text'}>
                  {hudBar.close}
                </strong>
              </span>
              <span className="hidden sm:inline">
                V <strong className="text-text-primary">{hudBar.volume}</strong>
              </span>
            </>
          ) : (
            <span>Awaiting candle snapshot...</span>
          )}
        </div>

        <div
          className="tabular-nums text-[11px] text-text-secondary"
          data-testid="chart-overlay-summary"
          aria-live="polite"
        >
          {overlayVisibility.hideAll
            ? '0 visible deterministic overlays (Hidden)'
            : `${visibleOverlays.length} visible deterministic overlays (${activeLayerCount}/7 layers)`}
        </div>
      </div>

      {/* Backend Sync Notice (if offline/retrying) */}
      {backendError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-warn bg-bg-elevated px-3 py-1.5 text-xs text-warn-text"
          data-testid="backend-connection-alert"
        >
          <span>Backend sync notice: {backendError}</span>
          <button
            type="button"
            onClick={() => {
              void refreshBootstrap();
            }}
            className="inline-flex min-h-[32px] items-center gap-1 rounded border border-border-strong bg-bg-surface px-2 py-1 text-text-primary hover:bg-bg-overlay"
          >
            <RefreshCw className="h-3 w-3" aria-hidden="true" />
            <span>Retry</span>
          </button>
        </div>
      )}

      {/* Main 3-Pane Workspace Body (`DESIGN.md §4`) */}
      <div className={`flex min-h-0 flex-1 overflow-hidden ${zenMode ? '' : 'pb-[96px] md:pb-0'}`}>
        {!zenMode && desktopWatchlistOpen && (
          <div className="hidden xl:flex">
            <WatchlistRail />
          </div>
        )}

        <ChartCanvas
          symbol={activeSymbol}
          tf={activeTimeframe}
          candles={candles}
          provenance={activeFeedProvenance}
          overlays={visibleOverlays}
          theme={uiSettings.theme}
          colorBlindMode={uiSettings.colorBlindMode}
          timezone={uiSettings.timezone}
          showVolume={overlayVisibility.showVolume}
          loading={candlesLoading}
          error={candlesError}
          onRetry={() => {
            void refreshChartData();
          }}
          onCrosshairChange={setCrosshair}
        />

        {!zenMode && desktopAnalysisOpen && (
          <div className="hidden xl:flex">
            <AnalysisPanel />
          </div>
        )}
      </div>

      {/* Mobile Bottom Sheet (`< 768px`, `DESIGN.md §4, §12`) */}
      <BottomSheet />

      {/* Tablet Left Watchlist Drawer */}
      {tabletWatchlistDrawer && (
        <div
          className="fixed inset-0 z-60 flex bg-bg-base/75 xl:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Watchlist drawer"
        >
          <div className="flex h-full w-72 max-w-[85vw] flex-col border-r border-border-strong bg-bg-surface shadow-2xl">
            <div className="flex items-center justify-between border-b border-border-subtle px-3 py-2">
              <span className="text-xs font-semibold text-text-primary">Symbols</span>
              <button
                type="button"
                onClick={() => setTabletWatchlistDrawer(false)}
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-sm text-text-secondary hover:bg-bg-overlay"
                aria-label="Close watchlist drawer"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <div className="min-h-0 flex-1">
              <WatchlistRail compact onSelectSymbol={() => setTabletWatchlistDrawer(false)} />
            </div>
          </div>
          <button
            type="button"
            className="flex-1"
            aria-label="Dismiss watchlist drawer"
            onClick={() => setTabletWatchlistDrawer(false)}
          />
        </div>
      )}

      {/* Tablet Right Analysis Drawer */}
      {tabletAnalysisDrawer && (
        <div
          className="fixed inset-0 z-60 flex justify-end bg-bg-base/75 xl:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="AI Analysis drawer"
        >
          <button
            type="button"
            className="flex-1"
            aria-label="Dismiss analysis drawer"
            onClick={() => setTabletAnalysisDrawer(false)}
          />
          <div className="flex h-full w-[360px] max-w-[90vw] flex-col border-l border-border-strong bg-bg-surface shadow-2xl">
            <div className="flex items-center justify-between border-b border-border-subtle px-3 py-2">
              <span className="text-xs font-semibold text-text-primary">AI Analysis</span>
              <button
                type="button"
                onClick={() => setTabletAnalysisDrawer(false)}
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-sm text-text-secondary hover:bg-bg-overlay"
                aria-label="Close analysis drawer"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <div className="min-h-0 flex-1">
              <AnalysisPanel compact />
            </div>
          </div>
        </div>
      )}

      {/* Mobile/Compact Overlay Layers Sheet */}
      {layersSheetOpen && (
        <div
          className="fixed inset-0 z-60 flex items-end bg-bg-base/80 md:items-center md:justify-center md:p-4 lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Overlay layers"
          data-testid="mobile-layers-sheet"
        >
          <div className="w-full max-w-md rounded-t-[14px] border border-border-strong bg-bg-surface p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] md:rounded-[14px]">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-text-primary">SMC/ICT Overlay Layers</h2>
                <p className="text-[11px] text-text-secondary">
                  Deterministic SMC/ICT layers (OB, FVG, Liquidity, BOS/CHoCH, POI, Entry/SL/TP,
                  Killzones)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setLayersSheetOpen(false)}
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-sm border border-border-subtle text-text-secondary"
                aria-label="Close overlay layers"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {OVERLAY_LAYER_META.map((layer) => {
                const active = !overlayVisibility.hideAll && overlayVisibility.layers[layer.key];
                return (
                  <button
                    key={layer.key}
                    type="button"
                    onClick={() => toggleOverlayLayer(layer.key)}
                    aria-pressed={active}
                    className={`min-h-[44px] rounded-[8px] border px-3 py-2 text-left text-xs font-medium ${
                      active
                        ? 'border-accent bg-bg-overlay text-text-primary'
                        : 'border-border-subtle bg-bg-elevated text-text-secondary'
                    }`}
                  >
                    {layer.shortLabel}
                  </button>
                );
              })}
            </div>

            <div className="mt-3 flex flex-wrap gap-2 border-t border-border-subtle pt-3">
              <button
                type="button"
                onClick={toggleVolumeSeries}
                aria-pressed={overlayVisibility.showVolume}
                className={`min-h-[44px] flex-1 rounded-[8px] border px-3 text-xs font-medium ${
                  overlayVisibility.showVolume
                    ? 'border-accent bg-bg-overlay text-text-primary'
                    : 'border-border-subtle bg-bg-elevated text-text-secondary'
                }`}
              >
                Volume
              </button>
              <button
                type="button"
                onClick={toggleActiveOnlyOverlays}
                aria-pressed={overlayVisibility.activeOnly}
                className={`min-h-[44px] flex-1 rounded-[8px] border px-3 text-xs font-medium ${
                  overlayVisibility.activeOnly
                    ? 'border-accent bg-bg-overlay text-text-primary'
                    : 'border-border-subtle bg-bg-elevated text-text-secondary'
                }`}
              >
                Active Only
              </button>
              <button
                type="button"
                onClick={toggleHideAllOverlays}
                aria-pressed={overlayVisibility.hideAll}
                className={`min-h-[44px] flex-1 rounded-[8px] border px-3 text-xs font-semibold ${
                  overlayVisibility.hideAll
                    ? 'border-warn bg-bg-elevated text-warn-text'
                    : 'border-border-strong bg-bg-elevated text-text-primary'
                }`}
              >
                {overlayVisibility.hideAll ? 'Show All' : 'Hide All'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
