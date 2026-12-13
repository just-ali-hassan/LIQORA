// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  type AnalysisSnapshotPayload,
  type Candle,
  type DataProvenance,
  type SafetyStateResponse,
  type SignalRecord,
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

function makeSignalFixture(
  symbol: string,
  tf: Timeframe,
  provenance: DataProvenance,
): SignalRecord {
  const now = Date.UTC(2026, 11, 10, 14, 0, 0);
  const hash64 = 'a'.repeat(64);
  return {
    id: '01J00000000000000000000100',
    provider: provenance.source,
    provenance,
    symbol,
    tf,
    candleOpenUtcMs: now - 900_000,
    strategyVersionId: '01J00000000000000000000001',
    direction: 'LONG',
    grade: 'A',
    evidence: {
      poiId: 'ob_bull_1',
      poiKind: 'OB',
      poiHighPrice: '94200.00',
      poiLowPrice: '94000.00',
      checklist: [
        {
          ruleKey: 'HTF_BIAS_ALIGNED',
          gateType: 'MANDATORY',
          passed: true,
          reason: 'Aligned with 1D/4h BULLISH bias',
          evidenceRefIds: ['bos_4h_1'],
        },
        {
          ruleKey: 'LIQUIDITY_SWEEP',
          gateType: 'CONFLUENCE',
          passed: true,
          reason: 'Swept SSL pool below 93980.00',
          evidenceRefIds: ['sweep_1'],
        },
        {
          ruleKey: 'DISPLACEMENT_STRUCTURE',
          gateType: 'CONFLUENCE',
          passed: true,
          reason: 'Confirmed bullish BOS + 1.8x ATR displacement',
          evidenceRefIds: ['bos_1'],
        },
        {
          ruleKey: 'UNMITIGATED_POI',
          gateType: 'MANDATORY',
          passed: true,
          reason: 'Active unmitigated Bull OB',
          evidenceRefIds: ['ob_bull_1'],
        },
        {
          ruleKey: 'ACTIVE_KILLZONE',
          gateType: 'CONFLUENCE',
          passed: false,
          reason: 'Outside active NY/London Killzone',
          evidenceRefIds: [],
        },
        {
          ruleKey: 'MIN_RR_SATISFIED',
          gateType: 'MANDATORY',
          passed: true,
          reason: 'R:R 2.50 >= 2.00 minimum gate',
          evidenceRefIds: ['ob_bull_1'],
        },
      ],
      passedRulesCount: 5,
      mandatoryPassed: true,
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
        htfStructureCount: 4,
        htfPoiCount: 2,
        confluenceScore: 92,
      },
      invalidationRule: 'Setup invalid if a 15m candle body closes below 93950.00',
      explanationMode: 'DETERMINISTIC_ONLY',
      status: 'PENDING_ENTRY',
      outcome: null,
      anchorTimeUtc: now - 1_800_000,
      confirmedAtUtc: now,
      activatedAtUtc: null,
      completedAtUtc: null,
      invalidatedAtUtc: null,
      expiredAtUtc: null,
      activeKillzones: [],
    },
    invalidationPrice: '93950.00',
    entryPrice: '94200.00',
    slPrice: '93950.00',
    tp1Price: '94825.00',
    tp2Price: '95075.00',
    rrRatio: 2.5,
    inputHash: hash64,
    explanationMode: 'DETERMINISTIC_ONLY',
    aiRationale: null,
    aiProvider: null,
    aiGeneratedUtcMs: null,
    createdUtcMs: now,
  };
}

