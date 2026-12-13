import type {
  Candle,
  ChartOverlay,
  ChecklistItem,
  DecimalString,
  MtfConfluence,
  SetupDirection,
  SetupGrade,
  SetupLifecycleStatus,
  SetupOutcome,
} from '@liqora/contracts';

export type TrendBias = 'BULLISH' | 'BEARISH' | 'NEUTRAL';
export type BreakMode = 'body_close' | 'wick';
export type FvgMitigationMode = '50_pct_ce' | 'full_fill';
export type ObSelectionMode = 'last_opposite_candle_before_displacement';

/**
 * Mechanical baseline parameters (`FEATURE_DEVELOPMENT.md §3`).
 */
export interface SmcBaselineParams {
  readonly swingLookback: number;
  readonly atrPeriod: number;
  readonly bosBreak: BreakMode;
  readonly chochBreak: BreakMode;
  readonly minDisplacementBodyAtr: number;
  readonly minDisplacementBodyRatio: number;
  readonly minFvgAtrMultiple: number;
  readonly fvgMitigation: FvgMitigationMode;
  readonly obSelection: ObSelectionMode;
  readonly liquidityEqualToleranceAtr: number;
  readonly maxActiveZonesPerType: number;
  readonly maxSetupAgeBars: number;
  readonly priceScale?: number;
}

export const DEFAULT_SMC_BASELINE_PARAMS: SmcBaselineParams = {
  swingLookback: 5,
  atrPeriod: 14,
  bosBreak: 'body_close',
  chochBreak: 'body_close',
  minDisplacementBodyAtr: 1.5,
  minDisplacementBodyRatio: 0.65,
  minFvgAtrMultiple: 0.25,
  fvgMitigation: '50_pct_ce',
  obSelection: 'last_opposite_candle_before_displacement',
  liquidityEqualToleranceAtr: 0.1,
  maxActiveZonesPerType: 10,
  maxSetupAgeBars: 16,
};

export interface StrategyVersionSpec {
  readonly strategyVersionId: string;
  readonly slug: string;
  readonly versionNumber: number;
  readonly engineSchemaVersion: number;
  readonly params: Record<string, unknown>;
}

export const DEFAULT_BASELINE_STRATEGY_VERSION: StrategyVersionSpec = {
  strategyVersionId: '01J00000000000000000000001',
  slug: 'smc-ict-baseline',
  versionNumber: 1,
  engineSchemaVersion: 1,
  params: { ...DEFAULT_SMC_BASELINE_PARAMS },
};

export interface ConfirmedHtfStructure {
  readonly id: string;
  readonly tf: '1h' | '4h' | '1D';
  readonly kind: 'SWING_HIGH' | 'SWING_LOW' | 'BOS' | 'CHOCH' | 'OB' | 'FVG';
  readonly direction: 'BULLISH' | 'BEARISH';
  readonly anchorTimeUtc: number;
  readonly confirmedAtUtc: number;
  readonly price?: DecimalString;
  readonly highPrice?: DecimalString;
  readonly lowPrice?: DecimalString;
}

export interface SwingPoint {
  readonly id: string;
  readonly kind: 'SWING_HIGH' | 'SWING_LOW';
  readonly barIndex: number;
  readonly price: DecimalString;
  readonly anchorTimeUtc: number;
  readonly confirmedAtUtc: number;
}

export interface StructureBreak {
  readonly id: string;
  readonly kind: 'BOS' | 'CHOCH';
  readonly direction: 'BULLISH' | 'BEARISH';
  readonly breakMode: BreakMode;
  readonly brokenSwingId: string;
  readonly price: DecimalString;
  readonly anchorTimeUtc: number;
  readonly breakTimeUtc: number;
  readonly confirmedAtUtc: number;
}

export interface OrderBlock {
  readonly id: string;
  readonly direction: 'BULLISH' | 'BEARISH';
  readonly highPrice: DecimalString;
  readonly lowPrice: DecimalString;
  readonly midPrice: DecimalString;
  readonly anchorTimeUtc: number;
  readonly displacementTimeUtc: number;
  readonly confirmedAtUtc: number;
  readonly mitigatedAtUtc: number | null;
  readonly invalidatedAtUtc: number | null;
  readonly status: 'ACTIVE' | 'MITIGATED' | 'INVALIDATED';
}

export interface FairValueGap {
  readonly id: string;
  readonly direction: 'BULLISH' | 'BEARISH';
  readonly highPrice: DecimalString;
  readonly lowPrice: DecimalString;
  readonly cePrice: DecimalString;
  readonly gapWidth: DecimalString;
  readonly anchorTimeUtc: number;
  readonly confirmedAtUtc: number;
  readonly mitigatedAtUtc: number | null;
  readonly invertedAtUtc: number | null;
  readonly status: 'ACTIVE' | 'MITIGATED' | 'INVERTED';
}

export interface EquilibriumZone {
  readonly id: string;
  readonly swingHighId: string;
  readonly swingLowId: string;
  readonly rangeHighPrice: DecimalString;
  readonly rangeLowPrice: DecimalString;
  readonly equilibriumPrice: DecimalString;
  readonly currentZone: 'PREMIUM' | 'DISCOUNT' | 'EQUILIBRIUM';
  readonly anchorTimeUtc: number;
  readonly confirmedAtUtc: number;
}

