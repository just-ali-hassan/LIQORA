import type { RiskScope } from '@liqora/contracts';

/**
 * Legacy Phase 1A read-only result interfaces preserved for compatibility.
 */
export interface RiskCheckItem {
  readonly rule: string;
  readonly passed: boolean;
  readonly actual: string;
  readonly limit: string;
}

export interface RiskEvaluationResult {
  readonly scope: RiskScope;
  readonly decision: 'APPROVED' | 'REJECTED';
  readonly recommendedQty: string;
  readonly riskAmount: string;
  readonly riskPct: number;
  readonly projectedOpenRiskPct: number;
  readonly rrRatio: number;
  readonly checks: readonly RiskCheckItem[];
}

export * from './decimal.js';
export * from './estop.js';
export * from './token.js';
export * from './risk-evaluator.js';
export * from './approval-machine.js';
export * from './turbo-policy.js';