function makeAnalysisSnapshotFixture(
  symbol: string,
  tf: Timeframe,
  provenance: DataProvenance,
  includeSignal = true,
): AnalysisSnapshotPayload {
  const now = Date.UTC(2026, 11, 10, 14, 0, 0);
  const signal =
    includeSignal && provenance.feedState === 'HEALTHY'
      ? makeSignalFixture(symbol, tf, provenance)
      : null;

  return {
    symbol,
    tf,
    provenance,
    strategyVersionId: '01J00000000000000000000001',
    evaluationNowUtc: now,
    inputHash: 'a'.repeat(64),
    explanationMode: 'DETERMINISTIC_ONLY',
    atrLatest: '140.00',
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
      htfStructureCount: 4,
      htfPoiCount: 2,
      confluenceScore: 92,
    },
    overlays: [
      {
        id: 'ob_bull_1',
        kind: 'OB',
        label: 'Bull OB',
        isPlaceholder: false,
        status: 'ACTIVE',
        startUtcMs: now - 3_600_000,
        endUtcMs: now,
        highPrice: '94200.00',
        lowPrice: '94000.00',
      },
      {
        id: 'ob_bear_mit',
        kind: 'OB',
        label: 'Bear OB',
        isPlaceholder: false,
        status: 'MITIGATED',
        startUtcMs: now - 7_200_000,
        endUtcMs: now - 3_600_000,
        highPrice: '94800.00',
        lowPrice: '94600.00',
      },
      {
        id: 'fvg_bull_1',
        kind: 'FVG',
        label: 'Bull FVG',
        isPlaceholder: false,
        status: 'ACTIVE',
        startUtcMs: now - 2_700_000,
        endUtcMs: now,
        highPrice: '94380.00',
        lowPrice: '94260.00',
      },
      {
        id: 'pool_eqh_1',
        kind: 'LIQUIDITY',
        label: 'EQH (BSL)',
        isPlaceholder: false,
        status: 'ACTIVE',
        startUtcMs: now - 5_400_000,
        endUtcMs: now,
        price: '95100.00',
      },
      {
        id: 'bos_bull_1',
        kind: 'BOS',
        label: 'BOS Bull',
        isPlaceholder: false,
        status: 'ACTIVE',
        startUtcMs: now - 1_800_000,
        endUtcMs: now,
        price: '94550.00',
      },
      {
        id: 'kz_ny_am',
        kind: 'KILLZONE',
        label: 'NY AM',
        isPlaceholder: false,
        status: 'ACTIVE',
        startUtcMs: now - 1_800_000,
        endUtcMs: now,
      },
      {
        id: 'poi_1',
        kind: 'POI',
        label: 'POI (A LONG)',
        isPlaceholder: false,
        status: 'ACTIVE',
        startUtcMs: now - 3_600_000,
        endUtcMs: now,
        highPrice: '94200.00',
        lowPrice: '94000.00',
      },
      {
        id: 'entry_1',
        kind: 'ENTRY_SL_TP',
        label: 'Entry LONG (A)',
        isPlaceholder: false,
        status: 'ACTIVE',
        startUtcMs: now - 900_000,
        endUtcMs: now,
        price: '94200.00',
      },
    ],
    activeSignal: signal,
    grades: signal ? [signal.grade] : [],
    referenceLevels: [],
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
      const prov = status.feeds[symbol] ?? status.feeds['BTCUSDT']!;
      const analysis = makeAnalysisSnapshotFixture(symbol, tf, prov);
      return okJson({
        snapshotVersion: 1,
        seq: 10,
        symbol,
        tf,
        provenance: prov,
        candles: buildMockCandles(symbol, tf),
        overlays: analysis.overlays,
        activeSignal: analysis.activeSignal,
      });
    }
    if (url.startsWith('/api/v1/analysis/latest')) {
      const parsed = new URL(url, 'http://127.0.0.1');
      const symbol = parsed.searchParams.get('symbol') ?? 'BTCUSDT';
      const tf = (parsed.searchParams.get('tf') ?? '15m') as Timeframe;
      const prov = status.feeds[symbol] ?? status.feeds['BTCUSDT']!;
      return okJson(makeAnalysisSnapshotFixture(symbol, tf, prov));
    }
    if (url.startsWith('/api/v1/signals/')) {
      return okJson(makeSignalFixture('BTCUSDT', '15m', status.feeds['BTCUSDT']!));
    }
    if (url.startsWith('/api/v1/signals')) {
      return okJson({
        items: [makeSignalFixture('BTCUSDT', '15m', status.feeds['BTCUSDT']!)],
        provenance: status.feeds['BTCUSDT']!,
      });
    }
    if (url === '/api/v1/settings/ui') {
      return okJson({ key: 'ui', schemaVersion: 1, value: DEFAULT_SETTINGS.ui, updatedUtcMs: 1 });
    }
    throw new Error(`Unhandled fetch in test: ${url}`);
  });
}

