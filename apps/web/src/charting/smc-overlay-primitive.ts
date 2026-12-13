import type {
  IChartApiBase,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  SeriesAttachedParameter,
  Time,
} from 'lightweight-charts';
import type { Candle } from '@liqora/contracts';
import type { ChartTheme } from '../theme/tokens.js';
import type { SmcChartOverlay, SmcOverlayStyle } from './types.js';

type ChartCanvasTarget2D = Parameters<IPrimitivePaneRenderer['draw']>[0];

interface ComputedZoneRect {
  readonly kind: 'zone';
  readonly x1: number;
  readonly x2: number;
  readonly y1: number;
  readonly y2: number;
  readonly stroke: string;
  readonly fill: string;
  readonly hatchColor: string;
  readonly hatched: boolean;
  readonly lineWidth: number;
  readonly label: string;
  readonly alpha: number;
  readonly strikethrough: boolean;
}

interface ComputedLineItem {
  readonly kind: 'line';
  readonly x1: number;
  readonly x2: number;
  readonly y: number;
  readonly stroke: string;
  readonly dashed: boolean;
  readonly label: string;
  readonly alpha: number;
  readonly strikethrough: boolean;
  readonly sweepMarker: boolean;
}

interface ComputedBandItem {
  readonly kind: 'band';
  readonly x1: number;
  readonly x2: number;
  readonly fill: string;
  readonly label: string;
  readonly alpha: number;
}

type ComputedItem = ComputedZoneRect | ComputedLineItem | ComputedBandItem;

interface LabelBox {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

function toChartTime(utcMs: number): Time {
  return Math.floor(utcMs / 1000) as Time;
}

function getStatusAlpha(status: SmcChartOverlay['status']): number {
  if (status === 'mitigated') {
    return 0.4;
  }
  if (status === 'invalidated') {
    return 0.2;
  }
  return 1;
}

function drawDiagonalHatch(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string,
  step = 9,
): void {
  if (w <= 0 || h <= 0) {
    return;
  }
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  for (let offset = -h; offset < w + h; offset += step) {
    ctx.beginPath();
    ctx.moveTo(x + offset, y + h);
    ctx.lineTo(x + offset + h, y);
    ctx.stroke();
  }
  ctx.restore();
}

function resolveStyleColors(
  style: SmcOverlayStyle,
  theme: ChartTheme,
): { stroke: string; fill: string; dashed: boolean; lineWidth: number } {
  switch (style) {
    case 'zone_ob_bull':
      return {
        stroke: theme.overlays.obBullStroke,
        fill: theme.overlays.obBullFill,
        dashed: false,
        lineWidth: 1.25,
      };
    case 'zone_ob_bear':
      return {
        stroke: theme.overlays.obBearStroke,
        fill: theme.overlays.obBearFill,
        dashed: false,
        lineWidth: 1.25,
      };
    case 'zone_fvg_bull':
      return {
        stroke: theme.overlays.fvgBullStroke,
        fill: theme.overlays.fvgBullFill,
        dashed: false,
        lineWidth: 1.15,
      };
    case 'zone_fvg_bear':
      return {
        stroke: theme.overlays.fvgBearStroke,
        fill: theme.overlays.fvgBearFill,
        dashed: false,
        lineWidth: 1.15,
      };
    case 'zone_poi':
      return {
        stroke: theme.accent,
        fill: theme.overlays.poiFill,
        dashed: false,
        lineWidth: 1.5,
      };
    case 'line_liquidity':
      return { stroke: theme.overlays.liquidityStroke, fill: '', dashed: true, lineWidth: 1.2 };
    case 'line_reference':
      return { stroke: theme.overlays.referenceStroke, fill: '', dashed: true, lineWidth: 1 };
    case 'line_bos':
      return { stroke: theme.overlays.bosStroke, fill: '', dashed: false, lineWidth: 1 };
    case 'line_choch':
      return { stroke: theme.overlays.chochStroke, fill: '', dashed: true, lineWidth: 1.15 };
    case 'line_entry':
      return { stroke: theme.textPrimary, fill: '', dashed: false, lineWidth: 1.4 };
    case 'line_sl':
      return { stroke: theme.bearCandle, fill: '', dashed: true, lineWidth: 1.4 };
    case 'line_tp':
      return { stroke: theme.bullCandle, fill: '', dashed: true, lineWidth: 1.4 };
    case 'band_killzone_asian':
      return { stroke: '', fill: theme.overlays.killzoneAsian, dashed: false, lineWidth: 0 };
    case 'band_killzone_london':
      return { stroke: '', fill: theme.overlays.killzoneLondon, dashed: false, lineWidth: 0 };
    case 'band_killzone_ny_am':
      return { stroke: '', fill: theme.overlays.killzoneNyAm, dashed: false, lineWidth: 0 };
    case 'band_killzone_ny_pm':
      return { stroke: '', fill: theme.overlays.killzoneNyPm, dashed: false, lineWidth: 0 };
    case 'band_killzone_silver':
      return { stroke: '', fill: theme.overlays.killzoneSilverBullet, dashed: false, lineWidth: 0 };
  }
}

function boxesOverlap(a: LabelBox, b: LabelBox): boolean {
  return !(a.x2 < b.x1 || a.x1 > b.x2 || a.y2 < b.y1 || a.y1 > b.y2);
}

function resolveNonCollidingY(
  x: number,
  desiredY: number,
  width: number,
  height: number,
  placed: LabelBox[],
  maxHeight: number,
): number {
  let y = Math.max(height + 2, Math.min(maxHeight - 4, desiredY));
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const candidate: LabelBox = { x1: x, y1: y - height, x2: x + width, y2: y + 2 };
    if (!placed.some((existing) => boxesOverlap(candidate, existing))) {
      placed.push(candidate);
      return y;
    }
    y = Math.max(height + 2, y - (height + 3));
  }
  placed.push({ x1: x, y1: y - height, x2: x + width, y2: y + 2 });
  return y;
}

