import { createHash } from 'node:crypto';
import type { Candle, DecimalString } from '@liqora/contracts';
import {
  DEFAULT_SMC_BASELINE_PARAMS,
  type BreakMode,
  type FvgMitigationMode,
  type SmcBaselineParams,
} from './types.js';

/**
 * Fixed internal scaling exponent (`10^12`) for exact BigInt OHLC & ATR math.
 * Constant across all runs so prefix slices `[0..k]` never alter internal precision.
 */
export const INTERNAL_PRICE_SCALE = 12;

/**
 * Fixed multiplier denominator (`10^6`) for parameter ratios (e.g., `1.5`, `0.65`, `0.25`).
 */
export const PARAM_SCALE_DENOM = 1_000_000n;
export const PARAM_SCALE_DECIMALS = 6;

export interface ScaledCandleInternal {
  readonly index: number;
  readonly openTimeUtcMs: number;
  readonly closeTimeUtcMs: number;
  readonly openScaled: bigint;
  readonly highScaled: bigint;
  readonly lowScaled: bigint;
  readonly closeScaled: bigint;
  readonly displayScale: number;
  readonly raw: Candle;
}

export function absBigInt(value: bigint): bigint {
  return value < 0n ? -value : value;
}

export function maxBigInt(a: bigint, b: bigint): bigint {
  return a >= b ? a : b;
}

export function minBigInt(a: bigint, b: bigint): bigint {
  return a <= b ? a : b;
}

export function inferDecimalPlaces(value: string): number {
  const trimmed = value.trim();
  const dotIdx = trimmed.indexOf('.');
  if (dotIdx === -1) {
    return 0;
  }
  return trimmed.length - dotIdx - 1;
}

/**
 * Parses a canonical decimal string into a scaled `bigint` without IEEE-754 floating-point math.
 */
export function parseDecimalToScaledBigInt(
  value: string,
  scale: number = INTERNAL_PRICE_SCALE,
): bigint {
  const trimmed = value.trim();
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) {
    throw new Error(`Invalid canonical decimal string '${value}'`);
  }
  const negative = trimmed.startsWith('-');
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [intPartRaw, fracPartRaw = ''] = unsigned.split('.');
  const intPart = intPartRaw ?? '0';
  const padded = fracPartRaw.padEnd(scale + 1, '0');
  const mainFrac = padded.slice(0, scale);
  const roundDigit = padded.charCodeAt(scale) - 48;

  let scaled = BigInt(`${intPart}${mainFrac}` || '0');
  if (roundDigit >= 5) {
    scaled += 1n;
  }
  return negative ? -scaled : scaled;
}

/**
 * Formats an internally scaled `bigint` (`10^internalScale`) to a canonical `DecimalString`
 * with `targetScale` fractional digits (rounded half-up).
 */
export function formatScaledBigInt(
  scaled: bigint,
  targetScale: number,
  internalScale: number = INTERNAL_PRICE_SCALE,
): DecimalString {
  const clampedTarget = Math.max(0, Math.min(12, Math.trunc(targetScale)));
  let normalized = scaled;

  if (clampedTarget < internalScale) {
    const diff = internalScale - clampedTarget;
    const divisor = 10n ** BigInt(diff);
    const half = divisor / 2n;
    const negative = normalized < 0n;
    const abs = negative ? -normalized : normalized;
    const quotient = abs / divisor;
    const remainder = abs % divisor;
    const rounded = remainder >= half ? quotient + 1n : quotient;
    normalized = negative ? -rounded : rounded;
  } else if (clampedTarget > internalScale) {
    normalized = normalized * 10n ** BigInt(clampedTarget - internalScale);
  }

  if (clampedTarget === 0) {
    return normalized.toString();
  }

  const negative = normalized < 0n;
  const abs = negative ? -normalized : normalized;
  const raw = abs.toString().padStart(clampedTarget + 1, '0');
  const splitIdx = raw.length - clampedTarget;
  const intPart = raw.slice(0, splitIdx);
  const fracPart = raw.slice(splitIdx);
  return `${negative ? '-' : ''}${intPart}.${fracPart}`;
}

export function scaleParameterNumber(value: number): bigint {
  if (!Number.isFinite(value)) {
    return 0n;
  }
  const fixed = value.toFixed(PARAM_SCALE_DECIMALS);
  return parseDecimalToScaledBigInt(fixed, PARAM_SCALE_DECIMALS);
}

/**
 * Converts closed `Candle` records into internal scaled candles.
 * `displayScale` per bar depends strictly on that bar's own fields or `explicitScale`,
 * never on future bars.
 */
export function toScaledCandles(
  candles: readonly Candle[],
  explicitScale?: number,
): ScaledCandleInternal[] {
  return candles.map((raw, index) => {
    const barMaxScale = Math.max(
      inferDecimalPlaces(raw.open),
      inferDecimalPlaces(raw.high),
      inferDecimalPlaces(raw.low),
      inferDecimalPlaces(raw.close),
    );
    const displayScale =
      explicitScale !== undefined
        ? Math.max(0, Math.min(12, Math.trunc(explicitScale)))
        : Math.max(2, Math.min(12, barMaxScale));

    const openScaled = parseDecimalToScaledBigInt(raw.open, INTERNAL_PRICE_SCALE);
    const rawHighScaled = parseDecimalToScaledBigInt(raw.high, INTERNAL_PRICE_SCALE);
    const rawLowScaled = parseDecimalToScaledBigInt(raw.low, INTERNAL_PRICE_SCALE);
    const closeScaled = parseDecimalToScaledBigInt(raw.close, INTERNAL_PRICE_SCALE);

    // Ensure high >= low invariant even under malformed inputs
    const highScaled = maxBigInt(rawHighScaled, rawLowScaled);
    const lowScaled = minBigInt(rawHighScaled, rawLowScaled);

    return {
      index,
      openTimeUtcMs: raw.openTimeUtcMs,
      closeTimeUtcMs: raw.closeTimeUtcMs,
      openScaled,
      highScaled,
      lowScaled,
      closeScaled,
      displayScale,
      raw,
    };
  });
}

