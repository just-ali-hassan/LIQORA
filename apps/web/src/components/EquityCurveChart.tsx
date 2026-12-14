import { useId, useMemo } from 'react';
import type { DisplayTimezone } from '@liqora/contracts';
import { formatTimestampInTimezone } from '../lib/timezone.js';

export interface EquityPointInput {
  readonly timeUtcMs: number;
  readonly equity: string;
  readonly drawdownPct: number;
}

export interface EquityCurveChartProps {
  readonly points: readonly EquityPointInput[];
  readonly initialBalance: string;
  readonly timezone: DisplayTimezone;
  readonly height?: number;
  readonly testId?: string;
}

export function EquityCurveChart({
  points,
  initialBalance,
  timezone,
  height = 200,
  testId = 'equity-curve-chart',
}: EquityCurveChartProps) {
  const gradientId = useId();
  const initialNum = Number(initialBalance) || 0;

  const chartModel = useMemo(() => {
    if (points.length === 0) {
      return null;
    }

    const width = 720;
    const padX = 16;
    const padTop = 14;
    const padBottom = 22;
    const plotW = width - padX * 2;
    const plotH = height - padTop - padBottom;

    const equities = points.map((p) => Number(p.equity));
    const allValues = [...equities, initialNum];
    const rawMin = Math.min(...allValues);
    const rawMax = Math.max(...allValues);
    const span = Math.max(1, rawMax - rawMin);
    const minVal = rawMin - span * 0.08;
    const maxVal = rawMax + span * 0.08;
    const range = Math.max(1, maxVal - minVal);

    const coords = points.map((p, idx) => {
      const x = points.length === 1 ? padX + plotW / 2 : padX + (idx / (points.length - 1)) * plotW;
      const val = Number(p.equity);
      const y = padTop + (1 - (val - minVal) / range) * plotH;
      return { x, y, val, timeUtcMs: p.timeUtcMs, drawdownPct: p.drawdownPct };
    });

    const linePath = coords
      .map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
      .join(' ');

    const baselineY = padTop + (1 - (initialNum - minVal) / range) * plotH;
    const lastCoord = coords[coords.length - 1]!;
    const firstCoord = coords[0]!;
    const areaPath =
      coords.length === 1
        ? `M ${padX} ${baselineY.toFixed(1)} L ${padX + plotW} ${baselineY.toFixed(1)}`
        : `${linePath} L ${lastCoord.x.toFixed(1)} ${(padTop + plotH).toFixed(1)} L ${firstCoord.x.toFixed(1)} ${(padTop + plotH).toFixed(1)} Z`;

    const isPositive = lastCoord.val >= initialNum;
    const maxDd = Math.max(...points.map((p) => p.drawdownPct));

    return {
      width,
      height,
      padX,
      plotW,
      baselineY,
      linePath,
      areaPath,
      coords,
      firstCoord,
      lastCoord,
      rawMin,
      rawMax,
      maxDd,
      isPositive,
    };
  }, [height, initialNum, points]);

  if (!chartModel) {
    return (
      <div
        className="flex h-44 items-center justify-center rounded-[10px] border border-border-subtle bg-bg-elevated p-4 text-xs text-text-secondary"
        data-testid={testId}
      >
        No equity points recorded for this simulation window.
      </div>
    );
  }

  const strokeColor = chartModel.isPositive ? 'var(--ok-text)' : 'var(--bear-text)';

  return (
    <div
      className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3"
      data-testid={testId}
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-semibold text-text-primary">Equity Curve (Simulated)</span>
          <span className="tabular-nums text-text-secondary">Start: ${initialNum.toFixed(2)}</span>
          <span
            className={`tabular-nums font-semibold ${
              chartModel.isPositive ? 'text-ok-text' : 'text-bear-text'
            }`}
          >
            Final: ${chartModel.lastCoord.val.toFixed(2)}
          </span>
        </div>
        <div className="tabular-nums flex items-center gap-3 text-text-secondary">
          <span>
            Range: ${chartModel.rawMin.toFixed(2)} – ${chartModel.rawMax.toFixed(2)}
          </span>
          <span>Max DD: {chartModel.maxDd.toFixed(2)}%</span>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${chartModel.width} ${chartModel.height}`}
        className="h-44 w-full overflow-visible"
        role="img"
        aria-label={`Simulated equity curve starting at ${initialNum.toFixed(2)} and ending at ${chartModel.lastCoord.val.toFixed(2)} with max drawdown ${chartModel.maxDd.toFixed(2)} percent`}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={strokeColor} stopOpacity="0.24" />
            <stop offset="100%" stopColor={strokeColor} stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {/* Baseline initial balance reference */}
        <line
          x1={chartModel.padX}
          y1={chartModel.baselineY}
          x2={chartModel.padX + chartModel.plotW}
          y2={chartModel.baselineY}
          stroke="var(--border-strong)"
          strokeDasharray="4 4"
          strokeWidth="1"
        />

        {chartModel.coords.length > 1 && (
          <path d={chartModel.areaPath} fill={`url(#${gradientId})`} />
        )}

        <path
          d={chartModel.linePath}
          fill="none"
          stroke={strokeColor}
          strokeWidth="2.25"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        <circle cx={chartModel.lastCoord.x} cy={chartModel.lastCoord.y} r="4" fill={strokeColor} />
      </svg>

      <div className="tabular-nums mt-1 flex items-center justify-between text-[11px] text-text-secondary">
        <span>{formatTimestampInTimezone(chartModel.firstCoord.timeUtcMs, timezone)}</span>
        <span>{points.length} bars</span>
        <span>{formatTimestampInTimezone(chartModel.lastCoord.timeUtcMs, timezone)}</span>
      </div>
    </div>
  );
}
