import type { Timeframe } from '@liqora/contracts';

export const OVERLAY_LAYER_KEYS = [
  'OB',
  'FVG',
  'LIQUIDITY',
  'BOS_CHOCH',
  'POI',
  'ENTRY_SL_TP',
  'KILLZONES',
] as const;

export type OverlayLayerKey = (typeof OVERLAY_LAYER_KEYS)[number];

export interface OverlayLayerMeta {
  readonly key: OverlayLayerKey;
  readonly shortLabel: string;
  readonly label: string;
}

export const OVERLAY_LAYER_META: readonly OverlayLayerMeta[] = [
  { key: 'OB', shortLabel: 'OB', label: 'Order Blocks' },
  { key: 'FVG', shortLabel: 'FVG', label: 'Fair Value Gaps' },
  { key: 'LIQUIDITY', shortLabel: 'Liquidity', label: 'Liquidity (EQH/EQL)' },
  { key: 'BOS_CHOCH', shortLabel: 'BOS/CHoCH', label: 'Structure (BOS/CHoCH)' },
  { key: 'POI', shortLabel: 'POI', label: 'Points of Interest' },
  { key: 'ENTRY_SL_TP', shortLabel: 'Entry/SL/TP', label: 'Entry / SL / TP' },
  { key: 'KILLZONES', shortLabel: 'Killzones', label: 'ICT Killzones' },
];

export interface OverlayVisibilityState {
  readonly layers: Readonly<Record<OverlayLayerKey, boolean>>;
  readonly hideAll: boolean;
  readonly activeOnly: boolean;
  readonly showVolume: boolean;
}

export const DEFAULT_OVERLAY_VISIBILITY: OverlayVisibilityState = {
  layers: {
    OB: true,
    FVG: true,
    LIQUIDITY: true,
    BOS_CHOCH: true,
    POI: true,
    ENTRY_SL_TP: true,
    KILLZONES: true,
  },
  hideAll: false,
  activeOnly: false,
  showVolume: true,
};

export type SmcOverlayStatus = 'active' | 'mitigated' | 'invalidated';

export type SmcOverlayStyle =
  | 'zone_ob_bull'
  | 'zone_ob_bear'
  | 'zone_fvg_bull'
  | 'zone_fvg_bear'
  | 'zone_poi'
  | 'line_liquidity'
  | 'line_reference'
  | 'line_bos'
  | 'line_choch'
  | 'line_entry'
  | 'line_sl'
  | 'line_tp'
  | 'band_killzone_asian'
  | 'band_killzone_london'
  | 'band_killzone_ny_am'
  | 'band_killzone_ny_pm'
  | 'band_killzone_silver';

export interface SmcChartOverlay {
  readonly id: string;
  readonly layer: OverlayLayerKey;
  readonly style: SmcOverlayStyle;
  readonly label: string;
  readonly isPlaceholder: false;
  readonly status: SmcOverlayStatus;
  readonly startUtcMs: number;
  readonly endUtcMs: number;
  readonly highPrice?: number;
  readonly lowPrice?: number;
  readonly price?: number;
  readonly sweepMarker?: boolean;
  readonly hatched?: boolean;
}

export interface CrosshairReadout {
  readonly openTimeUtcMs: number;
  readonly open: string;
  readonly high: string;
  readonly low: string;
  readonly close: string;
  readonly volume: string;
  readonly isUp: boolean;
  readonly isFromCrosshair: boolean;
}

export interface ChartWorkspaceSelection {
  readonly symbol: string;
  readonly tf: Timeframe;
}
