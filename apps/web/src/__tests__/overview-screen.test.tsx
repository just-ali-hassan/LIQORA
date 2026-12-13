// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  type Candle,
  type MarketProviderInfo,
  type SafetyStateResponse,
  type SystemHealth,
  type SystemStatus,
  type Timeframe,
  type WatchlistItem,
} from '@liqora/contracts';
import { App } from '../App.js';

const STARTER_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XAUUSD', 'EURUSD', 'NAS100'] as const;
const CRYPTO_SYMBOLS = new Set(['BTCUSDT', 'ETHUSDT', 'SOLUSDT']);

function buildCandles(symbol: string, tf: Timeframe): Candle[] {
  const stepMs =
    tf === '15m'
      ? 15 * 60_000
      : tf === '1h'
        ? 60 * 60_000
        : tf === '4h'
          ? 4 * 60 * 60_000
          : 24 * 60 * 60_000;
  const startUtcMs = Date.UTC(2026, 11, 13, 0, 0, 0);
  const price = symbol === 'EURUSD' ? '1.05420' : '94210.50';
  return [
    {
      openTimeUtcMs: startUtcMs,
      closeTimeUtcMs: startUtcMs + stepMs,
      open: price,
      high: price,
      low: price,
      close: price,
      volume: '100.0000',
      isClosed: true,
    },
  ];
}

function buildMixedWatchlist(): WatchlistItem[] {
  const prices: Record<string, string> = {
    BTCUSDT: '94210.50',
    ETHUSDT: '3421.25',
    SOLUSDT: '214.80',
    XAUUSD: '2654.10',
    EURUSD: '1.05420',
    NAS100: '21452.00',
  };
  return STARTER_SYMBOLS.map((symbol, idx) => {
    const isBinance = CRYPTO_SYMBOLS.has(symbol);
    return {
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
      change24hPct: Number(((idx - 1) * 0.75).toFixed(2)),
      provenance: {
        source: isBinance ? 'binance-public' : 'mock-seeded',
        isMock: !isBinance,
        feedState: symbol === 'NAS100' ? 'MARKET_CLOSED' : 'HEALTHY',
        asOfUtcMs: Date.UTC(2026, 11, 13, 12, 0, 0),
      },
      readyTimeframes: ['15m', '1h', '4h', '1D'],
    };
  });
}

function createMixedSystemStatus(): SystemStatus {
  const feeds: SystemStatus['feeds'] = {};
  for (const item of buildMixedWatchlist()) {
    feeds[item.symbol] = item.provenance;
  }
  return {
    mode: 'SIGNAL',
    liveTradingEnabled: false,
    autoTradingGate: false,
    emergencyStop: { engaged: false, closeOpenPositionsOnStop: false },
    watchdog: {
      status: 'OK',
      storageIntegrity: 'OK',
      aiStatus: 'DETERMINISTIC_ONLY',
    },
    feeds,
    lanModeEnabled: false,
  };
}

function createMixedSystemHealth(): SystemHealth {
  return {
    status: 'OK',
    sqliteQuickCheck: 'ok',
    auditChainValid: true,
    auditCheckedRows: 6,
    auditLastSeq: 6,
    ringBufferKeys: 12,
    uptimeSec: 120,
    candleCache: {
      totalVerifiedCandles: 384,
      lastIngestedUtcMs: Date.UTC(2026, 11, 13, 12, 0, 0),
      bySymbol: { BTCUSDT: 128, ETHUSDT: 128, SOLUSDT: 128 },
    },
    binanceThrottler: {
      enabled: true,
      connected: true,
      usedWeight1m: 180,
      weightLimit1m: 6000,
      utilizationPct: 3.0,
      headroomPct: 97.0,
      backgroundPaused: false,
      retryAfterUntilUtcMs: null,
      queuedBackgroundCount: 0,
      lastBackfillUtcMs: Date.UTC(2026, 11, 13, 11, 59, 0),
    },
  };
}

