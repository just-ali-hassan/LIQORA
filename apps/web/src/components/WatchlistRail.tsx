import { AlertTriangle, CheckCircle2, Moon, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { WatchlistItem } from '@liqora/contracts';
import { formatProvenanceLabel } from '../lib/provenance.js';
import { useAppState } from '../state/AppStateContext.js';

export interface WatchlistRailProps {
  readonly compact?: boolean;
  readonly onSelectSymbol?: (symbol: string) => void;
}

function formatChangePct(pct: number): string {
  const sign = pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(2)}%`;
}

export function WatchlistRail({ compact = false, onSelectSymbol }: WatchlistRailProps) {
  const { watchlist, activeSymbol, setActiveSymbol, systemStatus } = useAppState();
  const [filterText, setFilterText] = useState('');

  const items = useMemo<readonly WatchlistItem[]>(() => {
    if (watchlist.length > 0) {
      return watchlist;
    }
    const fallbackSymbols = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XAUUSD', 'EURUSD', 'NAS100'];
    return fallbackSymbols.map((symbol) => ({
      symbol,
      assetClass:
        symbol === 'XAUUSD'
          ? 'METAL'
          : symbol === 'EURUSD'
            ? 'FOREX'
            : symbol === 'NAS100'
              ? 'INDEX'
              : 'CRYPTO',
      lastPrice: '—',
      change24hPct: 0,
      provenance: systemStatus?.feeds[symbol] ?? {
        source: 'mock-seeded',
        isMock: true,
        feedState: 'HEALTHY',
        asOfUtcMs: 0,
      },
    }));
  }, [systemStatus?.feeds, watchlist]);

  const filtered = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) {
      return items;
    }
    return items.filter(
      (item) => item.symbol.toLowerCase().includes(q) || item.assetClass.toLowerCase().includes(q),
    );
  }, [filterText, items]);

  const provenanceSummary = useMemo(() => {
    const hasMock = items.some((i) => i.provenance.isMock);
    const hasVerified = items.some((i) => !i.provenance.isMock);
    if (hasMock && hasVerified) {
      return 'MIXED';
    }
    if (hasVerified) {
      return 'BINANCE';
    }
    return 'MOCK';
  }, [items]);

  return (
    <div
      className={`flex h-full flex-col bg-bg-surface ${compact ? '' : 'w-60 border-r border-border-subtle'}`}
      data-testid={compact ? 'watchlist-panel-compact' : 'watchlist-rail'}
    >
      <div className="border-b border-border-subtle px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-semibold tracking-wider text-text-secondary uppercase">
            Watchlist ({items.length})
          </h2>
          {provenanceSummary === 'MOCK' ? (
            <span className="warn-striped-badge inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-[10px] font-bold">
              <AlertTriangle className="h-2.5 w-2.5" aria-hidden="true" />
              <span>MOCK</span>
            </span>
          ) : provenanceSummary === 'MIXED' ? (
            <span className="inline-flex items-center gap-1 rounded-sm border border-ok/40 bg-bg-elevated px-1.5 py-0.5 text-[10px] font-bold text-ok-text">
              <CheckCircle2 className="h-2.5 w-2.5" aria-hidden="true" />
              <span>MIXED</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-sm border border-ok/40 bg-bg-elevated px-1.5 py-0.5 text-[10px] font-bold text-ok-text">
              <CheckCircle2 className="h-2.5 w-2.5" aria-hidden="true" />
              <span>BINANCE</span>
            </span>
          )}
        </div>

        <div className="relative mt-2">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-text-muted"
            aria-hidden="true"
          />
          <input
            type="search"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Filter symbols..."
            aria-label="Filter watchlist symbols"
            data-testid="watchlist-search-input"
            className="min-h-[36px] w-full rounded-[6px] border border-border-subtle bg-bg-base pr-2.5 pl-8 text-xs text-text-primary placeholder:text-text-muted"
          />
        </div>
      </div>

      <div
        className="flex-1 space-y-1 overflow-y-auto p-2"
        role="list"
        aria-label="Watchlist symbols"
      >
        {filtered.map((item) => {
          const isSelected = item.symbol === activeSymbol;
          const feedState = item.provenance.feedState;
          const isPositive = item.change24hPct >= 0;

          return (
            <button
              key={item.symbol}
              type="button"
              role="listitem"
              onClick={() => {
                setActiveSymbol(item.symbol);
                onSelectSymbol?.(item.symbol);
              }}
              aria-current={isSelected ? 'true' : undefined}
              data-testid={`watchlist-row-${item.symbol}`}
              className={`flex min-h-[48px] w-full items-center justify-between gap-2 rounded-[8px] border px-2.5 py-2 text-left ${
                isSelected
                  ? 'border-accent bg-bg-overlay'
                  : 'border-transparent bg-bg-elevated hover:border-border-subtle'
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-bold tracking-wide text-text-primary">
                    {item.symbol}
                  </span>
                  <span className="rounded bg-bg-base px-1 py-0.5 text-[9px] font-semibold text-text-secondary">
                    {item.assetClass}
                  </span>
                </div>

                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px]">
                  {item.provenance.isMock ? (
                    <span
                      className="warn-striped-badge rounded-xs px-1 py-0.2 font-bold"
                      data-testid={`watchlist-source-${item.symbol}`}
                    >
                      {formatProvenanceLabel(item.provenance)}
                    </span>
                  ) : (
                    <span
                      className="rounded-xs border border-ok/40 bg-bg-base px-1 py-0.2 font-bold text-ok-text"
                      data-testid={`watchlist-source-${item.symbol}`}
                    >
                      {formatProvenanceLabel(item.provenance)}
                    </span>
                  )}
                  {feedState === 'HEALTHY' && (
                    <span
                      className="inline-flex items-center gap-0.5 text-ok-text"
                      data-testid={`watchlist-health-${item.symbol}`}
                    >
                      <CheckCircle2 className="h-2.5 w-2.5" aria-hidden="true" />
                      <span>HEALTHY</span>
                    </span>
                  )}
                  {feedState === 'MARKET_CLOSED' && (
                    <span
                      className="inline-flex items-center gap-0.5 text-neutral-text"
                      data-testid={`watchlist-health-${item.symbol}`}
                    >
                      <Moon className="h-2.5 w-2.5" aria-hidden="true" />
                      <span>MARKET_CLOSED</span>
                    </span>
                  )}
                  {feedState === 'STALE' && (
                    <span
                      className="inline-flex items-center gap-0.5 font-semibold text-warn-text"
                      data-testid={`watchlist-health-${item.symbol}`}
                    >
                      <AlertTriangle className="h-2.5 w-2.5" aria-hidden="true" />
                      <span>STALE</span>
                    </span>
                  )}
                </div>
              </div>

              <div className="shrink-0 text-right">
                <div className="tabular-nums text-xs font-semibold text-text-primary">
                  {item.lastPrice}
                </div>
                <div
                  className={`tabular-nums mt-0.5 text-[11px] font-medium ${
                    isPositive ? 'text-ok-text' : 'text-bear-text'
                  }`}
                >
                  {formatChangePct(item.change24hPct)}
                </div>
              </div>
            </button>
          );
        })}

        {filtered.length === 0 && (
          <div className="rounded-[8px] border border-border-subtle bg-bg-elevated p-3 text-center text-xs text-text-secondary">
            No matching symbols.
          </div>
        )}
      </div>
    </div>
  );
}
