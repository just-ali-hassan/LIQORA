import { createHash } from 'node:crypto';
import type { DecimalString } from '@liqora/contracts';

/**
 * Fixed internal scaling exponent (`10^12`) for exact BigInt risk, sizing, and price math.
 */
export const INTERNAL_RISK_SCALE = 12;
export const SCALE_FACTOR = 10n ** BigInt(INTERNAL_RISK_SCALE);

const BPS_SCALE = 100n; // 1 bps = 100 in 1e-6 ratio
const BPS_DENOM = 1_000_000n;
const HALF_SPREAD_DENOM = 2_000_000n;

/**
 * 1.000000% = 1_000_000n (100% = 100_000_000n).
 */
export const PCT_PPM_UNIT = 1_000_000n;
export const PCT_100_PPM = 100_000_000n;

export function absBigInt(value: bigint): bigint {
  return value < 0n ? -value : value;
}

export function minBigInt(a: bigint, b: bigint): bigint {
  return a <= b ? a : b;
}

export function maxBigInt(a: bigint, b: bigint): bigint {
  return a >= b ? a : b;
}

/**
 * Attempts to parse a canonical decimal string into a scaled `bigint` without IEEE-754 floats.
 * Returns `null` on invalid input so callers can fail closed.
 */
export function tryParseDecimalToScaledBigInt(
  value: string,
  scale: number = INTERNAL_RISK_SCALE,
): bigint | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return null;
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
 * Parses a canonical decimal string into a scaled `bigint`, throwing on malformed strings.
 */
export function parseDecimalToScaledBigInt(
  value: string,
  scale: number = INTERNAL_RISK_SCALE,
): bigint {
  const parsed = tryParseDecimalToScaledBigInt(value, scale);
  if (parsed === null) {
    throw new Error(`Invalid canonical decimal string '${value}'`);
  }
  return parsed;
}

/**
 * Formats an internally scaled `bigint` (`10^internalScale`) to a canonical `DecimalString`
 * with `targetScale` fractional digits (half-up).
 */
