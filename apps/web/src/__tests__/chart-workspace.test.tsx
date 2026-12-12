// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  type Candle,
  type SafetyStateResponse,
  type SystemStatus,
  type Timeframe,
  type WatchlistItem,
} from '@liqora/contracts';
import { App } from '../App.js';

const STARTER_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XAUUSD', 'EURUSD', 'NAS100'] as const;

function buildMockCandles(symbol: string, tf: Timeframe, count = 48): Candle[] {
  const stepMs =
    tf === '15m'
      ? 15 * 60_000
      : tf === '1h'
        ? 60 * 60_000
        : tf === '4h'
          ? 4 * 60 * 60_000
          : 24 * 60 * 60_000;
  const basePrice =
    symbol === 'BTCUSDT'
      ? 94200
      : symbol === 'ETHUSDT'
        ? 3420
        : symbol === 'SOLUSDT'
          ? 214.5
          : symbol === 'XAUUSD'
            ? 2654
            : symbol === 'EURUSD'
              ? 1.0542
              : 21450;
  const decimals = symbol === 'EURUSD' ? 5 : 2;
  const startUtcMs = Date.UTC(2026, 11, 10, 0, 0, 0);
  const rows: Candle[] = [];
  for (let i = 0; i < count; i += 1) {
    const open = basePrice * (1 + (i - count / 2) * 0.0005);
    const close = open * (i % 2 === 0 ? 1.001 : 0.9992);
    const high = Math.max(open, close) * 1.0008;
    const low = Math.min(open, close) * 0.9992;
    rows.push({
      openTimeUtcMs: startUtcMs + i * stepMs,
      closeTimeUtcMs: startUtcMs + (i + 1) * stepMs,
      open: open.toFixed(decimals),
      high: high.toFixed(decimals),
      low: low.toFixed(decimals),
      close: close.toFixed(decimals),
      volume: '125.0000',
      isClosed: i < count - 1,
    });
  }
  return rows;
}

function buildMockWatchlist(
  feedState: 'HEALTHY' | 'STALE' | 'MARKET_CLOSED' = 'HEALTHY',
): WatchlistItem[] {
  const prices: Record<string, string> = {
    BTCUSDT: '94210.50',
    ETHUSDT: '3421.25',
    SOLUSDT: '214.80',
    XAUUSD: '2654.10',
    EURUSD: '1.05420',
    NAS100: '21452.00',
  };
  return STARTER_SYMBOLS.map((symbol, idx) => ({
    symbol,
    assetClass:
      symbol === 'XAUUSD'
        ? 'METAL'
        : symbol === 'EURUSD'
          ? 'FOREX'
          : symbol === 'NAS100'
            ? 'INDEX'
            : 'CRYPTO',
    lastPrice: prices[symbol] ?? '100.00',
    change24hPct: Number(((idx - 2) * 0.65).toFixed(2)),
    provenance: {
      source: 'mock-seeded',
      isMock: true,
      feedState:
        feedState === 'MARKET_CLOSED' &&
        (symbol === 'XAUUSD' || symbol === 'EURUSD' || symbol === 'NAS100')
          ? 'MARKET_CLOSED'
          : feedState === 'STALE'
            ? 'STALE'
            : 'HEALTHY',
      asOfUtcMs: 1_765_480_000_000,
    },
  }));
}

function createMockSystemStatus(
  feedState: 'HEALTHY' | 'STALE' | 'MARKET_CLOSED' = 'HEALTHY',
): SystemStatus {
  const feeds: SystemStatus['feeds'] = {};
  for (const item of buildMockWatchlist(feedState)) {
    feeds[item.symbol] = item.provenance;
  }
  return {
    mode: 'SIGNAL',
    liveTradingEnabled: false,
    autoTradingGate: false,
    emergencyStop: { engaged: false, closeOpenPositionsOnStop: false },
    watchdog: {
      status: feedState === 'STALE' ? 'DEGRADED' : 'OK',
      storageIntegrity: 'OK',
      aiStatus: 'DETERMINISTIC_ONLY',
    },
    feeds,
    lanModeEnabled: false,
  };
}

function createMockSafetyState(): SafetyStateResponse {
  const baseRisk = {
    scope: 'PAPER' as const,
    emergencyStopEngaged: false,
    emergencyStopReason: null,
    emergencyStopAtUtcMs: null,
    closeOpenPositionsOnStop: false,
    dailyRealizedPnl: '0.00',
    dailyLossPct: 0,
    dailyTradeCount: 0,
    dailyWindowDateUtc: '2026-12-12',
    weeklyRealizedPnl: '0.00',
    weeklyLossPct: 0,
    weeklyWindowStartUtc: '2026-12-07',
    consecutiveLosses: 0,
    tiltLocked: false,
    tiltLockReason: null,
    tiltCooldownUntilUtcMs: null,
    updatedUtcMs: 1_765_480_000_000,
  };
  return {
    mode: 'SIGNAL',
    liveTradingEnabled: false,
    autoTradingGate: false,
    paper: baseRisk,
    live: { ...baseRisk, scope: 'LIVE' },
  };
}

