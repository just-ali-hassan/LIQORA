import type {
  AnalysisReferenceLevel,
  AnalysisSnapshotPayload,
  ChartOverlayStatus,
  Timeframe,
} from '@liqora/contracts';
import type {
  OverlayVisibilityState,
  SmcChartOverlay,
  SmcOverlayStatus,
  SmcOverlayStyle,
} from './types.js';

function mapOverlayStatus(status: ChartOverlayStatus | undefined): SmcOverlayStatus {
  if (status === 'MITIGATED') {
    return 'mitigated';
  }
  if (status === 'INVALIDATED') {
    return 'invalidated';
  }
  return 'active';
}

function resolveKillzoneStyle(label: string): SmcOverlayStyle {
  const normalized = label.toLowerCase();
  if (normalized.includes('asian')) {
    return 'band_killzone_asian';
  }
  if (normalized.includes('london')) {
    return 'band_killzone_london';
  }
  if (normalized.includes('silver')) {
    return 'band_killzone_silver';
  }
  if (normalized.includes('ny pm')) {
    return 'band_killzone_ny_pm';
  }
  return 'band_killzone_ny_am';
}

function formatRefKind(kind: AnalysisReferenceLevel['kind']): string {
  switch (kind) {
    case 'ASIAN_HIGH':
      return 'Asian H';
    case 'ASIAN_LOW':
      return 'Asian L';
    default:
      return kind;
  }
}

/**
 * Converts deterministic Slice 3B `AnalysisSnapshotPayload` overlays and reference levels
 * into token-styled `SmcChartOverlay` primitives (`DESIGN.md §3.4, §8`).
 * Never emits Phase 1 `PLACEHOLDER` items.
 */
export function buildDeterministicOverlays(
  snapshot: AnalysisSnapshotPayload | null,
  tf: Timeframe,
): SmcChartOverlay[] {
  if (!snapshot) {
    return [];
  }

  const mapped: SmcChartOverlay[] = [];
  const endFallback = snapshot.evaluationNowUtc;

  for (const overlay of snapshot.overlays) {
    if (overlay.isPlaceholder) {
      continue;
    }

    const status = mapOverlayStatus(overlay.status);
    const startUtcMs = overlay.startUtcMs;
    const endUtcMs = overlay.endUtcMs ?? endFallback;

    switch (overlay.kind) {
      case 'OB': {
        const isBear = overlay.label.toLowerCase().includes('bear');
        const highPrice = overlay.highPrice !== undefined ? Number(overlay.highPrice) : undefined;
        const lowPrice = overlay.lowPrice !== undefined ? Number(overlay.lowPrice) : undefined;
        if (highPrice === undefined || lowPrice === undefined) {
          break;
        }
        mapped.push({
          id: overlay.id,
          layer: 'OB',
          style: isBear ? 'zone_ob_bear' : 'zone_ob_bull',
          label: `${overlay.label} ${tf}`,
          isPlaceholder: false,
          status,
          startUtcMs,
          endUtcMs,
          highPrice,
          lowPrice,
          hatched: false,
        });
        break;
      }
      case 'FVG': {
        const isBear = overlay.label.toLowerCase().includes('bear');
        const highPrice = overlay.highPrice !== undefined ? Number(overlay.highPrice) : undefined;
        const lowPrice = overlay.lowPrice !== undefined ? Number(overlay.lowPrice) : undefined;
        if (highPrice === undefined || lowPrice === undefined) {
          break;
        }
        mapped.push({
          id: overlay.id,
          layer: 'FVG',
          style: isBear ? 'zone_fvg_bear' : 'zone_fvg_bull',
          label: `${overlay.label} ${tf}`,
          isPlaceholder: false,
          status,
          startUtcMs,
          endUtcMs,
          highPrice,
          lowPrice,
          hatched: true,
        });
        break;
      }
      case 'LIQUIDITY': {
        if (overlay.price === undefined) {
          break;
        }
        const isSweep = overlay.label.toLowerCase().includes('sweep');
        const label = overlay.label.startsWith('EQ') ? `$$$ ${overlay.label}` : overlay.label;
        mapped.push({
          id: overlay.id,
          layer: 'LIQUIDITY',
          style: 'line_liquidity',
          label,
          isPlaceholder: false,
          status,
          startUtcMs,
          endUtcMs,
          price: Number(overlay.price),
          sweepMarker: isSweep,
        });
        break;
      }
      case 'BOS':
      case 'CHOCH': {
        if (overlay.price === undefined) {
          break;
        }
        mapped.push({
          id: overlay.id,
          layer: 'BOS_CHOCH',
          style: overlay.kind === 'CHOCH' ? 'line_choch' : 'line_bos',
          label: overlay.label,
          isPlaceholder: false,
          status,
          startUtcMs,
          endUtcMs,
          price: Number(overlay.price),
        });
        break;
      }
      case 'POI': {
        const highPrice = overlay.highPrice !== undefined ? Number(overlay.highPrice) : undefined;
        const lowPrice = overlay.lowPrice !== undefined ? Number(overlay.lowPrice) : undefined;
        if (highPrice === undefined || lowPrice === undefined) {
          break;
        }
        mapped.push({
          id: overlay.id,
          layer: 'POI',
          style: 'zone_poi',
          label: overlay.label,
          isPlaceholder: false,
          status,
          startUtcMs,
          endUtcMs,
          highPrice,
          lowPrice,
          hatched: false,
        });
        break;
      }
      case 'ENTRY_SL_TP': {
        if (overlay.price === undefined) {
          break;
        }
        const style: SmcOverlayStyle = overlay.id.startsWith('sl_')
          ? 'line_sl'
          : overlay.id.startsWith('tp')
            ? 'line_tp'
            : 'line_entry';
        mapped.push({
          id: overlay.id,
          layer: 'ENTRY_SL_TP',
          style,
          label: `${overlay.label} ${overlay.price}`,
          isPlaceholder: false,
          status,
          startUtcMs,
          endUtcMs,
          price: Number(overlay.price),
        });
        break;
      }
      case 'KILLZONE': {
        mapped.push({
          id: overlay.id,
          layer: 'KILLZONES',
          style: resolveKillzoneStyle(overlay.label),
          label: `${overlay.label} KZ`,
          isPlaceholder: false,
          status,
          startUtcMs,
          endUtcMs,
          hatched: false,
        });
        break;
      }
    }
  }

  // Keep latest confirmed reference level per kind (PDH, PDL, PWH, PWL, Asian High/Low)
  const latestRefByKind = new Map<AnalysisReferenceLevel['kind'], AnalysisReferenceLevel>();
  for (const ref of snapshot.referenceLevels) {
    const existing = latestRefByKind.get(ref.kind);
    if (!existing || ref.confirmedAtUtc >= existing.confirmedAtUtc) {
      latestRefByKind.set(ref.kind, ref);
    }
  }
  for (const ref of latestRefByKind.values()) {
    mapped.push({
      id: ref.id,
      layer: 'LIQUIDITY',
      style: 'line_reference',
      label: `${formatRefKind(ref.kind)} ${ref.price}`,
      isPlaceholder: false,
      status: 'active',
      startUtcMs: ref.anchorTimeUtc,
      endUtcMs: endFallback,
      price: Number(ref.price),
    });
  }

  return mapped;
}

export function filterVisibleSmcOverlays(
  overlays: readonly SmcChartOverlay[],
  visibility: OverlayVisibilityState,
): SmcChartOverlay[] {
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