/**
 * Resolves a UTC ms timestamp onto an indexed candle coordinate so end timestamps
 * like `closeTimeUtcMs` (`open + duration - 1`) or future horizon align cleanly.
 */
function findNearestBarTimeUtc(candles: readonly Candle[], utcMs: number): number | null {
  if (candles.length === 0) {
    return null;
  }
  if (utcMs <= candles[0]!.openTimeUtcMs) {
    return candles[0]!.openTimeUtcMs;
  }
  const last = candles[candles.length - 1]!;
  if (utcMs >= last.openTimeUtcMs) {
    return last.openTimeUtcMs;
  }
  let lo = 0;
  let hi = candles.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const midOpen = candles[mid]!.openTimeUtcMs;
    if (midOpen === utcMs) {
      return midOpen;
    }
    if (midOpen < utcMs) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return candles[Math.max(0, hi)]!.openTimeUtcMs;
}

class SmcOverlayPaneRenderer implements IPrimitivePaneRenderer {
  #items: readonly ComputedItem[] = [];
  #theme: ChartTheme | null = null;
  #showLabels = true;

  update(items: readonly ComputedItem[], theme: ChartTheme, showLabels: boolean): void {
    this.#items = items;
    this.#theme = theme;
    this.#showLabels = showLabels;
  }

