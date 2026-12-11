import { FEATURE_FLAGS } from '@liqora/contracts';

/**
 * Slice 1A backend scaffold placeholder.
 * Fastify HTTP server, MockMarketDataAdapter, and /ws hub will be implemented in Slice 1B.
 */
export function getBackendScaffoldInfo(): {
  readonly slice: '1A';
  readonly liveChartEnabled: boolean;
} {
  return {
    slice: '1A',
    liveChartEnabled: FEATURE_FLAGS.LIVE_CHART_MOCK.enabled,
  };
}