function createMixedProviders(): MarketProviderInfo[] {
  return [
    {
      id: 'mock-seeded',
      provenance: 'MOCK',
      feedState: 'HEALTHY',
      configured: true,
      symbols: ['XAUUSD', 'EURUSD', 'NAS100'],
      capabilities: {
        supportedTimeframes: ['15m', '1h', '4h', '1D'],
        supportsLiveStream: true,
        hasScheduledClosures: true,
      },
    },
    {
      id: 'binance-public',
      provenance: 'VERIFIED',
      feedState: 'HEALTHY',
      configured: true,
      symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'],
      lastBackfillUtcMs: Date.UTC(2026, 11, 13, 11, 59, 0),
      capabilities: {
        supportedTimeframes: ['15m', '1h', '4h', '1D'],
        supportsLiveStream: true,
        hasScheduledClosures: false,
      },
    },
  ];
}

function createSafetyState(): SafetyStateResponse {
  const baseRisk = {
    scope: 'PAPER' as const,
    emergencyStopEngaged: false,
    emergencyStopReason: null,
    emergencyStopAtUtcMs: null,
    closeOpenPositionsOnStop: false,
    dailyRealizedPnl: '0.00',
    dailyLossPct: 0,
    dailyTradeCount: 0,
    dailyWindowDateUtc: '2026-12-13',
    weeklyRealizedPnl: '0.00',
    weeklyLossPct: 0,
    weeklyWindowStartUtc: '2026-12-07',
    consecutiveLosses: 0,
    tiltLocked: false,
    tiltLockReason: null,
    tiltCooldownUntilUtcMs: null,
    updatedUtcMs: Date.UTC(2026, 11, 13, 12, 0, 0),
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
        serverTimeUtcMs: Date.UTC(2026, 11, 13, 12, 0, 0),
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

  send(_data: string): void {}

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

describe('LIQORA Slice 2B Overview Screen & Mixed Provenance Badges', () => {
  const originalWebSocket = window.WebSocket;

  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState(null, '', '#/overview');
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

  it('renders System & Safety Posture, mixed BINANCE PUBLIC vs MOCK DATA snapshot cards, diagnostics, and opens symbol in Chart Workspace', async () => {
    const user = userEvent.setup();
    const status = createMixedSystemStatus();
    const health = createMixedSystemHealth();
    const providers = createMixedProviders();
    const watchlist = buildMixedWatchlist();
    const safety = createSafetyState();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/v1/system/status') return okJson(status);
      if (url === '/api/v1/system/health') return okJson(health);
      if (url === '/api/v1/market/providers') return okJson(providers);
      if (url === '/api/v1/safety/state') return okJson(safety);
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
              configured: true,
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
      if (url === '/api/v1/watchlist') return okJson(watchlist);
      if (url.startsWith('/api/v1/market/candles')) {
        const parsed = new URL(url, 'http://127.0.0.1');
        const symbol = parsed.searchParams.get('symbol') ?? 'BTCUSDT';
        const tf = (parsed.searchParams.get('tf') ?? '15m') as Timeframe;
        return okJson({
          symbol,
          tf,
          provenance: status.feeds[symbol]!,
          candles: buildCandles(symbol, tf),
        });
      }
      if (url.startsWith('/api/v1/analysis/latest')) {
        const parsed = new URL(url, 'http://127.0.0.1');
        const symbol = parsed.searchParams.get('symbol') ?? 'BTCUSDT';
        const tf = (parsed.searchParams.get('tf') ?? '15m') as Timeframe;
        return okJson({
          symbol,
          tf,
          provenance: status.feeds[symbol]!,
          strategyVersionId: '01J00000000000000000000001',
          evaluationNowUtc: Date.UTC(2026, 11, 13, 12, 0, 0),
          inputHash: 'a'.repeat(64),
          explanationMode: 'DETERMINISTIC_ONLY',
          atrLatest: '100.00',
          ltfBias: 'BULLISH',
          mtfConfluence: {
            htfBias: {
              overallBias: 'BULLISH',
              byTimeframe: { '1D': 'BULLISH', '4h': 'BULLISH', '1h': 'BULLISH' },
              confirmedCount: 3,
            },
            ltfBias: 'BULLISH',
            alignment: 'ALIGNED_BULLISH',
            alignedTimeframes: ['1D', '4h', '1h'],
            conflictingTimeframes: [],
            htfStructureCount: 2,
            htfPoiCount: 1,
            confluenceScore: 100,
          },
          overlays: [],
          activeSignal: null,
          grades: [],
          referenceLevels: [],
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(<App />);

    expect(await screen.findByTestId('overview-screen')).toBeInTheDocument();
    expect(screen.getByTestId('overview-mode-value')).toHaveTextContent('SIGNAL MODE');
    expect(screen.getByTestId('overview-estop-value')).toHaveTextContent('DISARMED');
    expect(screen.getByTestId('overview-livelock-value')).toHaveTextContent('EXEC LOCKED');
    expect(screen.getByTestId('overview-safety-posture')).toHaveTextContent(
      'LIVE_TRADING_ENABLED=false',
    );
    expect(screen.getByTestId('overview-feed-summary')).toHaveTextContent(
      '3 BINANCE PUBLIC · 3 MOCK DATA',
    );

    // Mixed provenance + FeedHealth across all 6 symbols
    for (const sym of ['BTCUSDT', 'ETHUSDT', 'SOLUSDT']) {
      expect(screen.getByTestId(`overview-source-${sym}`)).toHaveTextContent('BINANCE PUBLIC');
      expect(screen.getByTestId(`overview-health-${sym}`)).toHaveTextContent('HEALTHY');
    }
    for (const sym of ['XAUUSD', 'EURUSD', 'NAS100']) {
      expect(screen.getByTestId(`overview-source-${sym}`)).toHaveTextContent('MOCK DATA');
    }
    expect(screen.getByTestId('overview-health-NAS100')).toHaveTextContent('MARKET_CLOSED');
    expect(screen.getByTestId('overview-tf-readiness-BTCUSDT')).toHaveTextContent('15m1h4h1D');

    // Diagnostics card: SQLite candles cache, last backfill, throttler headroom
    expect(screen.getByTestId('diagnostics-candles-cache')).toHaveTextContent('384');
    expect(screen.getByTestId('diagnostics-throttler-headroom')).toHaveTextContent('97.0%');
    expect(screen.getByTestId('diagnostics-last-backfill')).toHaveTextContent('WS Connected');

    // /ws system_health delta trips BTCUSDT to STALE then recovers back to HEALTHY
    const ws = MockSocket.latest;
    expect(ws).not.toBeNull();
    act(() => {
      ws!.emitFrame({
        v: 1,
        kind: 'delta',
        topic: 'system_health',
        seq: 2,
        snapshotVersion: 1,
        sentAtUtcMs: Date.UTC(2026, 11, 13, 12, 1, 0),
        data: {
          status: 'DEGRADED',
          feeds: {
            ...status.feeds,
            BTCUSDT: {
              source: 'binance-public',
              isMock: false,
              feedState: 'STALE',
              asOfUtcMs: Date.UTC(2026, 11, 13, 12, 0, 0),
            },
          },
        },
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('overview-health-BTCUSDT')).toHaveTextContent('STALE');
      expect(screen.getByTestId('status-feed-chip')).toHaveTextContent('STALE');
    });

    act(() => {
      ws!.emitFrame({
        v: 1,
        kind: 'delta',
        topic: 'system_health',
        seq: 3,
        snapshotVersion: 1,
        sentAtUtcMs: Date.UTC(2026, 11, 13, 12, 2, 0),
        data: {
          status: 'OK',
          feeds: status.feeds,
        },
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('overview-health-BTCUSDT')).toHaveTextContent('HEALTHY');
    });

    // Click BTCUSDT card -> opens Chart Workspace with BINANCE PUBLIC badge and NO MOCK DATA watermark
    await user.click(screen.getByTestId('overview-card-BTCUSDT'));
    expect(await screen.findByTestId('chart-workspace-slot')).toBeInTheDocument();
    expect(screen.getByTestId('active-symbol-label')).toHaveTextContent('BTCUSDT');
    expect(screen.getByTestId('status-source-badge')).toHaveTextContent('BINANCE PUBLIC');
    expect(screen.getByTestId('chart-header-source-badge')).toHaveTextContent('BINANCE PUBLIC');
    expect(screen.queryByTestId('mock-watermark')).not.toBeInTheDocument();

    // Switch to XAUUSD in WatchlistRail -> MOCK DATA badge & watermark appear
    await user.click(screen.getByTestId('watchlist-row-XAUUSD'));
    await waitFor(() => {
      expect(screen.getByTestId('active-symbol-label')).toHaveTextContent('XAUUSD');
    });
    expect(screen.getByTestId('status-source-badge')).toHaveTextContent('MOCK DATA');
    expect(screen.getByTestId('chart-header-source-badge')).toHaveTextContent('MOCK DATA');
    expect(screen.getByTestId('mock-watermark')).toHaveTextContent('MOCK DATA');
  });
});