  drawBackground(target: ChartCanvasTarget2D): void {
    const theme = this.#theme;
    if (!theme) {
      return;
    }
    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      for (const item of this.#items) {
        if (item.kind !== 'band') {
          continue;
        }
        const left = Math.max(0, Math.min(item.x1, item.x2));
        const right = Math.min(mediaSize.width, Math.max(item.x1, item.x2));
        if (right <= 0 || left >= mediaSize.width) {
          continue;
        }
        const width = Math.max(4, right - left);
        context.save();
        context.globalAlpha = item.alpha;
        context.fillStyle = item.fill;
        context.fillRect(left, 0, width, mediaSize.height);
        if (this.#showLabels && width >= 28) {
          context.fillStyle = theme.textSecondary;
          context.font = '600 10px Inter, system-ui, sans-serif';
          context.fillText(item.label, left + 6, 16);
        }
        context.restore();
      }
    });
  }

  draw(target: ChartCanvasTarget2D): void {
    const theme = this.#theme;
    if (!theme) {
      return;
    }
    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      const placedLabels: LabelBox[] = [];

      for (const item of this.#items) {
        if (item.kind === 'band') {
          continue;
        }

        if (item.kind === 'zone') {
          const rawLeft = Math.min(item.x1, item.x2);
          const rawRight = Math.max(item.x1, item.x2);
          if (rawRight < 0 || rawLeft > mediaSize.width) {
            continue;
          }
          const left = Math.max(0, rawLeft);
          const right = Math.min(mediaSize.width, rawRight);
          const top = Math.min(item.y1, item.y2);
          const bottom = Math.max(item.y1, item.y2);
          const width = Math.max(10, right - left);
          const height = Math.max(6, bottom - top);

          context.save();
          context.globalAlpha = item.alpha;
          context.fillStyle = item.fill;
          context.fillRect(left, top, width, height);
          if (item.hatched) {
            drawDiagonalHatch(context, left, top, width, height, item.hatchColor, 8);
          }
          context.strokeStyle = item.stroke;
          context.lineWidth = item.lineWidth;
          context.strokeRect(left, top, width, height);

          if (this.#showLabels) {
            context.font = '600 10px "JetBrains Mono", monospace';
            const textWidth = context.measureText(item.label).width;
            const badgeX = Math.max(4, Math.min(mediaSize.width - textWidth - 12, left + 4));
            const badgeY = resolveNonCollidingY(
              badgeX,
              Math.max(13, top + 12),
              textWidth + 8,
              13,
              placedLabels,
              mediaSize.height,
            );
            context.fillStyle = theme.surface;
            context.fillRect(badgeX, badgeY - 10, textWidth + 8, 13);
            context.fillStyle = theme.textPrimary;
            context.fillText(item.label, badgeX + 4, badgeY);

            if (item.strikethrough) {
              context.beginPath();
              context.moveTo(badgeX + 2, badgeY - 3);
              context.lineTo(badgeX + 6 + textWidth, badgeY - 3);
              context.stroke();
            }
          }
          context.restore();
          continue;
        }

        const rawLeft = Math.min(item.x1, item.x2);
        const rawRight = Math.max(item.x1, item.x2);
        if (rawRight < 0 || rawLeft > mediaSize.width) {
          continue;
        }
        const left = Math.max(0, rawLeft);
        const right = Math.min(mediaSize.width - 6, rawRight);
        const y = item.y;

        context.save();
        context.globalAlpha = item.alpha;
        context.strokeStyle = item.stroke;
        context.lineWidth = 1.25;
        if (item.dashed) {
          context.setLineDash([4, 4]);
        }
        context.beginPath();
        context.moveTo(left, y);
        context.lineTo(Math.max(left + 16, right), y);
        context.stroke();
        context.setLineDash([]);

        if (item.sweepMarker) {
          const sx = Math.max(left + 12, right - 20);
          context.strokeStyle = item.stroke;
          context.lineWidth = 1.75;
          context.beginPath();
          context.moveTo(sx - 4, y - 4);
          context.lineTo(sx + 4, y + 4);
          context.moveTo(sx + 4, y - 4);
          context.lineTo(sx - 4, y + 4);
          context.stroke();
        }

        if (this.#showLabels) {
          context.font = '600 10px "JetBrains Mono", monospace';
          const textWidth = context.measureText(item.label).width;
          const labelX = Math.max(6, Math.min(mediaSize.width - textWidth - 14, left + 6));
          const labelY = resolveNonCollidingY(
            labelX - 3,
            Math.max(14, y - 4),
            textWidth + 6,
            12,
            placedLabels,
            mediaSize.height,
          );

          context.fillStyle = theme.surface;
          context.fillRect(labelX - 3, labelY - 10, textWidth + 6, 12);
          context.fillStyle = item.stroke;
          context.fillText(item.label, labelX, labelY);
        }
        context.restore();
      }
    });
  }
}

class SmcOverlayPaneView implements IPrimitivePaneView {
  readonly #renderer = new SmcOverlayPaneRenderer();

  update(items: readonly ComputedItem[], theme: ChartTheme, showLabels: boolean): void {
    this.#renderer.update(items, theme, showLabels);
  }

  zOrder(): 'bottom' {
    return 'bottom';
  }

