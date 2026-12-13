import { describe, expect, it } from 'vitest';
import type { AnalysisSnapshotPayload } from '@liqora/contracts';
import {
  DEFAULT_OVERLAY_VISIBILITY,
  OVERLAY_LAYER_KEYS,
  type OverlayVisibilityState,
} from '../types.js';
import { buildDeterministicOverlays, filterVisibleSmcOverlays } from '../smc-overlays.js';

function makeSnapshotFixture(): AnalysisSnapshotPayload {
  const now = Date.UTC(2026, 2, 9, 14, 0, 0);
  const hash64 = 'b'.repeat(64);
  const provenance = {
    source: 'binance-public',
    isMock: false,
    feedState: 'HEALTHY' as const,
    asOfUtcMs: now,
  };

  return {
    symbol: 'BTCUSDT',
    tf: '15m',
    provenance,
    strategyVersionId: '01J00000000000000000000001',
    evaluationNowUtc: now,
    inputHash: hash64,
    explanationMode: 'DETERMINISTIC_ONLY',
    atrLatest: '120.50',
    ltfBias: 'BULLISH',
    mtfConfluence: {
      htfBias: {
        overallBias: 'BULLISH',
        byTimeframe: { '1D': 'BULLISH', '4h': 'BULLISH', '1h': 'BULLISH' },
        confirmedCount: 3,
      },
      ltfBias: 'BULLISH',
      alignment: 'ALIGNED_BULLISH',
      alignedTimeframes: ['1D', '4h', '1h'],
      conflictingTimeframes: [],
      htfStructureCount: 4,
      htfPoiCount: 2,
      confluenceScore: 100,
    },
    overlays: [
      {
        id: 'ob_bull_1',
        kind: 'OB',
        label: 'Bull OB',
        isPlaceholder: false,
        status: 'ACTIVE',
        startUtcMs: now - 3600_000,
        endUtcMs: now,
        highPrice: '94200.00',
        lowPrice: '94000.00',
      },
      {
        id: 'ob_bear_mitigated',
        kind: 'OB',
        label: 'Bear OB',
        isPlaceholder: false,
        status: 'MITIGATED',
        startUtcMs: now - 7200_000,
        endUtcMs: now - 3600_000,
        highPrice: '94900.00',
        lowPrice: '94750.00',
      },
      {
        id: 'fvg_bull_1',
        kind: 'FVG',
        label: 'Bull FVG',
        isPlaceholder: false,
        status: 'ACTIVE',
        startUtcMs: now - 2700_000,
        endUtcMs: now,
        highPrice: '94400.00',
        lowPrice: '94280.00',
      },
      {
        id: 'pool_eqh_1',
        kind: 'LIQUIDITY',
        label: 'EQH (BSL)',
        isPlaceholder: false,
        status: 'ACTIVE',
        startUtcMs: now - 5400_000,
        endUtcMs: now,
        price: '95100.00',
      },
      {
        id: 'sweep_ssl_1',
        kind: 'LIQUIDITY',
        label: 'Sweep SSL',
        isPlaceholder: false,
        status: 'ACTIVE',
        startUtcMs: now - 1800_000,
        endUtcMs: now - 900_000,
        price: '93950.00',
      },
      {
        id: 'bos_bull_1',
        kind: 'BOS',
        label: 'BOS Bull',
        isPlaceholder: false,
        status: 'ACTIVE',
        startUtcMs: now - 1800_000,
        endUtcMs: now,
        price: '94550.00',
      },
      {
        id: 'choch_bear_1',
        kind: 'CHOCH',
        label: 'CHoCH Bear',
        isPlaceholder: false,
        status: 'MITIGATED',
        startUtcMs: now - 6300_000,
        endUtcMs: now - 4500_000,
        price: '94100.00',
      },
      {
        id: 'kz_ny_am',
        kind: 'KILLZONE',
        label: 'NY AM',
        isPlaceholder: false,
        status: 'ACTIVE',
        startUtcMs: now - 1800_000,
        endUtcMs: now,
      },
      {
        id: 'poi_sig_1',
        kind: 'POI',
        label: 'POI (A+ LONG)',
        isPlaceholder: false,
        status: 'ACTIVE',
        startUtcMs: now - 3600_000,
        endUtcMs: now,
        highPrice: '94200.00',
        lowPrice: '94000.00',
      },
      {
        id: 'entry_sig_1',
        kind: 'ENTRY_SL_TP',
        label: 'Entry LONG (A+)',
        isPlaceholder: false,
        status: 'ACTIVE',
        startUtcMs: now - 900_000,
        endUtcMs: now,
        price: '94200.00',
      },
      {
        id: 'sl_sig_1',
        kind: 'ENTRY_SL_TP',
        label: 'SL',
        isPlaceholder: false,
        status: 'ACTIVE',
        startUtcMs: now - 900_000,
        endUtcMs: now,
        price: '93950.00',
      },
      {
        id: 'tp1_sig_1',
        kind: 'ENTRY_SL_TP',
        label: 'TP1 (2.5R)',
        isPlaceholder: false,
        status: 'ACTIVE',
        startUtcMs: now - 900_000,
        endUtcMs: now,
        price: '94825.00',
      },
    ],
    activeSignal: null,
    grades: ['A+'],
    referenceLevels: [
      {
        id: 'ref_pdh_1',
        kind: 'PDH',
        price: '95200.00',
        periodKey: '2026-03-08',
        anchorTimeUtc: now - 86_400_000,
        confirmedAtUtc: now - 43_200_000,
      },
    ],
  };
}

