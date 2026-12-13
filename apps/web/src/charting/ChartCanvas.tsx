import { useEffect, useMemo, useRef } from 'react';
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  TickMarkType,
  createChart,
  type CandlestickData,
  type HistogramData,
  type IChartApi,
  type ISeriesApi,
  type MouseEventParams,
  type Time,
} from 'lightweight-charts';
import { AlertTriangle, Moon, RefreshCw } from 'lucide-react';
import type {
  Candle,
  DataProvenance,
  DisplayTimezone,
  Timeframe,
  UiTheme,
} from '@liqora/contracts';
import {
  formatChartAxisTime,
  formatChartDayLabel,
  formatTimestampInTimezone,
} from '../lib/timezone.js';
import { buildChartTheme, resolveThemeTokens } from '../theme/tokens.js';
import { SmcOverlayPrimitive } from './smc-overlay-primitive.js';
import type { CrosshairReadout, SmcChartOverlay } from './types.js';

export interface ChartCanvasProps {
  readonly symbol: string;
  readonly tf: Timeframe;
  readonly candles: readonly Candle[];
  readonly provenance: DataProvenance;
  readonly overlays: readonly SmcChartOverlay[];
  readonly theme: UiTheme;
  readonly colorBlindMode: boolean;
  readonly timezone: DisplayTimezone;
  readonly showVolume: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  readonly onRetry: () => void;
  readonly onCrosshairChange?: (readout: CrosshairReadout | null) => void;
}

function toChartTime(utcMs: number): Time {
  return Math.floor(utcMs / 1000) as Time;
}

function detectPricePrecision(candles: readonly Candle[]): number {
  const sample = candles.at(-1)?.close;
  if (!sample) {
    return 2;
  }
  const dot = sample.indexOf('.');
  if (dot < 0) {
    return 2;
  }
  return Math.min(8, Math.max(2, sample.length - dot - 1));
}

function toCandlestickPoint(candle: Candle): CandlestickData<Time> {
  return {
    time: toChartTime(candle.openTimeUtcMs),
    open: Number(candle.open),
    high: Number(candle.high),
    low: Number(candle.low),
    close: Number(candle.close),
  };
}

function toVolumePoint(candle: Candle, bullColor: string, bearColor: string): HistogramData<Time> {
  const isUp = Number(candle.close) >= Number(candle.open);
  return {
    time: toChartTime(candle.openTimeUtcMs),
    value: Number(candle.volume),
    color: isUp ? bullColor : bearColor,
  };
}

function canCreate2dCanvas(): boolean {
  if (typeof document === 'undefined') {
    return false;
  }
  if (typeof navigator !== 'undefined' && navigator.userAgent.toLowerCase().includes('jsdom')) {
    return false;
  }
  try {
    const probe = document.createElement('canvas');
    return typeof probe.getContext === 'function' && probe.getContext('2d') !== null;
  } catch {
    return false;
  }
}