  renderer(): IPrimitivePaneRenderer {
    return this.#renderer;
  }
}

export class SmcOverlayPrimitive implements ISeriesPrimitive<Time> {
  #chart: IChartApiBase<Time> | null = null;
  #series: ISeriesApi<'Candlestick', Time> | null = null;
  #requestUpdate: (() => void) | null = null;
  #overlays: readonly SmcChartOverlay[] = [];
  #candles: readonly Candle[] = [];
  #theme: ChartTheme;
  readonly #paneView = new SmcOverlayPaneView();
  readonly #paneViews: readonly IPrimitivePaneView[];

  constructor(initialTheme: ChartTheme) {
    this.#theme = initialTheme;
    this.#paneViews = [this.#paneView];
  }

  attached(param: SeriesAttachedParameter<Time, 'Candlestick'>): void {
    this.#chart = param.chart;
    this.#series = param.series;
    this.#requestUpdate = param.requestUpdate;
    this.updateAllViews();
  }

  detached(): void {
    this.#chart = null;
    this.#series = null;
    this.#requestUpdate = null;
  }

  setOverlaysAndTheme(
    overlays: readonly SmcChartOverlay[],
    theme: ChartTheme,
    candles: readonly Candle[],
  ): void {
    this.#overlays = overlays;
    this.#theme = theme;
    this.#candles = candles;
    this.updateAllViews();
    this.#requestUpdate?.();
  }

  updateAllViews(): void {
    if (!this.#chart || !this.#series || this.#candles.length === 0) {
      this.#paneView.update([], this.#theme, true);
      return;
    }

    const timeScale = this.#chart.timeScale();
    const visibleRange = timeScale.getVisibleLogicalRange();
    const visibleBars = visibleRange ? visibleRange.to - visibleRange.from : this.#candles.length;
    const showLabels = visibleBars <= 450;

    const computed: ComputedItem[] = [];

    for (const overlay of this.#overlays) {
      const startTime = findNearestBarTimeUtc(this.#candles, overlay.startUtcMs);
      const endTime = findNearestBarTimeUtc(this.#candles, overlay.endUtcMs);
      if (startTime === null || endTime === null) {
        continue;
      }

      const x1 = timeScale.timeToCoordinate(toChartTime(startTime));
      const x2 = timeScale.timeToCoordinate(toChartTime(endTime));
      if (x1 === null && x2 === null) {
        continue;
      }

      const resolvedX1 = x1 ?? 0;
      const resolvedX2 = x2 ?? resolvedX1 + 60;
      const colors = resolveStyleColors(overlay.style, this.#theme);
      const alpha = getStatusAlpha(overlay.status);

      if (overlay.layer === 'KILLZONES') {
        computed.push({
          kind: 'band',
          x1: resolvedX1,
          x2: resolvedX2,
          fill: colors.fill,
          label: overlay.label,
          alpha,
        });
        continue;
      }

      if (overlay.lowPrice !== undefined && overlay.highPrice !== undefined) {
        const y1 = this.#series.priceToCoordinate(overlay.highPrice);
        const y2 = this.#series.priceToCoordinate(overlay.lowPrice);
        if (y1 === null || y2 === null) {
          continue;
        }
        computed.push({
          kind: 'zone',
          x1: resolvedX1,
          x2: resolvedX2,
          y1,
          y2,
          stroke: colors.stroke,
          fill: colors.fill,
          hatchColor: colors.stroke,
          hatched: overlay.hatched === true,
          lineWidth: colors.lineWidth,
          label: overlay.label,
          alpha,
          strikethrough: overlay.status === 'invalidated',
        });
        continue;
      }

      if (overlay.price !== undefined) {
        const y = this.#series.priceToCoordinate(overlay.price);
        if (y === null) {
          continue;
        }
        computed.push({
          kind: 'line',
          x1: resolvedX1,
          x2: resolvedX2,
          y,
          stroke: colors.stroke,
          dashed: colors.dashed,
          label: overlay.label,
          alpha,
          strikethrough: overlay.status === 'invalidated',
          sweepMarker: overlay.sweepMarker === true,
        });
      }
    }

    this.#paneView.update(computed, this.#theme, showLabels);
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.#paneViews;
  }
}