/**
 * Wilder's RMA Average True Range in scaled `BigInt` (`INTERNAL_PRICE_SCALE`).
 * Progressive SMA seed for `i < period - 1`, exact Wilder RMA for `i >= period - 1`.
 */
export function computeWilderAtrScaled(
  bars: readonly ScaledCandleInternal[],
  period: number,
): bigint[] {
  const atr: bigint[] = [];
  if (bars.length === 0) {
    return atr;
  }
  const safePeriod = Math.max(1, Math.trunc(period));
  const periodBig = BigInt(safePeriod);
  let trSum = 0n;
  let prevAtr = 0n;

  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i]!;
    const highLow = bar.highScaled - bar.lowScaled;
    let trueRange = highLow;
    if (i > 0) {
      const prevClose = bars[i - 1]!.closeScaled;
      const highPrevClose = absBigInt(bar.highScaled - prevClose);
      const lowPrevClose = absBigInt(bar.lowScaled - prevClose);
      trueRange = maxBigInt(highLow, maxBigInt(highPrevClose, lowPrevClose));
    }

    if (i < safePeriod - 1) {
      trSum += trueRange;
      const val = trSum / BigInt(i + 1);
      atr.push(val);
    } else if (i === safePeriod - 1) {
      trSum += trueRange;
      prevAtr = trSum / periodBig;
      atr.push(prevAtr);
    } else {
      prevAtr = (prevAtr * (periodBig - 1n) + trueRange) / periodBig;
      atr.push(prevAtr);
    }
  }

  return atr;
}

function clampFiniteNumber(raw: unknown, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, raw));
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.trunc(raw)));
}

function parseBreakMode(raw: unknown, fallback: BreakMode): BreakMode {
  return raw === 'wick' || raw === 'body_close' ? raw : fallback;
}

function parseFvgMitigation(raw: unknown, fallback: FvgMitigationMode): FvgMitigationMode {
  return raw === '50_pct_ce' || raw === 'full_fill' ? raw : fallback;
}

/**
 * Resolves and bounds-checks `SmcBaselineParams` from untyped `StrategyVersionSpec.params`.
 */
export function resolveSmcParams(rawParams: Record<string, unknown>): SmcBaselineParams {
  const base: SmcBaselineParams = {
    swingLookback: clampInt(
      rawParams['swingLookback'],
      DEFAULT_SMC_BASELINE_PARAMS.swingLookback,
      3,
      10,
    ),
    atrPeriod: clampInt(rawParams['atrPeriod'], DEFAULT_SMC_BASELINE_PARAMS.atrPeriod, 7, 30),
    bosBreak: parseBreakMode(rawParams['bosBreak'], DEFAULT_SMC_BASELINE_PARAMS.bosBreak),
    chochBreak: parseBreakMode(rawParams['chochBreak'], DEFAULT_SMC_BASELINE_PARAMS.chochBreak),
    minDisplacementBodyAtr: clampFiniteNumber(
      rawParams['minDisplacementBodyAtr'],
      DEFAULT_SMC_BASELINE_PARAMS.minDisplacementBodyAtr,
      0.8,
      3.0,
    ),
    minDisplacementBodyRatio: clampFiniteNumber(
      rawParams['minDisplacementBodyRatio'],
      DEFAULT_SMC_BASELINE_PARAMS.minDisplacementBodyRatio,
      0.5,
      0.9,
    ),
    minFvgAtrMultiple: clampFiniteNumber(
      rawParams['minFvgAtrMultiple'],
      DEFAULT_SMC_BASELINE_PARAMS.minFvgAtrMultiple,
      0.1,
      1.0,
    ),
    fvgMitigation: parseFvgMitigation(
      rawParams['fvgMitigation'],
      DEFAULT_SMC_BASELINE_PARAMS.fvgMitigation,
    ),
    obSelection: 'last_opposite_candle_before_displacement',
    liquidityEqualToleranceAtr: clampFiniteNumber(
      rawParams['liquidityEqualToleranceAtr'],
      DEFAULT_SMC_BASELINE_PARAMS.liquidityEqualToleranceAtr,
      0.05,
      0.3,
    ),
    maxActiveZonesPerType: clampInt(
      rawParams['maxActiveZonesPerType'],
      DEFAULT_SMC_BASELINE_PARAMS.maxActiveZonesPerType,
      3,
      20,
    ),
    maxSetupAgeBars: clampInt(
      rawParams['maxSetupAgeBars'],
      DEFAULT_SMC_BASELINE_PARAMS.maxSetupAgeBars,
      4,
      64,
    ),
  };

  if (typeof rawParams['priceScale'] === 'number' && Number.isFinite(rawParams['priceScale'])) {
    return {
      ...base,
      priceScale: clampInt(rawParams['priceScale'], 2, 0, 12),
    };
  }
  return base;
}

export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const entries: string[] = [];
  for (const key of keys) {
    const val = obj[key];
    if (val !== undefined) {
      entries.push(`${JSON.stringify(key)}:${canonicalizeJson(val)}`);
    }
  }
  return `{${entries.join(',')}}`;
}

export function computeAnalysisInputHash(payload: unknown): string {
  return createHash('sha256').update(canonicalizeJson(payload), 'utf8').digest('hex');
}
