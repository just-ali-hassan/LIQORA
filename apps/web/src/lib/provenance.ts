import type { DataProvenance, FeedState } from '@liqora/contracts';

export function formatProvenanceLabel(
  provenance: Pick<DataProvenance, 'source' | 'isMock'>,
): string {
  if (provenance.isMock) {
    return 'MOCK DATA';
  }
  if (provenance.source === 'binance-public') {
    return 'BINANCE PUBLIC';
  }
  return provenance.source.replace(/[-_]+/g, ' ').toUpperCase();
}

export function formatCompactProvenanceLabel(
  provenance: Pick<DataProvenance, 'source' | 'isMock'>,
): string {
  if (provenance.isMock) {
    return 'MOCK';
  }
  if (provenance.source === 'binance-public') {
    return 'BINANCE';
  }
  return provenance.source.replace(/[-_]+/g, ' ').toUpperCase();
}

export function formatMobileFeedLabel(feedState: FeedState): string {
  if (feedState === 'HEALTHY') {
    return 'OK';
  }
  if (feedState === 'MARKET_CLOSED') {
    return 'CLOSED';
  }
  return 'STALE';
}