describe('LIQORA Slice 3C Chart Workspace, Deterministic Overlays & Honest Analysis Panel', () => {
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

    for (const sym of STARTER_SYMBOLS) {
      expect(await screen.findByTestId(`watchlist-row-${sym}`)).toBeInTheDocument();
    }
    expect(screen.getByTestId('mock-watermark')).toHaveTextContent('MOCK DATA');

    await user.click(screen.getByTestId('watchlist-row-EURUSD'));
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/market/candles?symbol=EURUSD&tf=15m'),
        expect.anything(),
      );
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/analysis/latest?symbol=EURUSD&tf=15m'),
        expect.anything(),
      );
    });
    expect(screen.getByTestId('active-symbol-label')).toHaveTextContent('EURUSD');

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

  it('renders deterministic SMC overlays without PLACEHOLDER labels, toggles Hide All (O) & Active Only, and shows live deterministic grade + checklist', async () => {
    const user = userEvent.setup();
    installBackendMocks('HEALTHY');

    render(<App />);
    await screen.findByTestId('watchlist-row-BTCUSDT');

    expect(screen.getByTestId('deterministic-smc-badge')).toHaveTextContent('DETERMINISTIC SMC');
    const summaryEl = screen.getByTestId('chart-overlay-summary');
    await waitFor(() => {
      expect(summaryEl).toHaveTextContent('8 visible deterministic overlays');
    });
    expect(document.body.textContent).not.toContain('PLACEHOLDER');

    await user.click(screen.getByTestId('overlay-toggle-OB'));
    expect(screen.getByTestId('overlay-toggle-OB')).toHaveAttribute('aria-pressed', 'false');
    expect(summaryEl).toHaveTextContent('6 visible deterministic overlays');

    fireEvent.keyDown(window, { key: 'o' });
    expect(screen.getByTestId('overlay-hide-all-btn')).toHaveAttribute('aria-pressed', 'true');
    expect(summaryEl).toHaveTextContent('0 visible deterministic overlays (Hidden)');

    fireEvent.keyDown(window, { key: 'o' });
    expect(screen.getByTestId('overlay-hide-all-btn')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('overlay-toggle-OB')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('overlay-toggle-FVG')).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByTestId('overlay-active-only-btn'));
    expect(screen.getByTestId('overlay-active-only-btn')).toHaveAttribute('aria-pressed', 'true');

    // Deterministic grade readout & honest AI block (`DETERMINISTIC ONLY` / `Phase 4`)
    const aiPanel = screen.getByTestId('ai-analysis-panel');
    expect(screen.getByTestId('analysis-panel-grade-badge')).toHaveTextContent('Grade: A');
    expect(screen.getByTestId('analysis-panel-rule-count')).toHaveTextContent('5 of 6 confirmed');
    expect(screen.getByTestId('ai-provider-badge')).toHaveTextContent('DETERMINISTIC ONLY');
    expect(aiPanel).toHaveTextContent('Phase 4');
    expect(aiPanel).toHaveTextContent('R:R = (TP1 − Entry) ÷ (Entry − SL) = 2.50');
    expect(screen.getByTestId('ai-caveat-footer')).toHaveTextContent(
      'Analysis only — not financial advice. No outcome is guaranteed. Verify independently before acting.',
    );

    expect(screen.getByTestId('mobile-bottom-sheet')).toBeInTheDocument();
  });

  it('displays STALE feed band and analysis stale warning when backend reports STALE scenario', async () => {
    installBackendMocks('STALE');
    render(<App />);

    expect(await screen.findByTestId('stale-feed-band')).toHaveTextContent(
      'STALE — data may be outdated, orders blocked',
    );
    expect(screen.getByTestId('analysis-stale-banner')).toBeInTheDocument();
    expect(screen.getByTestId('chart-canvas-container').className).toContain('opacity-70');
  });
});
