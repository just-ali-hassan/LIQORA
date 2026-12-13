import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Database,
  Gauge,
  Lock,
  Moon,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Unlock,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { Timeframe, WatchlistItem } from '@liqora/contracts';
import { formatProvenanceLabel } from '../lib/provenance.js';
import { formatTimestampInTimezone } from '../lib/timezone.js';
import { useAppState } from '../state/AppStateContext.js';

const ALL_TIMEFRAMES: readonly Timeframe[] = ['15m', '1h', '4h', '1D'];
const STARTER_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XAUUSD', 'EURUSD', 'NAS100'] as const;

function formatChangePct(pct: number): string {
  const sign = pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(2)}%`;
}

function inferAssetClass(symbol: string): WatchlistItem['assetClass'] {
  if (symbol === 'XAUUSD') {
    return 'METAL';
  }
  if (symbol === 'EURUSD') {
    return 'FOREX';
  }
  if (symbol === 'NAS100') {
    return 'INDEX';
  }
  return 'CRYPTO';
}

export function OverviewScreen() {
  const {
    systemStatus,
    systemHealth,
    marketProviders,
    watchlist,
    uiSettings,
    wsConnected,
    emergencyStopEngaged,
    activeSymbol,
    setActiveSymbol,
    setScreen,
    refreshBootstrap,
    refreshDiagnostics,
    triggerEmergencyStop,
    setDisarmDialogOpen,
  } = useAppState();

  const items: readonly WatchlistItem[] =
    watchlist.length > 0
      ? watchlist
      : STARTER_SYMBOLS.map((symbol) => ({
          symbol,
          assetClass: inferAssetClass(symbol),
          lastPrice: '—',
          change24hPct: 0,
          provenance: systemStatus?.feeds[symbol] ?? {
            source: 'mock-seeded',
            isMock: true,
            feedState: 'HEALTHY',
            asOfUtcMs: 0,
          },
          readyTimeframes: [...ALL_TIMEFRAMES],
        }));

  const mode = systemStatus?.mode ?? 'SIGNAL';
  const liveTradingEnabled = systemStatus?.liveTradingEnabled ?? false;
  const autoTradingGate = systemStatus?.autoTradingGate ?? false;
  const isExecutionArmed = liveTradingEnabled && autoTradingGate;
  const watchdogStatus = systemHealth?.status ?? systemStatus?.watchdog.status ?? 'OK';

  const binanceCount = items.filter((item) => !item.provenance.isMock).length;
  const mockCount = items.filter((item) => item.provenance.isMock).length;
  const staleCount = items.filter((item) => item.provenance.feedState === 'STALE').length;
  const closedCount = items.filter((item) => item.provenance.feedState === 'MARKET_CLOSED').length;

  const feedSourceSummary =
    binanceCount > 0 && mockCount > 0
      ? `${binanceCount} BINANCE PUBLIC · ${mockCount} MOCK DATA`
      : binanceCount > 0
        ? `${binanceCount} BINANCE PUBLIC`
        : `${mockCount} MOCK DATA (Binance Public disabled)`;

  const throttler = systemHealth?.binanceThrottler;
  const candleCache = systemHealth?.candleCache;
  const binanceProvider = marketProviders.find((p) => p.id === 'binance-public');
  const lastBackfillUtcMs =
    throttler?.lastBackfillUtcMs ?? binanceProvider?.lastBackfillUtcMs ?? null;

  const handleOpenChart = (symbol: string) => {
    setActiveSymbol(symbol);
    setScreen('chart');
  };

  return (
    <section
      className="flex-1 overflow-y-auto bg-bg-base p-4 md:p-6"
      aria-labelledby="overview-heading"
      data-testid="overview-screen"
    >
      <div className="mx-auto max-w-6xl space-y-6">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 id="overview-heading" className="text-xl font-semibold text-text-primary">
                Overview
              </h1>
              <span className="rounded-full border border-border-strong bg-bg-surface px-2.5 py-0.5 text-xs font-semibold text-text-secondary">
                Phase 2
              </span>
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                  wsConnected
                    ? 'border-ok/40 bg-bg-surface text-ok-text'
                    : 'border-warn bg-bg-surface text-warn-text'
                }`}
                data-testid="overview-ws-status"
              >
                {wsConnected ? (
                  <Wifi className="h-3 w-3" aria-hidden="true" />
                ) : (
                  <WifiOff className="h-3 w-3" aria-hidden="true" />
                )}
                <span>{wsConnected ? 'WS Connected' : 'WS Reconnecting'}</span>
              </span>
            </div>
            <p className="mt-1 text-sm text-text-secondary">
              Operational posture, multi-source feed health, starter watchlist snapshots, and SQLite
              persistence diagnostics.
            </p>
          </div>

          <button
            type="button"
            onClick={() => {
              void Promise.all([refreshBootstrap(), refreshDiagnostics()]);
            }}
            data-testid="overview-refresh-btn"
            className="inline-flex min-h-[44px] items-center gap-2 rounded-[8px] border border-border-strong bg-bg-elevated px-3.5 py-2 text-xs font-semibold text-text-primary hover:bg-bg-overlay"
          >
            <RefreshCw className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            <span>Refresh Diagnostics</span>
          </button>
        </div>

        {/* 1. System & Safety Posture Summary */}
        <section
          aria-labelledby="overview-safety-heading"
          data-testid="overview-safety-posture"
          className="rounded-[14px] border border-border-subtle bg-bg-surface p-4 md:p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2
              id="overview-safety-heading"
              className="text-sm font-semibold tracking-wider text-text-secondary uppercase"
            >
              System &amp; Safety Posture
            </h2>
            <span className="text-xs text-text-secondary">
              {staleCount > 0
                ? `${staleCount} degraded feed${staleCount > 1 ? 's' : ''}`
                : closedCount > 0
                  ? `${closedCount} scheduled session break${closedCount > 1 ? 's' : ''}`
                  : 'All active feeds nominal'}
            </span>
          </div>

          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {/* Mode */}
            <div className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3.5">
              <div className="flex items-center justify-between text-xs text-text-secondary">
                <span>Operating Mode</span>
                <Activity className="h-4 w-4 text-accent" aria-hidden="true" />
              </div>
              <div
                className="mt-1.5 text-base font-bold text-text-primary"
                data-testid="overview-mode-value"
              >
                {mode} MODE
              </div>
              <div className="mt-1 text-xs text-text-secondary">
                {mode === 'SIGNAL'
                  ? 'Charting & diagnostics only — auto execution inactive'
                  : 'Execution mode active'}
              </div>
            </div>

            {/* E-Stop State */}
            <div
              className={`rounded-[10px] border p-3.5 ${
                emergencyStopEngaged
                  ? 'border-danger bg-bg-elevated'
                  : 'border-border-subtle bg-bg-elevated'
              }`}
            >
              <div className="flex items-center justify-between text-xs text-text-secondary">
                <span>Emergency Stop</span>
                <ShieldAlert
                  className={`h-4 w-4 ${emergencyStopEngaged ? 'text-danger' : 'text-ok'}`}
                  aria-hidden="true"
                />
              </div>
              <div className="mt-1.5 flex items-center justify-between gap-2">
                <span
                  className={`text-base font-bold ${
                    emergencyStopEngaged ? 'text-danger' : 'text-ok-text'
                  }`}
                  data-testid="overview-estop-value"
                >
                  {emergencyStopEngaged ? 'ENGAGED' : 'DISARMED'}
                </span>
                {emergencyStopEngaged ? (
                  <button
                    type="button"
                    onClick={() => setDisarmDialogOpen(true)}
                    className="min-h-[32px] rounded-sm border border-border-strong bg-bg-surface px-2.5 text-xs font-semibold text-text-primary hover:bg-bg-overlay"
                  >
                    Disarm…
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      void triggerEmergencyStop();
                    }}
                    className="min-h-[32px] rounded-sm border border-danger bg-bg-surface px-2.5 text-xs font-semibold text-text-primary hover:bg-danger hover:text-danger-on-fill"
                  >
                    Engage
                  </button>
                )}
              </div>
              <div className="mt-1 text-xs text-text-secondary">
                {emergencyStopEngaged
                  ? 'New orders blocked until typed DISARM confirmation'
                  : '1-tap instant kill switch ready'}
              </div>
            </div>

            {/* Live Lock Status */}
            <div className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3.5">
              <div className="flex items-center justify-between text-xs text-text-secondary">
                <span>Execution Lock</span>
                {isExecutionArmed ? (
                  <Unlock className="h-4 w-4 text-danger" aria-hidden="true" />
                ) : (
                  <Lock className="h-4 w-4 text-text-secondary" aria-hidden="true" />
                )}
              </div>
              <div
                className={`mt-1.5 text-base font-bold ${
                  isExecutionArmed ? 'text-danger' : 'text-text-primary'
                }`}
                data-testid="overview-livelock-value"
              >
                {isExecutionArmed ? 'EXEC ARMED' : 'EXEC LOCKED'}
              </div>
              <div className="tabular-nums mt-1 text-xs text-text-secondary">
                <code>LIVE_TRADING_ENABLED={String(liveTradingEnabled)}</code>
              </div>
            </div>

            {/* Active Feed Source Summary */}
            <div className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3.5">
              <div className="flex items-center justify-between text-xs text-text-secondary">
                <span>Active Feed Sources</span>
                <ShieldCheck
                  className={`h-4 w-4 ${
                    watchdogStatus === 'CRITICAL'
                      ? 'text-danger'
                      : watchdogStatus === 'DEGRADED'
                        ? 'text-warn'
                        : 'text-ok'
                  }`}
                  aria-hidden="true"
                />
              </div>
              <div
                className="mt-1.5 text-sm font-bold text-text-primary"
                data-testid="overview-feed-summary"
              >
                {feedSourceSummary}
              </div>
              <div className="mt-1 text-xs text-text-secondary">
                Watchdog: <strong className="text-text-primary">{watchdogStatus}</strong>
              </div>
            </div>
          </div>
        </section>

        {/* 2. Watchlist Market Snapshot Cards (6 Starter Symbols) */}
        <section aria-labelledby="overview-watchlist-heading" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2
              id="overview-watchlist-heading"
              className="text-sm font-semibold tracking-wider text-text-secondary uppercase"
            >
              Watchlist Market Snapshots ({items.length})
            </h2>
            <span className="text-xs text-text-secondary">
              Select any instrument card to open Chart Workspace
            </span>
          </div>

          <div
            className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
            data-testid="overview-watchlist-grid"
          >
            {items.map((item) => {
              const feedState = item.provenance.feedState;
              const isMock = item.provenance.isMock;
              const isPositive = item.change24hPct >= 0;
              const readySet = new Set<Timeframe>(item.readyTimeframes ?? ALL_TIMEFRAMES);
              const isCurrent = item.symbol === activeSymbol;

              return (
                <button
                  key={item.symbol}
                  type="button"
                  onClick={() => handleOpenChart(item.symbol)}
                  data-testid={`overview-card-${item.symbol}`}
                  className={`group flex min-h-[140px] flex-col justify-between rounded-[12px] border p-4 text-left ${
                    isCurrent
                      ? 'border-accent bg-bg-overlay'
                      : 'border-border-subtle bg-bg-surface hover:border-border-strong hover:bg-bg-elevated'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-base font-bold tracking-wide text-text-primary">
                          {item.symbol}
                        </span>
                        <span className="rounded bg-bg-base px-1.5 py-0.5 text-[10px] font-semibold text-text-secondary">
                          {item.assetClass}
                        </span>
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                        {/* Explicit Provenance Badge */}
                        {isMock ? (
                          <span
                            className="warn-striped-badge inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 font-bold"
                            data-testid={`overview-source-${item.symbol}`}
                          >
                            <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                            <span>{formatProvenanceLabel(item.provenance)}</span>
                          </span>
                        ) : (
                          <span
                            className="inline-flex items-center gap-1 rounded-sm border border-ok/40 bg-bg-base px-1.5 py-0.5 font-bold text-ok-text"
                            data-testid={`overview-source-${item.symbol}`}
                          >
                            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                            <span>{formatProvenanceLabel(item.provenance)}</span>
                          </span>
                        )}

                        {/* 3-State FeedHealth Badge */}
                        {feedState === 'HEALTHY' && (
                          <span
                            className="inline-flex items-center gap-1 rounded-sm border border-ok/40 bg-bg-base px-1.5 py-0.5 font-semibold text-ok-text"
                            data-testid={`overview-health-${item.symbol}`}
                          >
                            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                            <span>HEALTHY</span>
                          </span>
                        )}
                        {feedState === 'MARKET_CLOSED' && (
                          <span
                            className="inline-flex items-center gap-1 rounded-sm border border-border-strong bg-bg-base px-1.5 py-0.5 font-semibold text-neutral-text"
                            data-testid={`overview-health-${item.symbol}`}
                          >
                            <Moon className="h-3 w-3" aria-hidden="true" />
                            <span>MARKET_CLOSED</span>
                          </span>
                        )}
                        {feedState === 'STALE' && (
                          <span
                            className="warn-striped-badge inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 font-bold"
                            data-testid={`overview-health-${item.symbol}`}
                          >
                            <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                            <span>STALE</span>
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="shrink-0 text-right">
                      <div
                        className="tabular-nums text-base font-bold text-text-primary"
                        data-testid={`overview-price-${item.symbol}`}
                      >
                        {item.lastPrice}
                      </div>
                      <div
                        className={`tabular-nums mt-0.5 text-xs font-semibold ${
                          isPositive ? 'text-ok-text' : 'text-bear-text'
                        }`}
                      >
                        {formatChangePct(item.change24hPct)}
                      </div>
                    </div>
                  </div>

                  {/* Timeframe Readiness & Chart Launch Cue */}
                  <div className="mt-4 flex items-center justify-between gap-2 border-t border-border-subtle pt-2.5">
                    <div
                      className="flex flex-wrap items-center gap-1"
                      data-testid={`overview-tf-readiness-${item.symbol}`}
                    >
                      {ALL_TIMEFRAMES.map((tf) => {
                        const ready = readySet.has(tf);
                        return (
                          <span
                            key={tf}
                            className={`tabular-nums rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                              ready
                                ? 'border border-border-strong bg-bg-base text-text-primary'
                                : 'border border-border-subtle bg-bg-base/50 text-text-muted'
                            }`}
                            title={ready ? `${tf} candle series ready` : `${tf} awaiting backfill`}
                          >
                            {tf}
                          </span>
                        );
                      })}
                    </div>

                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-text-primary group-hover:underline">
                      <span>Chart</span>
                      <ArrowUpRight className="h-3.5 w-3.5 text-accent-strong" aria-hidden="true" />
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* 3. Feed Health & Persistence Diagnostics Card */}
        <section
          aria-labelledby="overview-diagnostics-heading"
          data-testid="overview-diagnostics-card"
          className="rounded-[14px] border border-border-subtle bg-bg-surface p-4 md:p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Database className="h-4 w-4 text-accent" aria-hidden="true" />
              <h2
                id="overview-diagnostics-heading"
                className="text-sm font-semibold tracking-wider text-text-secondary uppercase"
              >
                Feed Health &amp; Persistence Diagnostics
              </h2>
            </div>
            <span className="tabular-nums text-xs text-text-secondary">
              Ring buffers: {systemHealth?.ringBufferKeys ?? 0} · Audit seq:{' '}
              {systemHealth?.auditLastSeq ?? 0}
            </span>
          </div>

          <div className="mt-4 grid gap-4 md:grid-cols-3">
            {/* SQLite Candles Cache Status */}
            <div
              className="rounded-[10px] border border-border-subtle bg-bg-elevated p-4"
              data-testid="diagnostics-candles-cache"
            >
              <div className="flex items-center justify-between text-xs font-semibold text-text-secondary">
                <span>SQLite Candles Cache</span>
                <span
                  className={
                    systemHealth?.sqliteQuickCheck === 'ok' && systemHealth?.auditChainValid
                      ? 'text-ok-text'
                      : 'text-text-secondary'
                  }
                >
                  {systemHealth?.sqliteQuickCheck ?? 'pending'}
                </span>
              </div>
              <div className="tabular-nums mt-2 text-2xl font-bold text-text-primary">
                {candleCache?.totalVerifiedCandles ?? 0}
              </div>
              <div className="mt-1 text-xs text-text-secondary">
                Verified closed candles persisted (mock bars never stored)
              </div>
              <div className="tabular-nums mt-2 text-[11px] text-text-secondary">
                Last ingested:{' '}
                {candleCache?.lastIngestedUtcMs
                  ? formatTimestampInTimezone(candleCache.lastIngestedUtcMs, uiSettings.timezone)
                  : 'None yet'}
              </div>
            </div>

            {/* Last Backfill Timestamp & Adapter State */}
            <div
              className="rounded-[10px] border border-border-subtle bg-bg-elevated p-4"
              data-testid="diagnostics-last-backfill"
            >
              <div className="flex items-center justify-between text-xs font-semibold text-text-secondary">
                <span>Last Verified Backfill</span>
                <span
                  className={
                    throttler?.enabled
                      ? throttler.connected
                        ? 'text-ok-text'
                        : 'text-warn-text'
                      : 'text-neutral-text'
                  }
                >
                  {throttler?.enabled
                    ? throttler.connected
                      ? 'WS Connected'
                      : 'WS Disconnected'
                    : 'Disabled'}
                </span>
              </div>
              <div className="tabular-nums mt-2 text-sm font-bold text-text-primary">
                {lastBackfillUtcMs
                  ? formatTimestampInTimezone(lastBackfillUtcMs, uiSettings.timezone)
                  : throttler?.enabled
                    ? 'Awaiting initial backfill'
                    : 'Binance Public disabled'}
              </div>
              <div className="mt-2 text-xs text-text-secondary">
                Audit chain:{' '}
                <strong className="text-text-primary">
                  {systemHealth?.auditChainValid === false ? 'BROKEN' : 'VERIFIED'}
                </strong>{' '}
                ({systemHealth?.auditCheckedRows ?? 0} rows)
              </div>
            </div>

            {/* Binance Throttler Headroom */}
            <div
              className="rounded-[10px] border border-border-subtle bg-bg-elevated p-4"
              data-testid="diagnostics-throttler-headroom"
            >
              <div className="flex items-center justify-between text-xs font-semibold text-text-secondary">
                <span className="inline-flex items-center gap-1.5">
                  <Gauge className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                  <span>Binance Throttler Headroom</span>
                </span>
                <span
                  className={
                    throttler?.backgroundPaused ? 'font-bold text-warn-text' : 'text-ok-text'
                  }
                >
                  {throttler?.backgroundPaused ? 'PAUSED (>=75%)' : 'READY'}
                </span>
              </div>

              <div className="tabular-nums mt-2 flex items-baseline gap-2">
                <span className="text-2xl font-bold text-text-primary">
                  {(throttler?.headroomPct ?? 100).toFixed(1)}%
                </span>
                <span className="text-xs text-text-secondary">
                  ({throttler?.usedWeight1m ?? 0} / {throttler?.weightLimit1m ?? 6000} weight)
                </span>
              </div>

              <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-bg-base">
                <div
                  className={`h-full transition-all ${
                    throttler?.backgroundPaused ? 'bg-warn' : 'bg-ok'
                  }`}
                  style={{
                    width: `${Math.min(100, Math.max(0, throttler?.utilizationPct ?? 0))}%`,
                  }}
                />
              </div>

              <div className="tabular-nums mt-2 text-[11px] text-text-secondary">
                75% critical headroom guard · Queued background:{' '}
                {throttler?.queuedBackgroundCount ?? 0}
              </div>
            </div>
          </div>

          {/* Registered Adapters Summary */}
          {marketProviders.length > 0 && (
            <div className="mt-4 grid gap-2 border-t border-border-subtle pt-4 sm:grid-cols-2">
              {marketProviders.map((provider) => (
                <div
                  key={provider.id}
                  data-testid={`provider-row-${provider.id}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-border-subtle bg-bg-base/70 px-3 py-2 text-xs"
                >
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-text-primary">{provider.id}</span>
                    <span className="rounded bg-bg-elevated px-1.5 py-0.5 text-[10px] font-medium text-text-secondary">
                      {provider.provenance}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-text-secondary">
                      {provider.configured ? 'Configured' : 'Standby'}
                    </span>
                    <span
                      className={`font-semibold ${
                        provider.feedState === 'HEALTHY'
                          ? 'text-ok-text'
                          : provider.feedState === 'STALE'
                            ? 'text-warn-text'
                            : 'text-neutral-text'
                      }`}
                    >
                      {provider.feedState}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </section>
  );
}
