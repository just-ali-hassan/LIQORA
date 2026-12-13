export {
  DEFAULT_BASELINE_STRATEGY_VERSION,
  DEFAULT_SMC_BASELINE_PARAMS,
  type AnalysisStepResult,
  type BreakMode,
  type CandleInput,
  type ConfirmedHtfStructure,
  type EquilibriumZone,
  type FairValueGap,
  type FvgMitigationMode,
  type GradedSetup,
  type HtfBiasSummary,
  type KillzoneBarMatch,
  type KillzoneId,
  type KillzoneWindow,
  type LiquidityPool,
  type LiquiditySweep,
  type NyTimeClassification,
  type ObSelectionMode,
  type OrderBlock,
  type ReferenceLevel,
  type ReferenceLevelKind,
  type SessionName,
  type SmcBaselineParams,
  type StrategyVersionSpec,
  type StructureBreak,
  type SwingPoint,
  type TrendBias,
} from './types.js';
export { buildChartOverlays, onCandleClosed, projectAnalysisAsOf } from './engine.js';
export { buildMtfHtfStructures, computeMtfConfluence } from './confluence.js';
export {
  collectCandidatePois,
  detectAndGradeSetups,
  resolveSetupTradePlan,
  trackSetupLifecycle,
  type CandidatePoi,
  type SetupTradePlan,
} from './grading.js';
export { classifyNyTimestamp, detectKillzonesAndReferenceLevels } from './killzones.js';
export {
  SMC_ICT_BASELINE_RULE_AST,
  SMC_ICT_BASELINE_STRATEGY_DSL_SPEC,
  type StrategyVersionWithAst,
} from './strategy-preset.js';
export {
  computeStrategyHash,
  formatRuleAstNodePlainEnglish,
  formatStrategyAstSummary,
  validateRuleAstNode,
  validateStrategyAst,
} from './strategy-validator.js';
export {
  evaluateStrategyAstOnAnalysis,
  evaluateStrategyAstOnCandles,
} from './strategy-evaluator.js';
export {
  INTERNAL_PRICE_SCALE,
  canonicalizeJson,
  computeAnalysisInputHash,
  computeWilderAtrScaled,
  formatScaledBigInt,
  parseDecimalToScaledBigInt,
  resolveSmcParams,
  toScaledCandles,
} from './math.js';
