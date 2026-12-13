import type { StrategyDslDocument } from '@liqora/contracts';
import { DEFAULT_SMC_BASELINE_PARAMS, type StrategyVersionSpec } from './types.js';

/**
 * Canonical `smc-ict-baseline v1` expressed as a valid closed-world Strategy AST
 * (`FEATURE_DEVELOPMENT.md §4.1, §5.1`, `PRD.md §5.4`).
 *
 * Mandatory gates in `root` (`ALL`):
 * 1. `HTF_BIAS_ALIGNED` (unless confirmed recent CHoCH reversal)
 * 2. `UNMITIGATED_POI` (`ob_overlap` or `fvg_overlap`)
 * 3. `MIN_RR_SATISFIED` (`rr_ratio >= 2.0`)
 *
 * Confluence rules in `confluenceRules` (3 items -> A+: 3/3, A: 2/3, B: 1/3, SKIP: 0/3):
 * 1. `LIQUIDITY_SWEEP`
 * 2. `DISPLACEMENT_STRUCTURE`
 * 3. `ACTIVE_KILLZONE`
 */
export const SMC_ICT_BASELINE_RULE_AST: StrategyDslDocument = {
  dslVersion: 1,
  kind: 'strategy_rule_ast',
  root: {
    op: 'ALL',
    rules: [
      {
        predicate: 'htf_bias',
        tf: 'OVERALL',
        equals: 'ALIGNED',
        allowChochOverride: true,
        chochLookbackBars: 12,
      },
      {
        op: 'ANY',
        rules: [
          {
            predicate: 'ob_overlap',
            tf: 'ENTRY',
            direction: 'ALIGNED',
            unmitigatedOnly: true,
          },
          {
            predicate: 'fvg_overlap',
            tf: 'ENTRY',
            direction: 'ALIGNED',
            unmitigatedOnly: true,
          },
        ],
      },
      {
        predicate: 'rr_ratio',
        operator: '>=',
        value: 2.0,
      },
    ],
  },
  confluenceRules: [
    {
      key: 'LIQUIDITY_SWEEP',
      label: 'Confirmed opposing liquidity or session reference sweep',
      rule: {
        op: 'ANY',
        rules: [
          {
            predicate: 'liquidity_swept',
            targets: ['OPPOSING_LIQUIDITY'],
            withinBars: 24,
            direction: 'ALIGNED',
          },
          {
            predicate: 'session_level_swept',
            levels: ['PDH', 'PDL', 'PWH', 'PWL', 'ASIAN_HIGH', 'ASIAN_LOW'],
            withinBars: 24,
            closeBackInside: true,
          },
        ],
      },
    },
    {
      key: 'DISPLACEMENT_STRUCTURE',
      label: 'Displacement candle paired with confirmed BOS or CHoCH',
      rule: {
        op: 'ALL',
        rules: [
          {
            predicate: 'displacement_present',
            direction: 'ALIGNED',
            withinBars: 4,
          },
          {
            op: 'ANY',
            rules: [
              {
                predicate: 'bos_confirmed',
                tf: 'ENTRY',
                direction: 'ALIGNED',
                withinBars: 16,
              },
              {
                predicate: 'choch_confirmed',
                tf: 'ENTRY',
                direction: 'ALIGNED',
                withinBars: 16,
              },
            ],
          },
        ],
      },
    },
    {
      key: 'ACTIVE_KILLZONE',
      label: 'Trigger confirmed inside an active ICT Killzone window',
      rule: {
        predicate: 'in_killzone',
        killzones: ['LONDON_OPEN', 'NY_AM', 'NY_PM', 'NY_SILVER_BULLET'],
      },
    },
  ],
  invalidation: {
    mode: 'POI_DISTAL',
    atrBufferMultiple: 0.1,
    requireCloseInvalidation: true,
  },
  risk: {
    minRrRatio: 2.0,
    maxRiskPerTradePct: 1.0,
    allowedDirections: ['LONG', 'SHORT'],
    allowedTimeframes: ['15m', '1h', '4h', '1D'],
  },
};

export interface StrategyVersionWithAst extends StrategyVersionSpec {
  readonly ruleAst: StrategyDslDocument;
}

export const SMC_ICT_BASELINE_STRATEGY_DSL_SPEC: StrategyVersionWithAst = {
  strategyVersionId: '01J00000000000000000000001',
  slug: 'smc-ict-baseline',
  versionNumber: 1,
  engineSchemaVersion: 1,
  params: { ...DEFAULT_SMC_BASELINE_PARAMS },
  ruleAst: SMC_ICT_BASELINE_RULE_AST,
};
