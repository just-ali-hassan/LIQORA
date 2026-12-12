import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  SeriesAttachedParameter,
  Time,
  IChartApiBase,
} from 'lightweight-charts';
import type { ChartTheme } from '../theme/tokens.js';
import type { PlaceholderOverlayStyle, PlaceholderSmcOverlay } from './types.js';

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
  readonly hatchColor: string;
  readonly label: string;
  readonly alpha: number;
}

type ComputedItem = ComputedZoneRect | ComputedLineItem | ComputedBandItem;

function toChartTime(utcMs: number): Time {
  return Math.floor(utcMs / 1000) as Time;
}

function getStatusAlpha(status: PlaceholderSmcOverlay['status']): number {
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
  step = 10,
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
  style: PlaceholderOverlayStyle,
  theme: ChartTheme,
): { stroke: string; fill: string; dashed: boolean } {
  switch (style) {
    case 'zone_ob_bull':
      return {
        stroke: theme.overlays.obBullStroke,
        fill: theme.overlays.obBullFill,
        dashed: false,
      };
    case 'zone_ob_bear':
      return {
        stroke: theme.overlays.obBearStroke,
        fill: theme.overlays.obBearFill,
        dashed: false,
      };
    case 'zone_fvg_bull':
      return {
        stroke: theme.overlays.fvgBullStroke,
        fill: theme.overlays.fvgBullFill,
        dashed: false,
      };
    case 'zone_fvg_bear':
      return {
        stroke: theme.overlays.fvgBearStroke,
        fill: theme.overlays.fvgBearFill,
        dashed: false,
      };
    case 'zone_poi':
      return {
        stroke: theme.accent,
        fill: theme.overlays.fvgBullFill,
        dashed: false,
      };
    case 'line_liquidity':
      return { stroke: theme.overlays.liquidityStroke, fill: '', dashed: true };
    case 'line_bos':
      return { stroke: theme.overlays.bosStroke, fill: '', dashed: false };
    case 'line_choch':
      return { stroke: theme.overlays.chochStroke, fill: '', dashed: true };
    case 'line_entry':
      return { stroke: theme.textPrimary, fill: '', dashed: false };
    case 'line_sl':
      return { stroke: theme.bearCandle, fill: '', dashed: true };
    case 'line_tp':
      return { stroke: theme.bullCandle, fill: '', dashed: true };
    case 'band_killzone_asian':
      return {
        stroke: theme.overlays.placeholderStroke,
        fill: theme.overlays.killzoneAsian,
        dashed: false,
      };
    case 'band_killzone_london':
      return {
        stroke: theme.overlays.placeholderStroke,
        fill: theme.overlays.killzoneLondon,
        dashed: false,
      };
    case 'band_killzone_ny_am':
      return {
        stroke: theme.overlays.placeholderStroke,
        fill: theme.overlays.killzoneNyAm,
        dashed: false,
      };
    case 'band_killzone_silver':
      return {
        stroke: theme.overlays.placeholderStroke,
        fill: theme.overlays.killzoneSilverBullet,
        dashed: false,
      };
  }
}

class SmcPlaceholderPaneRenderer implements IPrimitivePaneRenderer {
  #items: readonly ComputedItem[] = [];
  #theme: ChartTheme | null = null;

