import type { Candle, Timeframe } from '@liqora/contracts';
import type { OverlayVisibilityState, PlaceholderSmcOverlay } from './types.js';

function formatOverlayPrice(price: number): string {
  if (price >= 1000) {
    return price.toFixed(2);
  }
  if (price >= 10) {
    return price.toFixed(2);
  }
  return price.toFixed(5);
}

/**
 * Generates deterministic Phase 1 `PLACEHOLDER` SMC/ICT overlay descriptors anchored
 * to the loaded candle array. Every item carries `isPlaceholder: true` and an explicit
 * `PLACEHOLDER` label until Phase 3 replaces this with the deterministic analysis engine.
 */
export function buildPlaceholderOverlays(
  candles: readonly Candle[],
  symbol: string,
  tf: Timeframe,
): PlaceholderSmcOverlay[] {
  if (candles.length < 12) {
    return [];
  }

  const windowStartIdx = Math.max(0, candles.length - 48);
  const slice = candles.slice(windowStartIdx);
  const lastCandle = slice.at(-1)!;
  const firstCandle = slice[0]!;

  const highs = slice.map((c) => Number(c.high));
  const lows = slice.map((c) => Number(c.low));
  const rangeHigh = Math.max(...highs);
  const rangeLow = Math.min(...lows);
  const span = Math.max(rangeHigh - rangeLow, Number(lastCandle.close) * 0.002);

  const idx = (fraction: number): Candle => {
    const clamped = Math.min(
      slice.length - 1,
      Math.max(0, Math.floor((slice.length - 1) * fraction)),
    );
    return slice[clamped]!;
  };

  const t0 = firstCandle.openTimeUtcMs;
  const tEnd = lastCandle.openTimeUtcMs;
  const tEarly = idx(0.22).openTimeUtcMs;
  const tMid = idx(0.52).openTimeUtcMs;
  const tLate = idx(0.75).openTimeUtcMs;

  const obBullLow = rangeLow + span * 0.14;
  const obBullHigh = rangeLow + span * 0.24;
  const obBearLow = rangeHigh - span * 0.22;
  const obBearHigh = rangeHigh - span * 0.12;

  const fvgBullLow = rangeLow + span * 0.34;
  const fvgBullHigh = rangeLow + span * 0.43;
  const fvgBearLow = rangeHigh - span * 0.4;
  const fvgBearHigh = rangeHigh - span * 0.33;

  const poiLow = rangeLow + span * 0.18;
  const poiHigh = rangeLow + span * 0.26;

  const eqhPrice = rangeHigh - span * 0.06;
  const eqlPrice = rangeLow + span * 0.07;
  const bosPrice = rangeLow + span * 0.68;
  const chochPrice = rangeLow + span * 0.48;

  const entryPrice = rangeLow + span * 0.24;
  const slPrice = rangeLow + span * 0.1;
  const tp1Price = rangeLow + span * 0.56;
  const tp2Price = rangeLow + span * 0.84;

  const kz1Start = idx(0.1).openTimeUtcMs;
  const kz1End = idx(0.24).openTimeUtcMs;
  const kz2Start = idx(0.45).openTimeUtcMs;
  const kz2End = idx(0.62).openTimeUtcMs;
  const kz3Start = idx(0.72).openTimeUtcMs;
  const kz3End = idx(0.86).openTimeUtcMs;

  return [
    {
      id: `${symbol}-${tf}-kz-london-placeholder`,
      layer: 'KILLZONES',
      style: 'band_killzone_london',
      label: 'London KZ · PLACEHOLDER',
      isPlaceholder: true,
      status: 'active',
      startUtcMs: kz1Start,
      endUtcMs: kz1End,
    },
    {
      id: `${symbol}-${tf}-kz-nyam-placeholder`,
      layer: 'KILLZONES',
      style: 'band_killzone_ny_am',
      label: 'NY AM KZ · PLACEHOLDER',
      isPlaceholder: true,
      status: 'active',
      startUtcMs: kz2Start,
      endUtcMs: kz2End,
    },
    {
      id: `${symbol}-${tf}-kz-sb-placeholder`,
      layer: 'KILLZONES',
      style: 'band_killzone_silver',
      label: 'Silver Bullet · PLACEHOLDER',
      isPlaceholder: true,
      status: 'mitigated',
      startUtcMs: kz3Start,
      endUtcMs: kz3End,
    },
    {
      id: `${symbol}-${tf}-ob-bull-placeholder`,
      layer: 'OB',
      style: 'zone_ob_bull',
      label: `OB ${tf} Bull · PLACEHOLDER`,
      isPlaceholder: true,
      status: 'active',
      startUtcMs: tEarly,
      endUtcMs: tEnd,
      lowPrice: obBullLow,
      highPrice: obBullHigh,
    },
    {
      id: `${symbol}-${tf}-ob-bear-placeholder`,
      layer: 'OB',
      style: 'zone_ob_bear',
      label: `OB ${tf} Bear (Mitigated) · PLACEHOLDER`,
      isPlaceholder: true,
      status: 'mitigated',
      startUtcMs: t0,
      endUtcMs: tLate,
      lowPrice: obBearLow,
      highPrice: obBearHigh,
    },
    {
      id: `${symbol}-${tf}-fvg-bull-placeholder`,
      layer: 'FVG',
      style: 'zone_fvg_bull',
      label: `FVG ${tf} (38% filled) · PLACEHOLDER`,
      isPlaceholder: true,
      status: 'active',
      startUtcMs: tMid,
      endUtcMs: tEnd,
      lowPrice: fvgBullLow,
      highPrice: fvgBullHigh,
    },
    {
      id: `${symbol}-${tf}-fvg-bear-placeholder`,
      layer: 'FVG',
      style: 'zone_fvg_bear',
      label: `FVG ${tf} Bear · PLACEHOLDER`,
      isPlaceholder: true,
      status: 'mitigated',
      startUtcMs: tEarly,
      endUtcMs: tLate,
      lowPrice: fvgBearLow,
      highPrice: fvgBearHigh,
    },
    {
      id: `${symbol}-${tf}-poi-placeholder`,
      layer: 'POI',
      style: 'zone_poi',
      label: 'POI · PLACEHOLDER',
      isPlaceholder: true,
      status: 'active',
      startUtcMs: tMid,
      endUtcMs: tEnd,
      lowPrice: poiLow,
      highPrice: poiHigh,
    },
    {
      id: `${symbol}-${tf}-liq-eqh-placeholder`,
      layer: 'LIQUIDITY',
      style: 'line_liquidity',
      label: '$$$ EQH · PLACEHOLDER',
      isPlaceholder: true,
      status: 'active',
      startUtcMs: tEarly,
      endUtcMs: tEnd,
      price: eqhPrice,
      sweepMarker: true,
    },
    {
      id: `${symbol}-${tf}-liq-eql-placeholder`,
      layer: 'LIQUIDITY',
      style: 'line_liquidity',
      label: '$$$ EQL · PLACEHOLDER',
      isPlaceholder: true,
      status: 'mitigated',
      startUtcMs: t0,
      endUtcMs: tLate,
      price: eqlPrice,
    },
    {
      id: `${symbol}-${tf}-bos-placeholder`,
      layer: 'BOS_CHOCH',
      style: 'line_bos',
      label: 'BOS · PLACEHOLDER',
      isPlaceholder: true,
      status: 'active',
      startUtcMs: tMid,
      endUtcMs: tEnd,
      price: bosPrice,
    },
    {
      id: `${symbol}-${tf}-choch-placeholder`,
      layer: 'BOS_CHOCH',
      style: 'line_choch',
      label: 'CHoCH · PLACEHOLDER',
      isPlaceholder: true,
      status: 'mitigated',
      startUtcMs: tEarly,
      endUtcMs: tLate,
      price: chochPrice,
    },
    {
      id: `${symbol}-${tf}-entry-placeholder`,
      layer: 'ENTRY_SL_TP',
      style: 'line_entry',
      label: `ENTRY ${formatOverlayPrice(entryPrice)} · PLACEHOLDER`,
      isPlaceholder: true,
      status: 'active',
      startUtcMs: tLate,
      endUtcMs: tEnd,
      price: entryPrice,
    },
    {
      id: `${symbol}-${tf}-sl-placeholder`,
      layer: 'ENTRY_SL_TP',
      style: 'line_sl',
      label: `SL ${formatOverlayPrice(slPrice)} · PLACEHOLDER`,
      isPlaceholder: true,
      status: 'active',
      startUtcMs: tLate,
      endUtcMs: tEnd,
      price: slPrice,
    },
    {
      id: `${symbol}-${tf}-tp1-placeholder`,
      layer: 'ENTRY_SL_TP',
      style: 'line_tp',
      label: `TP1 ${formatOverlayPrice(tp1Price)} · PLACEHOLDER`,
      isPlaceholder: true,
      status: 'active',
      startUtcMs: tLate,
      endUtcMs: tEnd,
      price: tp1Price,
    },
    {
      id: `${symbol}-${tf}-tp2-placeholder`,
      layer: 'ENTRY_SL_TP',
      style: 'line_tp',
      label: `TP2 ${formatOverlayPrice(tp2Price)} · PLACEHOLDER`,
      isPlaceholder: true,
      status: 'active',
      startUtcMs: tLate,
      endUtcMs: tEnd,
      price: tp2Price,
    },
  ];
}

export function filterVisiblePlaceholderOverlays(
  overlays: readonly PlaceholderSmcOverlay[],
  visibility: OverlayVisibilityState,
): PlaceholderSmcOverlay[] {
  if (visibility.hideAll) {
    return [];
  }
  return overlays.filter((item) => {
    if (!visibility.layers[item.layer]) {
      return false;
    }
    if (visibility.activeOnly && item.status !== 'active') {
      return false;
    }
    return true;
  });
}
