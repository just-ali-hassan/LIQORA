import { FEATURE_FLAGS } from '@liqora/contracts';

/**
 * Slice 1A web scaffold placeholder.
 * React, Vite, Tailwind PWA shell, and ChartingModule will be implemented in Slices 1C-1D.
 */
export function getWebScaffoldInfo(): {
  readonly slice: '1A';
  readonly liveChartEnabled: boolean;
} {
  return {
    slice: '1A',
    liveChartEnabled: FEATURE_FLAGS.LIVE_CHART_MOCK.enabled,
  };
}