describe('ChartingModule deterministic SMC/ICT overlays', () => {
  it('maps real AnalysisSnapshotPayload overlays & reference levels across all 7 layers with zero PLACEHOLDER labels', () => {
    const overlays = buildDeterministicOverlays(makeSnapshotFixture(), '15m');

    expect(overlays.length).toBeGreaterThanOrEqual(12);
    expect(overlays.every((o) => o.isPlaceholder === false)).toBe(true);
    expect(overlays.some((o) => o.label.includes('PLACEHOLDER'))).toBe(false);

    const presentLayers = new Set(overlays.map((o) => o.layer));
    for (const layerKey of OVERLAY_LAYER_KEYS) {
      expect(presentLayers.has(layerKey)).toBe(true);
    }

    // FVG uses diagonal hatch while OB & Killzones use solid/tint fills
    const fvg = overlays.find((o) => o.layer === 'FVG');
    const ob = overlays.find((o) => o.layer === 'OB');
    const kz = overlays.find((o) => o.layer === 'KILLZONES');
    expect(fvg?.hatched).toBe(true);
    expect(ob?.hatched).toBe(false);
    expect(kz?.hatched).toBe(false);

    // Reference level (PDH) included on LIQUIDITY layer
    expect(overlays.some((o) => o.style === 'line_reference' && o.label.startsWith('PDH'))).toBe(
      true,
    );
  });

  it('filters deterministic overlays cleanly for Hide All (O), individual layer toggles, and Active Only', () => {
    const overlays = buildDeterministicOverlays(makeSnapshotFixture(), '15m');

    const allVisible = filterVisibleSmcOverlays(overlays, DEFAULT_OVERLAY_VISIBILITY);
    expect(allVisible.length).toBe(overlays.length);

    const hiddenAll: OverlayVisibilityState = {
      ...DEFAULT_OVERLAY_VISIBILITY,
      hideAll: true,
    };
    expect(filterVisibleSmcOverlays(overlays, hiddenAll)).toEqual([]);

    const activeOnly: OverlayVisibilityState = {
      ...DEFAULT_OVERLAY_VISIBILITY,
      activeOnly: true,
    };
    const filteredActive = filterVisibleSmcOverlays(overlays, activeOnly);
    expect(filteredActive.length).toBeLessThan(overlays.length);
    expect(filteredActive.every((o) => o.status === 'active')).toBe(true);

    const withoutOb: OverlayVisibilityState = {
      ...DEFAULT_OVERLAY_VISIBILITY,
      layers: {
        ...DEFAULT_OVERLAY_VISIBILITY.layers,
        OB: false,
      },
    };
    const noOb = filterVisibleSmcOverlays(overlays, withoutOb);
    expect(noOb.some((o) => o.layer === 'OB')).toBe(false);
    expect(noOb.length).toBeGreaterThan(0);
  });
});