function okJson(data: unknown) {
  return new Response(
    JSON.stringify({
      ok: true,
      data,
      meta: {
        requestId: 'req_01JEZ9W8R0A7V5T4Q3N2M1K0J9',
        serverTimeUtcMs: 1_765_480_000_000,
      },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

class MockSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static latest: MockSocket | null = null;
  readonly sentFrames: string[] = [];
  readyState = MockSocket.OPEN;
  readonly #listeners = new Map<string, Set<(event: unknown) => void>>();

  constructor(public readonly url: string) {
    MockSocket.latest = this;
    queueMicrotask(() => {
      this.dispatch('open', {});
    });
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    let set = this.#listeners.get(type);
    if (!set) {
      set = new Set();
      this.#listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.#listeners.get(type)?.delete(listener);
  }

  send(data: string): void {
    this.sentFrames.push(data);
  }

  close(): void {
    this.readyState = MockSocket.CLOSED;
  }

  emitFrame(frame: unknown): void {
    this.dispatch('message', { data: JSON.stringify(frame) });
  }

  dispatch(type: string, event: unknown): void {
    for (const listener of this.#listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

function installBackendMocks(feedState: 'HEALTHY' | 'STALE' | 'MARKET_CLOSED' = 'HEALTHY') {
  const status = createMockSystemStatus(feedState);
  const safety = createMockSafetyState();
  const watchlist = buildMockWatchlist(feedState);

  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url === '/api/v1/system/status') {
      return okJson(status);
    }
    if (url === '/api/v1/safety/state') {
      return okJson(safety);
    }
    if (url === '/api/v1/settings') {
      return okJson({
        settings: DEFAULT_SETTINGS,
        providers: {
          gemini: { configured: false, permissionScope: 'none-phase1', lastVerifiedUtcMs: null },
          ollama: {
            configured: false,
            permissionScope: 'local-read-only',
            lastVerifiedUtcMs: null,
          },
          binancePublic: {
            configured: false,
            permissionScope: 'public-read-only-phase2',
            lastVerifiedUtcMs: null,
          },
          exnessMt5: { configured: false, permissionScope: 'disabled', lastVerifiedUtcMs: null },
          telegram: {
            configured: false,
            permissionScope: 'outbound-only-phase7',
            lastVerifiedUtcMs: null,
          },
        },
      });
    }
    if (url === '/api/v1/watchlist') {
      return okJson(watchlist);
    }
    if (url.startsWith('/api/v1/market/candles')) {
      const parsed = new URL(url, 'http://127.0.0.1');
      const symbol = parsed.searchParams.get('symbol') ?? 'BTCUSDT';
      const tf = (parsed.searchParams.get('tf') ?? '15m') as Timeframe;
      return okJson({
        symbol,
        tf,
        provenance: status.feeds[symbol] ?? status.feeds['BTCUSDT']!,
        candles: buildMockCandles(symbol, tf),
      });
    }
    if (url.startsWith('/api/v1/snapshots/market')) {
      const parsed = new URL(url, 'http://127.0.0.1');
      const symbol = parsed.searchParams.get('symbol') ?? 'BTCUSDT';
      const tf = (parsed.searchParams.get('tf') ?? '15m') as Timeframe;
      return okJson({
        snapshotVersion: 1,
        seq: 10,
        symbol,
        tf,
        provenance: status.feeds[symbol] ?? status.feeds['BTCUSDT']!,
        candles: buildMockCandles(symbol, tf),
        overlays: [],
        activeSignal: null,
      });
    }
    if (url === '/api/v1/settings/ui') {
      return okJson({ key: 'ui', schemaVersion: 1, value: DEFAULT_SETTINGS.ui, updatedUtcMs: 1 });
    }
    throw new Error(`Unhandled fetch in test: ${url}`);
  });
}

describe('LIQORA Slice 1D Chart Workspace, Watchlist, SMC Placeholders & Honest AI Panel', () => {
  const originalWebSocket = window.WebSocket;

  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState(null, '', '#/');
    MockSocket.latest = null;
    Object.defineProperty(window, 'WebSocket', {
      configurable: true,
      writable: true,
      value: MockSocket,
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    Object.defineProperty(window, 'WebSocket', {
      configurable: true,
      writable: true,
      value: originalWebSocket,
    });
  });

  it('loads 6-symbol watchlist, switches symbols & timeframes, receives /ws candle ticks, and never renders uppercase LIVE', async () => {
    const user = userEvent.setup();
    const fetchSpy = installBackendMocks('HEALTHY');

    render(<App />);

    // Watchlist displays all 6 starter symbols with MOCK badges
    for (const sym of STARTER_SYMBOLS) {
      expect(await screen.findByTestId(`watchlist-row-${sym}`)).toBeInTheDocument();
    }
    expect(screen.getByTestId('mock-watermark')).toHaveTextContent('MOCK DATA');

    // Switch to EURUSD via watchlist click
    await user.click(screen.getByTestId('watchlist-row-EURUSD'));
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/market/candles?symbol=EURUSD&tf=15m'),
        expect.anything(),
      );
    });
    expect(screen.getByTestId('active-symbol-label')).toHaveTextContent('EURUSD');

    // Timeframe segmented buttons + keyboard shortcuts 1/2/3/4
    await user.click(screen.getByTestId('tf-btn-4h'));
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/market/candles?symbol=EURUSD&tf=4h'),
        expect.anything(),
      );
    });

    fireEvent.keyDown(window, { key: '2' });
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/market/candles?symbol=EURUSD&tf=1h'),
        expect.anything(),
      );
    });

    // Live /ws delta updates active candle OHLCV HUD and watchlist price
    const ws = MockSocket.latest;
    expect(ws).not.toBeNull();
    const updatedBar: Candle = {
      openTimeUtcMs: Date.UTC(2026, 11, 10, 47, 0, 0),
      closeTimeUtcMs: Date.UTC(2026, 11, 10, 48, 0, 0),
      open: '1.05500',
      high: '1.05750',
      low: '1.05480',
      close: '1.05712',
      volume: '250.0000',
      isClosed: false,
    };
    act(() => {
      ws!.emitFrame({
        v: 1,
        kind: 'delta',
        topic: 'market:EURUSD:1h',
        seq: 11,
        snapshotVersion: 1,
        sentAtUtcMs: Date.UTC(2026, 11, 10, 47, 30, 0),
        data: {
          provenance: {
            source: 'mock-seeded',
            isMock: true,
            feedState: 'HEALTHY',
            asOfUtcMs: Date.UTC(2026, 11, 10, 47, 30, 0),
          },
          candle: updatedBar,
        },
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('ohlcv-hud')).toHaveTextContent('1.05712');
      expect(screen.getByTestId('watchlist-row-EURUSD')).toHaveTextContent('1.05712');
    });

    expect(document.body.textContent).not.toMatch(/\bLIVE\b/);
  });

  it('toggles 7 SMC placeholder layers, Hide All (O) remembering prior layers, Active Only, and renders honest AI panel', async () => {
    const user = userEvent.setup();
    installBackendMocks('HEALTHY');

    render(<App />);
    await screen.findByTestId('watchlist-row-BTCUSDT');

    // All 7 overlay toggles exist and summary reports PLACEHOLDER count
    const summaryEl = screen.getByTestId('chart-overlay-summary');
    expect(summaryEl).toHaveTextContent('PLACEHOLDER');

    await user.click(screen.getByTestId('overlay-toggle-OB'));
    expect(screen.getByTestId('overlay-toggle-OB')).toHaveAttribute('aria-pressed', 'false');

    // Hide All (O) hides all overlays, then pressing O again restores OB=false and others=true
    fireEvent.keyDown(window, { key: 'o' });
    expect(screen.getByTestId('overlay-hide-all-btn')).toHaveAttribute('aria-pressed', 'true');
    expect(summaryEl).toHaveTextContent('0 visible');

    fireEvent.keyDown(window, { key: 'o' });
    expect(screen.getByTestId('overlay-hide-all-btn')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('overlay-toggle-OB')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('overlay-toggle-FVG')).toHaveAttribute('aria-pressed', 'true');

    // Active Only toggle
    await user.click(screen.getByTestId('overlay-active-only-btn'));
    expect(screen.getByTestId('overlay-active-only-btn')).toHaveAttribute('aria-pressed', 'true');

    // Honest AI Analysis panel checks (`Planned — Phase 4`, zero fabricated signals, non-collapsible caveat)
    const aiPanel = screen.getByTestId('ai-analysis-panel');
    expect(aiPanel).toHaveTextContent('Planned — Phase 4');
    expect(aiPanel).toHaveTextContent('MOCK DATA — sample values');
    expect(aiPanel).toHaveTextContent('R:R = (TP − Entry) ÷ (Entry − SL)');
    expect(screen.getByTestId('ai-caveat-footer')).toHaveTextContent(
      'Analysis only — not financial advice. No outcome is guaranteed. Verify independently before acting.',
    );

    // Mobile Bottom Sheet controls exist and expose Analysis & Watchlist
    expect(screen.getByTestId('mobile-bottom-sheet')).toBeInTheDocument();
  });

  it('displays STALE feed band when backend reports STALE scenario', async () => {
    installBackendMocks('STALE');
    render(<App />);

    expect(await screen.findByTestId('stale-feed-band')).toHaveTextContent(
      'STALE — data may be outdated, orders blocked',
    );
    expect(screen.getByTestId('chart-canvas-container').className).toContain('opacity-70');
  });
});
