import type { Candle, ChartOverlay } from '@liqora/contracts';

/**
 * Pure deterministic analysis engine contract (Phase 1A stub; Phase 3 implements SMC/ICT math).
 * Zero wall-clock reads (`Date.now()`) and zero `Math.random()`.
 */
export interface StrategyVersionSpec {
  readonly strategyVersionId: string;
  readonly slug: string;
  readonly versionNumber: number;
  readonly engineSchemaVersion: number;
  readonly params: Record<string, unknown>;
}

export interface ConfirmedHtfStructure {
  readonly id: string;
  readonly tf: '1h' | '4h' | '1D';
  readonly kind: 'SWING_HIGH' | 'SWING_LOW' | 'BOS' | 'CHOCH' | 'OB' | 'FVG';
  readonly direction: 'BULLISH' | 'BEARISH';
  readonly anchorTimeUtc: number;
  readonly confirmedAtUtc: number;
}

export interface AnalysisStepResult {
  readonly overlays: readonly ChartOverlay[];
  readonly setups: readonly unknown[];
  readonly grades: readonly ('A+' | 'A' | 'B' | 'SKIP')[];
  readonly inputHash: string;
}

export function onCandleClosed(
  _windowUpToBarI: readonly Candle[],
  htfStructures: readonly ConfirmedHtfStructure[],
  _strategyVersion: StrategyVersionSpec,
  nowBarCloseUtcMs: number,
): AnalysisStepResult {
  // Enforce anti-lookahead invariant even in Phase 1 stub.
  const _confirmedHtf = htfStructures.filter((s) => s.confirmedAtUtc <= nowBarCloseUtcMs);
  void _confirmedHtf;

  return {
    overlays: [],
    setups: [],
    grades: [],
    inputHash: 'phase1-stub',
  };
}
