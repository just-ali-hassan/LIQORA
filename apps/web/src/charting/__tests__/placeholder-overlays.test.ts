import { describe, expect, it } from 'vitest';
import type { Candle } from '@liqora/contracts';
import {
  DEFAULT_OVERLAY_VISIBILITY,
  OVERLAY_LAYER_KEYS,
  type OverlayVisibilityState,
} from '../types.js';
import {
  buildPlaceholderOverlays,
  filterVisiblePlaceholderOverlays,
} from '../placeholder-overlays.js';

function makeSampleCandles(count = 40): Candle[] {
  const start = Date.UTC(2026, 11, 11, 10, 0, 0);
  const stepMs = 15 * 60 * 1000;
  const candles: Candle[] = [];
  for (let i = 0; i < count; i += 1) {
    const open = 94000 + i * 25;
    const high = open + 60;
    const low = open - 45;
    const close = open + (i % 3 === 0 ? -15 : 30);
    candles.push({
      openTimeUtcMs: start + i * stepMs,
      closeTimeUtcMs: start + (i + 1) * stepMs,
      open: open.toFixed(2),
      high: high.toFixed(2),
      low: low.toFixed(2),
      close: close.toFixed(2),
      volume: '125.0000',
      isClosed: i < count - 1,
    });
  }
  return candles;
}

describe('ChartingModule placeholder SMC/ICT overlays', () => {
  it('builds deterministic Phase 1 PLACEHOLDER overlays covering all 7 toggleable layers', () => {
    const candles = makeSampleCandles(40);
    const overlays = buildPlaceholderOverlays(candles, 'BTCUSDT', '15m');

    expect(overlays.length).toBeGreaterThanOrEqual(7);
    expect(overlays.every((o) => o.isPlaceholder === true)).toBe(true);
    expect(overlays.every((o) => o.label.includes('PLACEHOLDER'))).toBe(true);

    const presentLayers = new Set(overlays.map((o) => o.layer));
    for (const layerKey of OVERLAY_LAYER_KEYS) {
      expect(presentLayers.has(layerKey)).toBe(true);
    }

    // Includes both active and mitigated items so Active Only filtering is verifiable
    expect(overlays.some((o) => o.status === 'active')).toBe(true);
    expect(overlays.some((o) => o.status === 'mitigated')).toBe(true);
  });

  it('filters overlays cleanly for Hide All (O), individual layer toggles, and Active Only', () => {
    const candles = makeSampleCandles(40);
    const overlays = buildPlaceholderOverlays(candles, 'ETHUSDT', '1h');

    const allVisible = filterVisiblePlaceholderOverlays(overlays, DEFAULT_OVERLAY_VISIBILITY);
    expect(allVisible.length).toBe(overlays.length);

    const hiddenAll: OverlayVisibilityState = {
      ...DEFAULT_OVERLAY_VISIBILITY,
      hideAll: true,
    };
    expect(filterVisiblePlaceholderOverlays(overlays, hiddenAll)).toEqual([]);

    const activeOnly: OverlayVisibilityState = {
      ...DEFAULT_OVERLAY_VISIBILITY,
      activeOnly: true,
    };
    const filteredActive = filterVisiblePlaceholderOverlays(overlays, activeOnly);
    expect(filteredActive.length).toBeGreaterThan(0);
    expect(filteredActive.every((o) => o.status === 'active')).toBe(true);

    const withoutOb: OverlayVisibilityState = {
      ...DEFAULT_OVERLAY_VISIBILITY,
      layers: {
        ...DEFAULT_OVERLAY_VISIBILITY.layers,
        OB: false,
      },
    };
    const noOb = filterVisiblePlaceholderOverlays(overlays, withoutOb);
    expect(noOb.some((o) => o.layer === 'OB')).toBe(false);
    expect(noOb.length).toBeGreaterThan(0);
  });
});