export function ChartCanvas({
  symbol,
  tf,
  candles,
  provenance,
  overlays,
  theme,
  colorBlindMode,
  timezone,
  showVolume,
  loading,
  error,
  onRetry,
  onCrosshairChange,
}: ChartCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick', Time> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<'Histogram', Time> | null>(null);
  const primitiveRef = useRef<SmcOverlayPrimitive | null>(null);
  const candlesByTimeRef = useRef<Map<number, Candle>>(new Map());
  const prevSeriesKeyRef = useRef<string>('');
  const prevCountRef = useRef<number>(0);
  const prevFirstTimeRef = useRef<number>(0);
  const prevFirstCloseRef = useRef<string>('');
  const onCrosshairChangeRef = useRef(onCrosshairChange);
  useEffect(() => {
    onCrosshairChangeRef.current = onCrosshairChange;
  }, [onCrosshairChange]);

  const chartTheme = useMemo(() => buildChartTheme(theme, colorBlindMode), [theme, colorBlindMode]);
  const tokens = useMemo(() => resolveThemeTokens(theme, colorBlindMode), [theme, colorBlindMode]);

  // Create and tear down Lightweight Charts v5 instance cleanly
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !canCreate2dCanvas()) {
      return;
    }

    const initialRect = container.getBoundingClientRect();
    const chart = createChart(container, {
      width: Math.max(300, Math.floor(initialRect.width || 640)),
      height: Math.max(240, Math.floor(initialRect.height || 420)),
      layout: {
        background: { type: ColorType.Solid, color: chartTheme.background },
        textColor: chartTheme.textSecondary,
        fontFamily: 'Inter, system-ui, sans-serif',
        fontSize: 11,
        attributionLogo: true,
      },
      grid: {
        vertLines: { color: chartTheme.gridLine },
        horzLines: { color: chartTheme.gridLine },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: chartTheme.crosshair, labelBackgroundColor: chartTheme.surface },
        horzLine: { color: chartTheme.crosshair, labelBackgroundColor: chartTheme.surface },
      },
      rightPriceScale: {
        borderColor: chartTheme.gridLine,
      },
      timeScale: {
        borderColor: chartTheme.gridLine,
        timeVisible: true,
        secondsVisible: false,
      },
    });

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: chartTheme.bullCandle,
      downColor: chartTheme.bearCandle,
      borderUpColor: chartTheme.bullCandle,
      borderDownColor: chartTheme.bearCandle,
      wickUpColor: chartTheme.bullCandle,
      wickDownColor: chartTheme.bearCandle,
    });

    const volumeSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: 'volume',
      visible: showVolume,
    });
    chart.priceScale('volume').applyOptions({
      scaleMargins: { top: 0.82, bottom: 0 },
    });

    const primitive = new SmcOverlayPrimitive(chartTheme);
    candleSeries.attachPrimitive(primitive);

    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    volumeSeriesRef.current = volumeSeries;
    primitiveRef.current = primitive;
    prevSeriesKeyRef.current = '';
    prevCountRef.current = 0;
    prevFirstTimeRef.current = 0;

    const handleCrosshairMove = (param: MouseEventParams<Time>) => {
      if (!param.time || typeof param.time !== 'number') {
        onCrosshairChangeRef.current?.(null);
        return;
      }
      const matched = candlesByTimeRef.current.get(param.time * 1000);
      if (!matched) {
        onCrosshairChangeRef.current?.(null);
        return;
      }
      onCrosshairChangeRef.current?.({
        openTimeUtcMs: matched.openTimeUtcMs,
        open: matched.open,
        high: matched.high,
        low: matched.low,
        close: matched.close,
        volume: matched.volume,
        isUp: Number(matched.close) >= Number(matched.open),
        isFromCrosshair: true,
      });
    };
    chart.subscribeCrosshairMove(handleCrosshairMove);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (!entry) {
          return;
        }
        const width = Math.floor(entry.contentRect.width);
        const height = Math.floor(entry.contentRect.height);
        if (width > 0 && height > 0) {
          chart.applyOptions({ width, height });
        }
      });
      resizeObserver.observe(container);
    }

    const handleWindowResize = () => {
      const rect = container.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        chart.applyOptions({
          width: Math.floor(rect.width),
          height: Math.floor(rect.height),
        });
      }
    };
    window.addEventListener('resize', handleWindowResize);

    return () => {
      window.removeEventListener('resize', handleWindowResize);
      resizeObserver?.disconnect();
      chart.unsubscribeCrosshairMove(handleCrosshairMove);
      candleSeries.detachPrimitive(primitive);
      chart.remove();
      chartRef.current = null;
      candleSeriesRef.current = null;
      volumeSeriesRef.current = null;
      primitiveRef.current = null;
      prevSeriesKeyRef.current = '';
      prevCountRef.current = 0;
      prevFirstTimeRef.current = 0;
      prevFirstCloseRef.current = '';
    };
    // Intentionally run once on mount; theme/tz/data updates go through applyOptions & series APIs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync theme, color-blind palette, and display timezone without recreating chart instance
  useEffect(() => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    const volumeSeries = volumeSeriesRef.current;
    if (!chart || !candleSeries || !volumeSeries) {
      return;
    }

    chart.applyOptions({
      layout: {
        background: { type: ColorType.Solid, color: chartTheme.background },
        textColor: chartTheme.textSecondary,
        attributionLogo: true,
      },
      grid: {
        vertLines: { color: chartTheme.gridLine },
        horzLines: { color: chartTheme.gridLine },
      },
      crosshair: {
        vertLine: { color: chartTheme.crosshair, labelBackgroundColor: chartTheme.surface },
        horzLine: { color: chartTheme.crosshair, labelBackgroundColor: chartTheme.surface },
      },
      rightPriceScale: {
        borderColor: chartTheme.gridLine,
      },
      localization: {
        timeFormatter: (time: Time) => {
          if (typeof time !== 'number') {
            return String(time);
          }
          return formatTimestampInTimezone(time * 1000, timezone);
        },
      },
      timeScale: {
        borderColor: chartTheme.gridLine,
        tickMarkFormatter: (time: Time, tickMarkType: TickMarkType) => {
          if (typeof time !== 'number') {
            return '';
          }
          const utcMs = time * 1000;
          if (tickMarkType <= TickMarkType.DayOfMonth) {
            return formatChartDayLabel(utcMs, timezone);
          }
          return formatChartAxisTime(utcMs, timezone);
        },
      },
    });

    candleSeries.applyOptions({
      upColor: chartTheme.bullCandle,
      downColor: chartTheme.bearCandle,
      borderUpColor: chartTheme.bullCandle,
      borderDownColor: chartTheme.bearCandle,
      wickUpColor: chartTheme.bullCandle,
      wickDownColor: chartTheme.bearCandle,
    });

    volumeSeries.applyOptions({
      visible: showVolume,
    });
  }, [chartTheme, showVolume, timezone]);

  // Sync candle + volume data (setData on switch/reset, incremental update on live WS ticks)
  useEffect(() => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    const volumeSeries = volumeSeriesRef.current;

    const timeMap = new Map<number, Candle>();
    for (const c of candles) {
      timeMap.set(c.openTimeUtcMs, c);
    }
    candlesByTimeRef.current = timeMap;

    if (!chart || !candleSeries || !volumeSeries) {
      return;
    }

    const precision = detectPricePrecision(candles);
    const minMove = Number((1 / 10 ** precision).toFixed(precision));
    candleSeries.applyOptions({
      priceFormat: {
        type: 'price',
        precision,
        minMove,
      },
    });

    if (candles.length === 0) {
      candleSeries.setData([]);
      volumeSeries.setData([]);
      prevCountRef.current = 0;
      prevFirstTimeRef.current = 0;
      prevFirstCloseRef.current = '';
      return;
    }

    const seriesKey = `${symbol}:${tf}:${theme}:${colorBlindMode ? 'cb' : 'std'}`;
    const firstTime = candles[0]!.openTimeUtcMs;
    const firstClose = candles[0]!.close;
    const isIncremental =
      prevSeriesKeyRef.current === seriesKey &&
      prevFirstTimeRef.current === firstTime &&
      prevFirstCloseRef.current === firstClose &&
      prevCountRef.current > 0 &&
      (candles.length === prevCountRef.current || candles.length === prevCountRef.current + 1);

    if (isIncremental) {
      const latest = candles.at(-1)!;
      candleSeries.update(toCandlestickPoint(latest));
      volumeSeries.update(toVolumePoint(latest, tokens.accentTeal, tokens.neutralState));
    } else {
      candleSeries.setData(candles.map(toCandlestickPoint));
      volumeSeries.setData(
        candles.map((c) => toVolumePoint(c, tokens.accentTeal, tokens.neutralState)),
      );
      chart.priceScale('right').applyOptions({ autoScale: true });
      chart.timeScale().fitContent();
    }

    prevSeriesKeyRef.current = seriesKey;
    prevCountRef.current = candles.length;
    prevFirstTimeRef.current = firstTime;
    prevFirstCloseRef.current = firstClose;
  }, [candles, colorBlindMode, symbol, tf, theme, tokens.accentTeal, tokens.neutralState]);

  // Sync deterministic SMC/ICT primitive overlays
  useEffect(() => {
    const primitive = primitiveRef.current;
    if (!primitive) {
      return;
    }
    primitive.setOverlaysAndTheme(overlays, chartTheme, candles);
  }, [candles, chartTheme, overlays]);

  const isStale = provenance.feedState === 'STALE';
  const isClosed = provenance.feedState === 'MARKET_CLOSED';

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-bg-base"
      data-testid="chart-canvas-wrapper"
    >
      {/* STALE / MARKET_CLOSED top bands (`DESIGN.md §13`) */}
      {isStale && (
        <div
          role="status"
          data-testid="stale-feed-band"
          className="warn-striped-subtle z-20 flex items-center gap-2 border-b border-warn px-3 py-1.5 text-xs font-semibold"
        >
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>STALE — data may be outdated, orders blocked</span>
        </div>
      )}

      {!isStale && isClosed && (
        <div
          role="status"
          data-testid="market-closed-band"
          className="z-20 flex items-center gap-2 border-b border-border-subtle bg-bg-elevated px-3 py-1.5 text-xs font-medium text-neutral-text"
        >
          <Moon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>Market closed — scheduled session break</span>
        </div>
      )}

      {/* Main Chart Surface */}
      <div className="relative min-h-[260px] flex-1 overflow-hidden">
        {/* Lightweight Charts Canvas Host — touch-action: none strictly isolated here */}
        <div
          ref={containerRef}
          data-testid="chart-canvas-container"
          aria-label={`${symbol} ${tf} candlestick chart`}
          className={`h-full w-full touch-none transition-opacity ${
            isStale ? 'opacity-70' : 'opacity-100'
          }`}
        />

        {/* Centered non-interactive diagonal MOCK DATA watermark (`DESIGN.md §7`) */}
        {provenance.isMock && (
          <div
            aria-hidden="true"
            data-testid="mock-watermark"
            className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center overflow-hidden select-none"
          >
            <span className="-rotate-24 text-4xl font-extrabold tracking-[0.25em] text-text-primary opacity-[0.08] md:text-6xl">
              MOCK DATA
            </span>
          </div>
        )}

        {/* Loading Skeleton */}
        {loading && candles.length === 0 && (
          <div
            className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-bg-base/85 p-6"
            data-testid="chart-loading-skeleton"
          >
            <div className="flex h-24 items-end gap-2">
              <span className="h-10 w-2 rounded-xs bg-bg-overlay" />
              <span className="h-16 w-2 rounded-xs bg-bg-overlay" />
              <span className="h-12 w-2 rounded-xs bg-bg-overlay" />
              <span className="h-20 w-2 rounded-xs bg-bg-overlay" />
              <span className="h-14 w-2 rounded-xs bg-bg-overlay" />
            </div>
            <span className="text-xs font-medium text-text-secondary">
              Loading {symbol} ({tf}) candles...
            </span>
          </div>
        )}

        {/* Empty / Error State */}
        {!loading && candles.length === 0 && (
          <div
            className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-bg-base/90 p-6 text-center"
            data-testid="chart-empty-state"
          >
            <p className="text-sm font-medium text-text-primary">
              {error ?? `No candles available for ${symbol} (${tf}).`}
            </p>
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-[8px] border border-border-strong bg-bg-elevated px-4 py-2 text-xs font-semibold text-text-primary hover:bg-bg-overlay"
              data-testid="chart-retry-btn"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Retry</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