export interface LiquidityPool {
  readonly id: string;
  readonly poolKind: 'EQH' | 'EQL' | 'SWING_HIGH' | 'SWING_LOW';
  readonly side: 'BSL' | 'SSL';
  readonly price: DecimalString;
  readonly memberSwingIds: readonly string[];
  readonly anchorTimeUtc: number;
  readonly confirmedAtUtc: number;
  readonly sweptAtUtc: number | null;
  readonly consumedAtUtc: number | null;
  readonly status: 'ACTIVE' | 'SWEPT' | 'CONSUMED';
}

export interface LiquiditySweep {
  readonly id: string;
  readonly poolId: string;
  readonly poolKind: 'EQH' | 'EQL' | 'SWING_HIGH' | 'SWING_LOW';
  readonly side: 'BSL' | 'SSL';
  readonly levelPrice: DecimalString;
  readonly sweepExtremePrice: DecimalString;
  readonly anchorTimeUtc: number;
  readonly confirmedAtUtc: number;
}

export type SessionName = 'ASIAN' | 'LONDON' | 'NY_AM' | 'NY_PM' | 'OFF_SESSION';
export type KillzoneId = 'ASIAN' | 'LONDON_OPEN' | 'NY_AM' | 'NY_PM' | 'NY_SILVER_BULLET';

export interface NyTimeClassification {
  readonly nyDate: string;
  readonly nyIsoWeek: string;
  readonly nyHour: number;
  readonly nyMinute: number;
  readonly nyMinutesOfDay: number;
  readonly isEdt: boolean;
  readonly session: SessionName;
  readonly activeKillzones: readonly KillzoneId[];
}

export interface KillzoneBarMatch {
  readonly anchorTimeUtc: number;
  readonly confirmedAtUtc: number;
  readonly nyDate: string;
  readonly isEdt: boolean;
  readonly session: SessionName;
  readonly activeKillzones: readonly KillzoneId[];
}

export interface KillzoneWindow {
  readonly id: string;
  readonly killzone: KillzoneId;
  readonly session: SessionName;
  readonly nyDate: string;
  readonly isEdt: boolean;
  readonly startUtcMs: number;
  readonly endUtcMs: number;
  readonly anchorTimeUtc: number;
  readonly confirmedAtUtc: number;
  readonly isComplete: boolean;
}

export type ReferenceLevelKind = 'PDH' | 'PDL' | 'PWH' | 'PWL' | 'ASIAN_HIGH' | 'ASIAN_LOW';

export interface ReferenceLevel {
  readonly id: string;
  readonly kind: ReferenceLevelKind;
  readonly price: DecimalString;
  readonly periodKey: string;
  readonly anchorTimeUtc: number;
  readonly confirmedAtUtc: number;
}

export interface HtfBiasSummary {
  readonly overallBias: TrendBias;
  readonly byTimeframe: {
    readonly '1D': TrendBias;
    readonly '4h': TrendBias;
    readonly '1h': TrendBias;
  };
  readonly confirmedCount: number;
}

export interface GradedSetup {
  readonly id: string;
  readonly poiId: string;
  readonly poiKind: 'OB' | 'FVG' | 'NONE';
  readonly poiHighPrice: DecimalString | null;
  readonly poiLowPrice: DecimalString | null;
  readonly direction: SetupDirection;
  readonly grade: SetupGrade;
  readonly checklist: readonly ChecklistItem[];
  readonly passedRulesCount: number;
  readonly mandatoryPassed: boolean;
  readonly entryPrice: DecimalString;
  readonly slPrice: DecimalString;
  readonly tp1Price: DecimalString;
  readonly tp2Price: DecimalString | null;
  readonly invalidationPrice: DecimalString;
  readonly invalidationRule: string;
  readonly rrRatio: number;
  readonly mtfConfluence: MtfConfluence;
  readonly explanationMode: 'DETERMINISTIC_ONLY';
  readonly status: SetupLifecycleStatus;
  readonly outcome: SetupOutcome;
  readonly candleOpenUtcMs: number;
  readonly anchorTimeUtc: number;
  readonly confirmedAtUtc: number;
  readonly activatedAtUtc: number | null;
  readonly completedAtUtc: number | null;
  readonly invalidatedAtUtc: number | null;
  readonly expiredAtUtc: number | null;
  readonly activeKillzones: readonly KillzoneId[];
}

export interface AnalysisStepResult {
  readonly evaluationNowUtc: number;
  readonly explanationMode: 'DETERMINISTIC_ONLY';
  readonly overlays: readonly ChartOverlay[];
  readonly setups: readonly GradedSetup[];
  readonly grades: readonly SetupGrade[];
  readonly inputHash: string;
  readonly params: SmcBaselineParams;
  readonly atrLatest: DecimalString | null;
  readonly ltfBias: TrendBias;
  readonly htfBias: HtfBiasSummary;
  readonly mtfConfluence: MtfConfluence;
  readonly swings: readonly SwingPoint[];
  readonly structureBreaks: readonly StructureBreak[];
  readonly orderBlocks: readonly OrderBlock[];
  readonly fairValueGaps: readonly FairValueGap[];
  readonly equilibriumZone: EquilibriumZone | null;
  readonly liquidityPools: readonly LiquidityPool[];
  readonly liquiditySweeps: readonly LiquiditySweep[];
  readonly killzoneBars: readonly KillzoneBarMatch[];
  readonly killzoneWindows: readonly KillzoneWindow[];
  readonly referenceLevels: readonly ReferenceLevel[];
}

export type CandleInput = Candle;
