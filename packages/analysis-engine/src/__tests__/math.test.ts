import { describe, expect, it } from 'vitest';
import {
  INTERNAL_PRICE_SCALE,
  canonicalizeJson,
  computeWilderAtrScaled,
  formatScaledBigInt,
  parseDecimalToScaledBigInt,
  resolveSmcParams,
  toScaledCandles,
} from '../math.js';
import type { Candle } from '@liqora/contracts';

function makeCandle(idx: number, open: string, high: string, low: string, close: string): Candle {
  const openTimeUtcMs = 1_780_000_000_000 + idx * 900_000;
  return {
    openTimeUtcMs,
    closeTimeUtcMs: openTimeUtcMs + 900_000,
    open,
    high,
    low,
    close,
    volume: '100.0',
    isClosed: true,
  };
}

describe('@liqora/analysis-engine scaled BigInt math & ATR', () => {
  it('parses and formats decimal strings without IEEE-754 float drift', () => {
    const a = parseDecimalToScaledBigInt('0.1', INTERNAL_PRICE_SCALE);
    const b = parseDecimalToScaledBigInt('0.2', INTERNAL_PRICE_SCALE);
    expect(formatScaledBigInt(a + b, 2)).toBe('0.30');

    const eur = parseDecimalToScaledBigInt('1.05429', INTERNAL_PRICE_SCALE);
    expect(formatScaledBigInt(eur, 5)).toBe('1.05429');

    const neg = parseDecimalToScaledBigInt('-12.345', INTERNAL_PRICE_SCALE);
    expect(formatScaledBigInt(neg, 3)).toBe('-12.345');
    expect(formatScaledBigInt(parseDecimalToScaledBigInt('42.6', INTERNAL_PRICE_SCALE), 0)).toBe(
      '43',
    );
    expect(formatScaledBigInt(123n, 6, 4)).toBe('0.012300');
    expect(() => parseDecimalToScaledBigInt('bad-num', INTERNAL_PRICE_SCALE)).toThrow();
  });

  it('resolves bounded parameters and canonicalizes JSON deterministically', () => {
    const resolved = resolveSmcParams({
      swingLookback: 99,
      atrPeriod: 2,
      bosBreak: 'wick',
      chochBreak: 'invalid',
      minDisplacementBodyAtr: Number.NaN,
      fvgMitigation: 'full_fill',
      priceScale: 5,
    });
    expect(resolved.swingLookback).toBe(10);
    expect(resolved.atrPeriod).toBe(7);
    expect(resolved.bosBreak).toBe('wick');
    expect(resolved.chochBreak).toBe('body_close');
    expect(resolved.minDisplacementBodyAtr).toBe(1.5);
    expect(resolved.fvgMitigation).toBe('full_fill');
    expect(resolved.priceScale).toBe(5);

    expect(canonicalizeJson({ b: 1, a: [true, null, { z: 2, y: undefined }] })).toBe(
      '{"a":[true,null,{"z":2}],"b":1}',
    );
  });

  it('computes Wilder RMA ATR strictly in scaled BigInt and guards zero-range bars', () => {
    const flatCandles = Array.from({ length: 16 }, (_, idx) =>
      makeCandle(idx, '100.00', '100.00', '100.00', '100.00'),
    );
    const flatScaled = toScaledCandles(flatCandles);
    const flatAtr = computeWilderAtrScaled(flatScaled, 14);
    expect(flatAtr).toHaveLength(16);
    for (const v of flatAtr) {
      expect(v).toBe(0n);
    }

    const candles = Array.from({ length: 16 }, (_, idx) =>
      makeCandle(idx, '100.00', '102.00', '100.00', '101.00'),
    );
    const scaled = toScaledCandles(candles);
    const atr = computeWilderAtrScaled(scaled, 14);
    // Range is constant 2.00 across all bars, so ATR converges to exact 2.00
    expect(formatScaledBigInt(atr[13] ?? 0n, 2)).toBe('2.00');
    expect(formatScaledBigInt(atr[15] ?? 0n, 2)).toBe('2.00');
  });
});