export function formatScaledBigInt(
  scaled: bigint,
  targetScale: number,
  internalScale: number = INTERNAL_RISK_SCALE,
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

export function mulScaled(a: bigint, b: bigint): bigint {
  const prod = a * b;
  if (prod === 0n) {
    return 0n;
  }
  const negative = prod < 0n;
  const abs = negative ? -prod : prod;
  const rounded = (abs + SCALE_FACTOR / 2n) / SCALE_FACTOR;
  return negative ? -rounded : rounded;
}

export function divScaled(a: bigint, b: bigint): bigint {
  if (b === 0n || a === 0n) {
    return 0n;
  }
  const negative = a < 0n !== b < 0n;
  const absA = absBigInt(a);
  const absB = absBigInt(b);
  const quotient = (absA * SCALE_FACTOR + absB / 2n) / absB;
  return negative ? -quotient : quotient;
}

export function quantizeScaled(value: bigint, decimals: number): bigint {
  const clamped = Math.max(0, Math.min(INTERNAL_RISK_SCALE, Math.trunc(decimals)));
  if (clamped === INTERNAL_RISK_SCALE) {
    return value;
  }
  const step = 10n ** BigInt(INTERNAL_RISK_SCALE - clamped);
  const negative = value < 0n;
  const abs = absBigInt(value);
  const rem = abs % step;
  const rounded = rem >= step / 2n ? abs - rem + step : abs - rem;
  return negative ? -rounded : rounded;
}

export function quantizeCeilScaled(value: bigint, decimals: number): bigint {
  if (value <= 0n) {
    return 0n;
  }
  const clamped = Math.max(0, Math.min(INTERNAL_RISK_SCALE, Math.trunc(decimals)));
  if (clamped === INTERNAL_RISK_SCALE) {
    return value;
  }
  const step = 10n ** BigInt(INTERNAL_RISK_SCALE - clamped);
  const rem = value % step;
  return rem === 0n ? value : value - rem + step;
}

export function floorToDecimals(value: bigint, decimals: number): bigint {
  if (value <= 0n) {
    return 0n;
  }
  const clamped = Math.max(0, Math.min(INTERNAL_RISK_SCALE, Math.trunc(decimals)));
  if (clamped === INTERNAL_RISK_SCALE) {
    return value;
  }
  const step = 10n ** BigInt(INTERNAL_RISK_SCALE - clamped);
  return (value / step) * step;
}

export function pctToPpm(pct: number): bigint {
  if (!Number.isFinite(pct) || pct <= 0) {
    return 0n;
  }
  return BigInt(Math.round(pct * Number(PCT_PPM_UNIT)));
}

export function ratioToPpm(ratio: number): bigint {
  if (!Number.isFinite(ratio) || ratio <= 0) {
    return 0n;
  }
  return BigInt(Math.round(ratio * Number(PCT_PPM_UNIT)));
}

export function bpsToScaledInt(bps: number): bigint {
  if (!Number.isFinite(bps) || bps <= 0) {
    return 0n;
  }
  return BigInt(Math.round(bps * Number(BPS_SCALE)));
}

/**
 * Applies adverse spread + slippage buffer to an entry or stop-loss price.
 * - Entry BUY: higher (worse). Entry SELL: lower (worse).
 * - Stop-loss exit BUY (selling to close): lower (worse). Stop-loss exit SELL (buying to close): higher (worse).
 */
export function applyAdverseBufferToPrice(input: {
  readonly rawPriceScaled: bigint;
  readonly direction: 'WORSE_HIGH' | 'WORSE_LOW';
  readonly spreadBps: number;
  readonly slippageBps: number;
  readonly priceScale: number;
}): bigint {
  if (input.rawPriceScaled <= 0n) {
    return 0n;
  }
  const spreadScaled = bpsToScaledInt(input.spreadBps);
  const slippageScaled = bpsToScaledInt(input.slippageBps);
  const deltaScaled = spreadScaled + 2n * slippageScaled; // out of HALF_SPREAD_DENOM (2_000_000)

  const minTick = 10n ** BigInt(Math.max(0, INTERNAL_RISK_SCALE - input.priceScale));
  if (deltaScaled === 0n) {
    return maxBigInt(minTick, quantizeScaled(input.rawPriceScaled, input.priceScale));
  }

  if (input.direction === 'WORSE_HIGH') {
    const rawAdjusted =
      (input.rawPriceScaled * (HALF_SPREAD_DENOM + deltaScaled) + HALF_SPREAD_DENOM - 1n) /
      HALF_SPREAD_DENOM;
    return maxBigInt(minTick, quantizeCeilScaled(rawAdjusted, input.priceScale));
  }

  const factor = maxBigInt(1n, HALF_SPREAD_DENOM - deltaScaled);
  const rawAdjusted = (input.rawPriceScaled * factor) / HALF_SPREAD_DENOM;
  return maxBigInt(minTick, floorToDecimals(rawAdjusted, input.priceScale));
}

export function computeFeeScaled(input: {
  readonly priceScaled: bigint;
  readonly qtyScaled: bigint;
  readonly commissionBps: number;
  readonly moneyScale: number;
}): bigint {
  const commScaled = bpsToScaledInt(input.commissionBps);
  if (commScaled === 0n || input.priceScaled <= 0n || input.qtyScaled <= 0n) {
    return 0n;
  }
  const notional = mulScaled(input.priceScaled, input.qtyScaled);
  const rawFee = (notional * commScaled + BPS_DENOM - 1n) / BPS_DENOM;
  return quantizeCeilScaled(rawFee, input.moneyScale);
}

/**
 * Deterministic canonical JSON serializer (recursively sorted keys, omitting `undefined`).
 */
export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalizeJson(item))).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  const entries = keys.map((key) => `${JSON.stringify(key)}:${canonicalizeJson(record[key])}`);
  return `{${entries.join(',')}}`;
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}