  update(items: readonly ComputedItem[], theme: ChartTheme): void {
    this.#items = items;
    this.#theme = theme;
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
        const width = Math.max(4, right - left);
        context.save();
        context.globalAlpha = item.alpha;
        context.fillStyle = item.fill;
        context.fillRect(left, 0, width, mediaSize.height);
        drawDiagonalHatch(context, left, 0, width, mediaSize.height, item.hatchColor, 14);
        context.fillStyle = theme.textSecondary;
        context.font = '600 10px Inter, system-ui, sans-serif';
        context.fillText(item.label, left + 6, 16);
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
      let labelSlotOffset = 0;

      for (const item of this.#items) {
        if (item.kind === 'band') {
          continue;
        }

        if (item.kind === 'zone') {
          const left = Math.max(0, Math.min(item.x1, item.x2));
          const right = Math.min(mediaSize.width, Math.max(item.x1, item.x2));
          const top = Math.min(item.y1, item.y2);
          const bottom = Math.max(item.y1, item.y2);
          const width = Math.max(12, right - left);
          const height = Math.max(8, bottom - top);

          context.save();
          context.globalAlpha = item.alpha;
          context.fillStyle = item.fill;
          context.fillRect(left, top, width, height);
          drawDiagonalHatch(context, left, top, width, height, item.hatchColor, 8);
          context.strokeStyle = item.stroke;
          context.lineWidth = 1.25;
          context.strokeRect(left, top, width, height);

          context.font = '600 10px "JetBrains Mono", monospace';
          const textWidth = context.measureText(item.label).width;
          const badgeY = Math.max(12, top + 12);
          context.fillStyle = theme.surface;
          context.fillRect(left + 4, badgeY - 10, textWidth + 8, 13);
          context.fillStyle = theme.textPrimary;
          context.fillText(item.label, left + 8, badgeY);

          if (item.strikethrough) {
            context.beginPath();
            context.moveTo(left + 6, badgeY - 3);
            context.lineTo(left + 8 + textWidth, badgeY - 3);
            context.stroke();
          }
          context.restore();
          continue;
        }

        const left = Math.max(0, Math.min(item.x1, item.x2));
        const right = Math.min(mediaSize.width - 8, Math.max(item.x1, item.x2));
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
          const sx = Math.max(left + 12, right - 24);
          context.strokeStyle = item.stroke;
          context.lineWidth = 1.75;
          context.beginPath();
          context.moveTo(sx - 4, y - 4);
          context.lineTo(sx + 4, y + 4);
          context.moveTo(sx + 4, y - 4);
          context.lineTo(sx - 4, y + 4);
          context.stroke();
        }

        context.font = '600 10px "JetBrains Mono", monospace';
        const textWidth = context.measureText(item.label).width;
        const labelX = Math.max(6, Math.min(mediaSize.width - textWidth - 14, left + 6));
        const labelY = Math.max(14, y - 4 - (labelSlotOffset % 2) * 2);
        labelSlotOffset += 1;

        context.fillStyle = theme.surface;
        context.fillRect(labelX - 3, labelY - 10, textWidth + 6, 12);
        context.fillStyle = item.stroke;
        context.fillText(item.label, labelX, labelY);
        context.restore();
      }
    });
  }
}

class SmcPlaceholderPaneView implements IPrimitivePaneView {
  readonly #renderer = new SmcPlaceholderPaneRenderer();

  update(items: readonly ComputedItem[], theme: ChartTheme): void {
    this.#renderer.update(items, theme);
  }

  zOrder(): 'bottom' {
    return 'bottom';
  }

  renderer(): IPrimitivePaneRenderer {
    return this.#renderer;
  }
}

export class SmcPlaceholderPrimitive implements ISeriesPrimitive<Time> {
  #chart: IChartApiBase<Time> | null = null;
  #series: ISeriesApi<'Candlestick', Time> | null = null;
  #requestUpdate: (() => void) | null = null;
  #overlays: readonly PlaceholderSmcOverlay[] = [];
  #theme: ChartTheme;
  readonly #paneView = new SmcPlaceholderPaneView();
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

  setOverlaysAndTheme(overlays: readonly PlaceholderSmcOverlay[], theme: ChartTheme): void {
    this.#overlays = overlays;
    this.#theme = theme;
    this.updateAllViews();
    this.#requestUpdate?.();
  }

  updateAllViews(): void {
    if (!this.#chart || !this.#series) {
      this.#paneView.update([], this.#theme);
      return;
    }

    const timeScale = this.#chart.timeScale();
    const computed: ComputedItem[] = [];

    for (const overlay of this.#overlays) {
      const x1 = timeScale.timeToCoordinate(toChartTime(overlay.startUtcMs));
      const x2 = timeScale.timeToCoordinate(toChartTime(overlay.endUtcMs));
      if (x1 === null && x2 === null) {
        continue;
      }

      const resolvedX1 = x1 ?? 0;
      const resolvedX2 = x2 ?? resolvedX1 + 80;
      const colors = resolveStyleColors(overlay.style, this.#theme);
      const alpha = getStatusAlpha(overlay.status);

      if (overlay.layer === 'KILLZONES') {
        computed.push({
          kind: 'band',
          x1: resolvedX1,
          x2: resolvedX2,
          fill: colors.fill,
          hatchColor: this.#theme.overlays.placeholderStroke,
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
          hatchColor: this.#theme.overlays.placeholderStroke,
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

    this.#paneView.update(computed, this.#theme);
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.#paneViews;
  }
}
