import type { Candle, Timeframe } from '@liqora/contracts';

const FIFTEEN_MIN_MS = 15 * 60 * 1000;
const ONE_HOUR_MS = 60 * 60 * 1000;
const FOUR_HOUR_MS = 4 * 60 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

export function timeframeDurationMs(tf: Timeframe): number {
  switch (tf) {
    case '15m':
      return FIFTEEN_MIN_MS;
    case '1h':
      return ONE_HOUR_MS;
    case '4h':
      return FOUR_HOUR_MS;
    case '1D':
      return ONE_DAY_MS;
  }
}

export function alignToTimeframeStartUtc(utcMs: number, tf: Timeframe): number {
  const stepMs = timeframeDurationMs(tf);
  return Math.floor(utcMs / stepMs) * stepMs;
}

/**
 * Parses a decimal string into a scaled BigInt integer without floating-point arithmetic.
 */
export function parseDecimalToScaled(value: string, scale: number): bigint {
  const trimmed = value.trim();
  const negative = trimmed.startsWith('-');
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [intPartRaw, fracPartRaw = ''] = unsigned.split('.');
  const intPart = intPartRaw ?? '0';
  const paddedFrac = fracPartRaw.padEnd(scale, '0').slice(0, scale);
  const combined = `${intPart}${paddedFrac}`;
  const big = BigInt(combined.length === 0 ? '0' : combined);
  return negative ? -big : big;
}

/**
 * Formats a scaled BigInt integer into a fixed-precision decimal string.
 */
export function formatScaledToDecimal(scaled: bigint, scale: number): string {
  if (scale === 0) {
    return scaled.toString();
  }
  const negative = scaled < 0n;
  const abs = negative ? -scaled : scaled;
  const raw = abs.toString().padStart(scale + 1, '0');
  const splitIdx = raw.length - scale;
  const intPart = raw.slice(0, splitIdx);
  const fracPart = raw.slice(splitIdx);
  return `${negative ? '-' : ''}${intPart}.${fracPart}`;
}

/**
 * Mathematically aggregates `15m` base candles into `1h`, `4h`, or `1D` candles
 * using exact scaled integer math (`open = first.open`, `high = max(high)`,
 * `low = min(low)`, `close = last.close`, `volume = sum(volume)`).
 */
export function aggregate15mCandles(
  candles15m: readonly Candle[],
  targetTf: Timeframe,
  priceScale: number,
  volumeScale = 4,
): Candle[] {
  if (targetTf === '15m') {
    return [...candles15m];
  }

  const bucketDurationMs = timeframeDurationMs(targetTf);
  const buckets = new Map<number, Candle[]>();

  for (const bar of candles15m) {
    const bucketOpen = alignToTimeframeStartUtc(bar.openTimeUtcMs, targetTf);
    const list = buckets.get(bucketOpen);
    if (list) {
      list.push(bar);
    } else {
      buckets.set(bucketOpen, [bar]);
    }
  }

  const sortedOpenTimes = Array.from(buckets.keys()).sort((a, b) => a - b);
  const rolledUp: Candle[] = [];

  for (const bucketOpen of sortedOpenTimes) {
    const group = buckets.get(bucketOpen);
    if (!group || group.length === 0) {
      continue;
    }

    group.sort((a, b) => a.openTimeUtcMs - b.openTimeUtcMs);
    const first = group[0];
    const last = group.at(-1);
    if (!first || !last) {
      continue;
    }

    let maxHigh = parseDecimalToScaled(first.high, priceScale);
    let minLow = parseDecimalToScaled(first.low, priceScale);
    let totalVolume = 0n;

    for (const bar of group) {
      const h = parseDecimalToScaled(bar.high, priceScale);
      const l = parseDecimalToScaled(bar.low, priceScale);
      if (h > maxHigh) {
        maxHigh = h;
      }
      if (l < minLow) {
        minLow = l;
      }
      totalVolume += parseDecimalToScaled(bar.volume, volumeScale);
    }

    const bucketClose = bucketOpen + bucketDurationMs;
    const isClosed = last.closeTimeUtcMs >= bucketClose && last.isClosed;

    rolledUp.push({
      openTimeUtcMs: bucketOpen,
      closeTimeUtcMs: bucketClose,
      open: first.open,
      high: formatScaledToDecimal(maxHigh, priceScale),
      low: formatScaledToDecimal(minLow, priceScale),
      close: last.close,
      volume: formatScaledToDecimal(totalVolume, volumeScale),
      isClosed,
    });
  }

  return rolledUp;
}
