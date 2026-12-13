import { z } from 'zod';
import { DecimalStringSchema, TimeframeSchema, UlidSchema, UtcMsSchema } from './common.js';
import {
  SetupDirectionSchema,
  SetupGradeSchema,
  StrategySummarySchema,
  StrategyVersionRecordSchema,
} from './analysis.js';

/**
 * Versioned Closed-World Strategy Rule AST DSL (`FEATURE_DEVELOPMENT.md §5.1`, `PRD.md §5.4`).
 * Strictly declarative JSON AST — zero arbitrary code execution, zero regex evaluation on
 * user input, strict operator/field whitelists, and bounded AST depth & node counts.
 */
export const STRATEGY_DSL_SCHEMA_VERSION = 1 as const;
export const STRATEGY_DSL_MAX_DEPTH = 6 as const;
export const STRATEGY_DSL_MAX_NODES = 64 as const;
export const STRATEGY_DSL_MAX_TOTAL_NODES = 128 as const;
export const STRATEGY_DSL_MAX_CHILDREN = 16 as const;
export const STRATEGY_DSL_MAX_CONFLUENCE_RULES = 12 as const;
export const STRATEGY_DSL_MAX_LOOKBACK_BARS = 200 as const;
export const STRATEGY_DSL_MAX_TARGETS = 8 as const;
export const STRATEGY_DSL_MIN_RR = 0.5 as const;
export const STRATEGY_DSL_MAX_RR = 20 as const;
export const STRATEGY_DSL_MAX_RAW_SCAN_NODES = 512 as const;
export const STRATEGY_DSL_MAX_RAW_DEPTH = 16 as const;

export const BANNED_AST_OBJECT_KEYS = new Set<string>([
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
]);

export const AstCombinatorOpSchema = z.enum(['ALL', 'ANY', 'NOT']);
export type AstCombinatorOp = z.infer<typeof AstCombinatorOpSchema>;

export const AstComparisonOpSchema = z.enum(['>=', '<=', 'between']);
export type AstComparisonOp = z.infer<typeof AstComparisonOpSchema>;

export const AstPredicateNameSchema = z.enum([
  'htf_bias',
  'liquidity_swept',
  'session_level_swept',
  'bos_confirmed',
  'choch_confirmed',
  'displacement_present',
  'fvg_overlap',
  'ob_overlap',
  'in_killzone',
  'rr_ratio',
]);
export type AstPredicateName = z.infer<typeof AstPredicateNameSchema>;

export const AstDirectionMatchSchema = z.enum(['BULLISH', 'BEARISH', 'ALIGNED']);
export type AstDirectionMatch = z.infer<typeof AstDirectionMatchSchema>;

export const AstHtfBiasTargetSchema = z.enum(['1D', '4h', '1h', 'OVERALL']);
export type AstHtfBiasTarget = z.infer<typeof AstHtfBiasTargetSchema>;

export const AstHtfBiasEqualsSchema = z.enum(['BULLISH', 'BEARISH', 'NEUTRAL', 'ALIGNED']);
export type AstHtfBiasEquals = z.infer<typeof AstHtfBiasEqualsSchema>;

export const AstLiquidityTargetSchema = z.enum([
  'SSL',
  'BSL',
  'EQH',
  'EQL',
  'SWING_HIGH',
  'SWING_LOW',
  'PDH',
  'PDL',
  'PWH',
  'PWL',
  'ASIAN_HIGH',
  'ASIAN_LOW',
  'OPPOSING_LIQUIDITY',
]);
export type AstLiquidityTarget = z.infer<typeof AstLiquidityTargetSchema>;

export const AstSessionLevelSchema = z.enum([
  'PDH',
  'PDL',
  'PWH',
  'PWL',
  'ASIAN_HIGH',
  'ASIAN_LOW',
]);
export type AstSessionLevel = z.infer<typeof AstSessionLevelSchema>;

export const AstKillzoneSchema = z.enum([
  'ASIAN',
  'LONDON_OPEN',
  'NY_AM',
  'NY_PM',
  'NY_SILVER_BULLET',
]);
export type AstKillzone = z.infer<typeof AstKillzoneSchema>;

export const AstBreakModeSchema = z.enum(['body_close', 'wick']);
export type AstBreakMode = z.infer<typeof AstBreakModeSchema>;

export const AstStructureTimeframeSchema = z.enum(['ENTRY', '15m', '1h', '4h', '1D']);
export type AstStructureTimeframe = z.infer<typeof AstStructureTimeframeSchema>;

export const AstInvalidationModeSchema = z.enum(['POI_DISTAL', 'SWING_EXTREME', 'ATR_MULTIPLE']);
export type AstInvalidationMode = z.infer<typeof AstInvalidationModeSchema>;

const FiniteLookbackSchema = z.number().int().min(1).max(STRATEGY_DSL_MAX_LOOKBACK_BARS);

export const HtfBiasPredicateSchema = z
  .object({
    predicate: z.literal('htf_bias'),
    tf: AstHtfBiasTargetSchema,
    equals: AstHtfBiasEqualsSchema,
    allowChochOverride: z.boolean().optional(),
    chochLookbackBars: z.number().int().min(1).max(100).optional(),
  })
  .strict();
export type HtfBiasPredicate = z.infer<typeof HtfBiasPredicateSchema>;

export const LiquiditySweptPredicateSchema = z
  .object({
    predicate: z.literal('liquidity_swept'),
    targets: z.array(AstLiquidityTargetSchema).min(1).max(STRATEGY_DSL_MAX_TARGETS),
    withinBars: FiniteLookbackSchema,
    direction: AstDirectionMatchSchema.optional(),
  })
  .strict();
export type LiquiditySweptPredicate = z.infer<typeof LiquiditySweptPredicateSchema>;

export const SessionLevelSweptPredicateSchema = z
  .object({
    predicate: z.literal('session_level_swept'),
    levels: z.array(AstSessionLevelSchema).min(1).max(6),
    withinBars: FiniteLookbackSchema,
    closeBackInside: z.boolean().optional(),
  })
  .strict();
export type SessionLevelSweptPredicate = z.infer<typeof SessionLevelSweptPredicateSchema>;

export const BosConfirmedPredicateSchema = z
  .object({
    predicate: z.literal('bos_confirmed'),
    tf: AstStructureTimeframeSchema,
    direction: AstDirectionMatchSchema,
    breakMode: AstBreakModeSchema.optional(),
    withinBars: FiniteLookbackSchema.optional(),
  })
  .strict();
export type BosConfirmedPredicate = z.infer<typeof BosConfirmedPredicateSchema>;

export const ChochConfirmedPredicateSchema = z
  .object({
    predicate: z.literal('choch_confirmed'),
    tf: AstStructureTimeframeSchema,
    direction: AstDirectionMatchSchema,
    breakMode: AstBreakModeSchema.optional(),
    withinBars: FiniteLookbackSchema.optional(),
  })
  .strict();
export type ChochConfirmedPredicate = z.infer<typeof ChochConfirmedPredicateSchema>;

export const DisplacementPresentPredicateSchema = z
  .object({
    predicate: z.literal('displacement_present'),
    direction: AstDirectionMatchSchema,
    minBodyAtr: z.number().finite().min(0.5).max(5).optional(),
    minBodyRatio: z.number().finite().min(0.4).max(0.99).optional(),
    withinBars: FiniteLookbackSchema.optional(),
  })
  .strict();
export type DisplacementPresentPredicate = z.infer<typeof DisplacementPresentPredicateSchema>;

export const FvgOverlapPredicateSchema = z
  .object({
    predicate: z.literal('fvg_overlap'),
    tf: AstStructureTimeframeSchema,
    direction: AstDirectionMatchSchema.optional(),
    unmitigatedOnly: z.boolean(),
    minAtrMultiple: z.number().finite().min(0.05).max(5).optional(),
  })
  .strict();
export type FvgOverlapPredicate = z.infer<typeof FvgOverlapPredicateSchema>;

export const ObOverlapPredicateSchema = z
  .object({
    predicate: z.literal('ob_overlap'),
    tf: AstStructureTimeframeSchema,
    direction: AstDirectionMatchSchema.optional(),
    unmitigatedOnly: z.boolean(),
  })
  .strict();
export type ObOverlapPredicate = z.infer<typeof ObOverlapPredicateSchema>;

export const InKillzonePredicateSchema = z
  .object({
    predicate: z.literal('in_killzone'),
    killzones: z.array(AstKillzoneSchema).min(1).max(5),
  })
  .strict();
export type InKillzonePredicate = z.infer<typeof InKillzonePredicateSchema>;

export const RrRatioThresholdPredicateSchema = z
  .object({
    predicate: z.literal('rr_ratio'),
    operator: z.enum(['>=', '<=']),
    value: z.number().finite().min(STRATEGY_DSL_MIN_RR).max(STRATEGY_DSL_MAX_RR),
  })
  .strict();

export const RrRatioBetweenPredicateSchema = z
  .object({
    predicate: z.literal('rr_ratio'),
    operator: z.literal('between'),
    min: z.number().finite().min(STRATEGY_DSL_MIN_RR).max(STRATEGY_DSL_MAX_RR),
    max: z.number().finite().min(STRATEGY_DSL_MIN_RR).max(STRATEGY_DSL_MAX_RR),
  })
  .strict()
  .refine((val) => val.min <= val.max, {
    message: 'rr_ratio between requires min <= max.',
    path: ['min'],
  });

export const RrRatioPredicateSchema = z.union([
  RrRatioThresholdPredicateSchema,
  RrRatioBetweenPredicateSchema,
]);
export type RrRatioPredicate = z.infer<typeof RrRatioPredicateSchema>;

export const RulePredicateNodeSchema = z.union([
  HtfBiasPredicateSchema,
  LiquiditySweptPredicateSchema,
  SessionLevelSweptPredicateSchema,
  BosConfirmedPredicateSchema,
  ChochConfirmedPredicateSchema,
  DisplacementPresentPredicateSchema,
  FvgOverlapPredicateSchema,
  ObOverlapPredicateSchema,
  InKillzonePredicateSchema,
  RrRatioPredicateSchema,
]);
export type RulePredicateNode = z.infer<typeof RulePredicateNodeSchema>;

export interface AllCombinatorNode {
  readonly op: 'ALL';
  readonly rules: readonly RuleAstNode[];
}

export interface AnyCombinatorNode {
  readonly op: 'ANY';
  readonly rules: readonly RuleAstNode[];
}

export interface NotCombinatorNode {
  readonly op: 'NOT';
  readonly rule: RuleAstNode;
}

export type RuleCombinatorNode = AllCombinatorNode | AnyCombinatorNode | NotCombinatorNode;
export type RuleAstNode = RuleCombinatorNode | RulePredicateNode;

export interface RawSafetyScanResult {
  readonly safe: boolean;
  readonly reason: string | null;
  readonly path: string;
  readonly visitedNodes: number;
  readonly maxDepth: number;
}

/**
 * Iterative, stack-safe pre-scan rejecting prototype-pollution keys, circular refs,
 * and excessive nesting/object counts before Zod recursion runs.
 */
export function scanRawAstSafety(input: unknown): RawSafetyScanResult {
  if (input === null || typeof input !== 'object') {
    return {
      safe: false,
      reason: 'Strategy AST input must be a non-null JSON object.',
      path: '$',
      visitedNodes: 0,
      maxDepth: 0,
    };
  }

  const stack: Array<{ value: unknown; path: string; depth: number; exiting?: boolean }> = [
    { value: input, path: '$', depth: 1 },
  ];
  const activeAncestors = new Set<object>();
  let visitedNodes = 0;
  let maxDepth = 0;

  while (stack.length > 0) {
    const item = stack.pop()!;
    if (item.exiting) {
      if (item.value !== null && typeof item.value === 'object') {
        activeAncestors.delete(item.value);
      }
      continue;
    }

    if (item.depth > maxDepth) {
      maxDepth = item.depth;
    }
    if (item.depth > STRATEGY_DSL_MAX_RAW_DEPTH) {
      return {
        safe: false,
        reason: `AST nesting depth exceeds maximum allowed depth (${STRATEGY_DSL_MAX_RAW_DEPTH}).`,
        path: item.path,
        visitedNodes,
        maxDepth,
      };
    }
    visitedNodes += 1;
    if (visitedNodes > STRATEGY_DSL_MAX_RAW_SCAN_NODES) {
      return {
        safe: false,
        reason: `AST payload exceeds maximum allowed scanned nodes (${STRATEGY_DSL_MAX_RAW_SCAN_NODES}).`,
        path: item.path,
        visitedNodes,
        maxDepth,
      };
    }

    const val = item.value;
    if (val === null || typeof val !== 'object') {
      continue;
    }

    if (activeAncestors.has(val)) {
      return {
        safe: false,
        reason: 'Circular reference detected in AST payload.',
        path: item.path,
        visitedNodes,
        maxDepth,
      };
    }

    if (Array.isArray(val)) {
      activeAncestors.add(val);
      stack.push({ value: val, path: item.path, depth: item.depth, exiting: true });
      for (let i = val.length - 1; i >= 0; i -= 1) {
        stack.push({
          value: val[i],
          path: `${item.path}[${i}]`,
          depth: item.depth + 1,
        });
      }
      continue;
    }

    const proto = Object.getPrototypeOf(val) as unknown;
    if (proto !== Object.prototype && proto !== null) {
      return {
        safe: false,
        reason: 'AST nodes must be plain JSON objects.',
        path: item.path,
        visitedNodes,
        maxDepth,
      };
    }

    activeAncestors.add(val);
    stack.push({ value: val, path: item.path, depth: item.depth, exiting: true });

    const keys = Object.getOwnPropertyNames(val);
    const record = val as Record<string, unknown>;
    for (let i = keys.length - 1; i >= 0; i -= 1) {
      const key = keys[i]!;
      const childPath = item.path === '$' ? key : `${item.path}.${key}`;
      if (BANNED_AST_OBJECT_KEYS.has(key)) {
        return {
          safe: false,
          reason: `Forbidden object property '${key}' detected.`,
          path: childPath,
          visitedNodes,
          maxDepth,
        };
      }
      stack.push({
        value: record[key],
        path: childPath,
        depth: item.depth + 1,
      });
    }
  }

  return {
    safe: true,
    reason: null,
    path: '$',
    visitedNodes,
    maxDepth,
  };
}

/**
 * Computes exact AST depth and node count iteratively for a `RuleAstNode`.
 */
export function measureRuleAstMetrics(root: RuleAstNode): {
  readonly nodeCount: number;
  readonly maxDepth: number;
} {
  const stack: Array<{ node: RuleAstNode; depth: number }> = [{ node: root, depth: 1 }];
  let nodeCount = 0;
  let maxDepth = 0;

  while (stack.length > 0) {
    const current = stack.pop()!;
    nodeCount += 1;
    if (current.depth > maxDepth) {
      maxDepth = current.depth;
    }
    const n = current.node;
    if ('op' in n) {
      if (n.op === 'NOT') {
        stack.push({ node: n.rule, depth: current.depth + 1 });
      } else {
        for (let i = n.rules.length - 1; i >= 0; i -= 1) {
          stack.push({ node: n.rules[i]!, depth: current.depth + 1 });
        }
      }
    }
  }

  return { nodeCount, maxDepth };
}

const BaseRuleAstNodeSchema: z.ZodType<RuleAstNode> = z.lazy(() =>
  z.union([
    z
      .object({
        op: z.literal('ALL'),
        rules: z.array(BaseRuleAstNodeSchema).min(1).max(STRATEGY_DSL_MAX_CHILDREN),
      })
      .strict(),
    z
      .object({
        op: z.literal('ANY'),
        rules: z.array(BaseRuleAstNodeSchema).min(1).max(STRATEGY_DSL_MAX_CHILDREN),
      })
      .strict(),
    z
      .object({
        op: z.literal('NOT'),
        rule: BaseRuleAstNodeSchema,
      })
      .strict(),
    RulePredicateNodeSchema,
  ]),
);

/**
 * Bounded Rule AST Node schema enforcing max nesting depth (`<= 6`),
 * max node count (`<= 64`), and zero banned object keys.
 */
export const RuleAstNodeSchema: z.ZodType<RuleAstNode> = BaseRuleAstNodeSchema.superRefine(
  (node, ctx) => {
    const metrics = measureRuleAstMetrics(node);
    if (metrics.maxDepth > STRATEGY_DSL_MAX_DEPTH) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Rule AST depth ${metrics.maxDepth} exceeds maximum allowed depth (${STRATEGY_DSL_MAX_DEPTH}).`,
      });
    }
    if (metrics.nodeCount > STRATEGY_DSL_MAX_NODES) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Rule AST node count ${metrics.nodeCount} exceeds maximum allowed nodes (${STRATEGY_DSL_MAX_NODES}).`,
      });
    }
  },
);

export const StrategyConfluenceRuleSchema = z
  .object({
    key: z
      .string()
      .regex(
        /^[A-Z][A-Z0-9_]{2,47}$/,
        'Expected UPPER_SNAKE_CASE confluence rule key (3-48 chars)',
      ),
    label: z.string().trim().min(3).max(120),
    rule: RuleAstNodeSchema,
  })
  .strict();
export type StrategyConfluenceRule = z.infer<typeof StrategyConfluenceRuleSchema>;

export const StrategyInvalidationSpecSchema = z
  .object({
    mode: AstInvalidationModeSchema,
    atrBufferMultiple: z.number().finite().min(0).max(2),
    requireCloseInvalidation: z.boolean(),
  })
  .strict();
export type StrategyInvalidationSpec = z.infer<typeof StrategyInvalidationSpecSchema>;

export const StrategyRiskSpecSchema = z
  .object({
    minRrRatio: z.number().finite().min(1).max(STRATEGY_DSL_MAX_RR),
    maxRiskPerTradePct: z.number().finite().min(0.1).max(1),
    allowedDirections: z
      .array(SetupDirectionSchema)
      .min(1)
      .max(2)
      .refine((dirs) => new Set(dirs).size === dirs.length, {
        message: 'allowedDirections must not contain duplicate entries.',
      }),
    allowedTimeframes: z
      .array(TimeframeSchema)
      .min(1)
      .max(4)
      .refine((tfs) => new Set(tfs).size === tfs.length, {
        message: 'allowedTimeframes must not contain duplicate entries.',
      }),
  })
  .strict();
export type StrategyRiskSpec = z.infer<typeof StrategyRiskSpecSchema>;

/**
 * Canonical versioned Strategy DSL Document (`strategy_versions.rule_ast_json`).
 */
export const StrategyDslDocumentSchema = z
  .object({
    dslVersion: z.literal(STRATEGY_DSL_SCHEMA_VERSION),
    kind: z.literal('strategy_rule_ast'),
    root: RuleAstNodeSchema,
    confluenceRules: z
      .array(StrategyConfluenceRuleSchema)
      .max(STRATEGY_DSL_MAX_CONFLUENCE_RULES)
      .default([]),
    invalidation: StrategyInvalidationSpecSchema,
    risk: StrategyRiskSpecSchema,
  })
  .strict()
  .superRefine((doc, ctx) => {
    const seenKeys = new Set<string>();
    let totalNodes = measureRuleAstMetrics(doc.root).nodeCount;

    for (let i = 0; i < doc.confluenceRules.length; i += 1) {
      const cr = doc.confluenceRules[i]!;
      if (seenKeys.has(cr.key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['confluenceRules', i, 'key'],
          message: `Duplicate confluence rule key '${cr.key}'.`,
        });
      }
      seenKeys.add(cr.key);
      totalNodes += measureRuleAstMetrics(cr.rule).nodeCount;
    }

    if (totalNodes > STRATEGY_DSL_MAX_TOTAL_NODES) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Total Strategy AST node count (${totalNodes}) exceeds maximum (${STRATEGY_DSL_MAX_TOTAL_NODES}).`,
      });
    }
  });
export type StrategyDslDocument = z.infer<typeof StrategyDslDocumentSchema>;

export const AstValidationIssueSchema = z.object({
  path: z.string().min(1),
  code: z.string().min(1),
  message: z.string().min(1),
});
export type AstValidationIssue = z.infer<typeof AstValidationIssueSchema>;

export const StrategyAstValidationResultSchema = z.object({
  valid: z.boolean(),
  issues: z.array(AstValidationIssueSchema),
  nodeCount: z.number().int().nonnegative(),
  maxDepth: z.number().int().nonnegative(),
  strategyHash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
  document: StrategyDslDocumentSchema.optional(),
});
export type StrategyAstValidationResult = z.infer<typeof StrategyAstValidationResultSchema>;

export interface AstEvalTraceNode {
  readonly nodePath: string;
  readonly nodeKind: 'ALL' | 'ANY' | 'NOT' | 'PREDICATE';
  readonly predicate?: AstPredicateName | undefined;
  readonly passed: boolean;
  readonly reason: string;
  readonly evidenceRefIds: readonly string[];
  readonly children?: readonly AstEvalTraceNode[] | undefined;
}

export const AstEvalTraceNodeSchema: z.ZodType<AstEvalTraceNode> = z.lazy(() =>
  z.object({
    nodePath: z.string().min(1),
    nodeKind: z.enum(['ALL', 'ANY', 'NOT', 'PREDICATE']),
    predicate: AstPredicateNameSchema.optional(),
    passed: z.boolean(),
    reason: z.string().min(1),
    evidenceRefIds: z.array(z.string().min(1)),
    children: z.array(AstEvalTraceNodeSchema).optional(),
  }),
);

export const AstConfluenceEvalResultSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  passed: z.boolean(),
  trace: AstEvalTraceNodeSchema,
});
export type AstConfluenceEvalResult = z.infer<typeof AstConfluenceEvalResultSchema>;

export const AstSetupEvaluationSchema = z.object({
  setupId: z.string().min(1),
  poiId: z.string().min(1),
  poiKind: z.enum(['OB', 'FVG', 'NONE']),
  direction: SetupDirectionSchema,
  matched: z.boolean(),
  rootPassed: z.boolean(),
  grade: SetupGradeSchema,
  passedConfluenceCount: z.number().int().nonnegative(),
  totalConfluenceCount: z.number().int().nonnegative(),
  entryPrice: DecimalStringSchema,
  slPrice: DecimalStringSchema,
  tp1Price: DecimalStringSchema,
  tp2Price: DecimalStringSchema.nullable(),
  invalidationPrice: DecimalStringSchema,
  invalidationRule: z.string().min(1),
  rrRatio: z.number().nonnegative(),
  anchorTimeUtc: UtcMsSchema,
  confirmedAtUtc: UtcMsSchema,
  rootTrace: AstEvalTraceNodeSchema,
  confluenceResults: z.array(AstConfluenceEvalResultSchema),
});
export type AstSetupEvaluation = z.infer<typeof AstSetupEvaluationSchema>;

export const StrategyEvaluationResultSchema = z.object({
  dslVersion: z.literal(STRATEGY_DSL_SCHEMA_VERSION),
  tf: TimeframeSchema,
  evaluationNowUtc: UtcMsSchema,
  strategyHash: z.string().regex(/^[0-9a-f]{64}$/),
  inputHash: z.string().regex(/^[0-9a-f]{64}$/),
  evaluatedSetups: z.array(AstSetupEvaluationSchema),
  matchedSetups: z.array(AstSetupEvaluationSchema),
});
export type StrategyEvaluationResult = z.infer<typeof StrategyEvaluationResultSchema>;

/**
 * Versioned prompt identifier for NL-to-AST rule translation (`INTEGRATIONS.md §7.3`).
 */
export const AI_RULE_TRANSLATE_PROMPT_VERSION = 'rule-translate-v1' as const;

/**
 * Closed-world bounded mechanical SMC parameter schema (`FEATURE_DEVELOPMENT.md §3`).
 */
export const StrategyMechanicalParamsSchema = z
  .object({
    swingLookback: z.number().int().min(3).max(10).default(5),
    atrPeriod: z.number().int().min(7).max(30).default(14),
    bosBreak: AstBreakModeSchema.default('body_close'),
    chochBreak: AstBreakModeSchema.default('body_close'),
    minDisplacementBodyAtr: z.number().finite().min(0.8).max(3.0).default(1.5),
    minDisplacementBodyRatio: z.number().finite().min(0.5).max(0.9).default(0.65),
    minFvgAtrMultiple: z.number().finite().min(0.1).max(1.0).default(0.25),
    fvgMitigation: z.enum(['50_pct_ce', 'full_fill']).default('50_pct_ce'),
    obSelection: z
      .literal('last_opposite_candle_before_displacement')
      .default('last_opposite_candle_before_displacement'),
    liquidityEqualToleranceAtr: z.number().finite().min(0.05).max(0.3).default(0.1),
    maxActiveZonesPerType: z.number().int().min(3).max(20).default(10),
    maxSetupAgeBars: z.number().int().min(4).max(64).default(16),
    priceScale: z.number().int().min(0).max(12).optional(),
  })
  .strict();
export type StrategyMechanicalParams = z.infer<typeof StrategyMechanicalParamsSchema>;

export const StrategySlugSchema = z
  .string()
  .trim()
  .min(3)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Expected lowercase kebab-case slug (3-64 chars)');

export const CreateStrategyRequestSchema = z
  .object({
    name: z.string().trim().min(3).max(80),
    slug: StrategySlugSchema.optional(),
    description: z.string().trim().max(400).default(''),
    params: z.record(z.string(), z.unknown()).default({}),
    ruleAst: z.unknown(),
  })
  .strict();
export type CreateStrategyRequest = z.infer<typeof CreateStrategyRequestSchema>;

export const CreateStrategyVersionRequestSchema = z
  .object({
    params: z.record(z.string(), z.unknown()).default({}),
    ruleAst: z.unknown(),
  })
  .strict();
export type CreateStrategyVersionRequest = z.infer<typeof CreateStrategyVersionRequestSchema>;

export const UpdateStrategyRequestSchema = z
  .object({
    name: z.string().trim().min(3).max(80).optional(),
    description: z.string().trim().max(400).optional(),
    isEnabled: z.boolean().optional(),
  })
  .strict()
  .refine(
    (val) => val.name !== undefined || val.description !== undefined || val.isEnabled !== undefined,
    { message: 'At least one mutable strategy field (name, description, isEnabled) is required.' },
  );
export type UpdateStrategyRequest = z.infer<typeof UpdateStrategyRequestSchema>;

export const CloneStrategyRequestSchema = z
  .object({
    name: z.string().trim().min(3).max(80).optional(),
    slug: StrategySlugSchema.optional(),
    description: z.string().trim().max(400).optional(),
  })
  .strict();
export type CloneStrategyRequest = z.infer<typeof CloneStrategyRequestSchema>;

export const ValidateStrategyRequestSchema = z
  .object({
    params: z.record(z.string(), z.unknown()).default({}),
    ruleAst: z.unknown(),
  })
  .strict();
export type ValidateStrategyRequest = z.infer<typeof ValidateStrategyRequestSchema>;

export const ValidateStrategyResponseSchema = StrategyAstValidationResultSchema.extend({
  resolvedParams: StrategyMechanicalParamsSchema.nullable(),
  reverseTranslationPlainEnglish: z.string().nullable(),
});
export type ValidateStrategyResponse = z.infer<typeof ValidateStrategyResponseSchema>;

export const StrategyIdParamsSchema = z.object({
  id: UlidSchema,
});
export type StrategyIdParams = z.infer<typeof StrategyIdParamsSchema>;

export const StrategiesListQuerySchema = z.object({
  includeArchived: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});
export type StrategiesListQuery = z.infer<typeof StrategiesListQuerySchema>;

export const StrategyDetailResponseSchema = z.object({
  strategy: StrategySummarySchema,
  versions: z.array(StrategyVersionRecordSchema),
  reverseTranslationPlainEnglish: z.string().nullable(),
});
export type StrategyDetailResponse = z.infer<typeof StrategyDetailResponseSchema>;

export const TranslateStrategyRequestSchema = z
  .object({
    description: z.string().trim().min(10).max(2000),
    preferredTimeframes: z.array(TimeframeSchema).min(1).max(4).optional(),
    preferredDirections: z.array(SetupDirectionSchema).min(1).max(2).optional(),
    baseParams: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type TranslateStrategyRequest = z.infer<typeof TranslateStrategyRequestSchema>;

export const AiRawStrategyDraftSchema = z
  .object({
    draftName: z.string().trim().min(3).max(80).optional(),
    draftDescription: z.string().trim().max(400).optional(),
    draftParams: z.record(z.string(), z.unknown()).default({}),
    draftRuleAst: z.unknown(),
    assumptions: z.array(z.string().trim().min(1).max(240)).max(8).default([]),
  })
  .strict();
export type AiRawStrategyDraft = z.infer<typeof AiRawStrategyDraftSchema>;

export const TranslateStrategyStatusSchema = z.enum(['VALID', 'REJECTED', 'UNAVAILABLE']);
export type TranslateStrategyStatus = z.infer<typeof TranslateStrategyStatusSchema>;

export const TranslateStrategyResultSchema = z.object({
  status: TranslateStrategyStatusSchema,
  promptVersion: z.string().trim().min(1).max(64),
  provider: z.enum(['gemini', 'ollama', 'deterministic-only']),
  model: z.string().trim().min(1).max(120),
  generatedUtcMs: UtcMsSchema,
  latencyMs: z.number().int().nonnegative(),
  degradedReason: z.string().trim().min(1).nullable(),
  draftName: z.string().trim().min(1).max(80).nullable(),
  draftDescription: z.string().trim().max(400).nullable(),
  draftParams: StrategyMechanicalParamsSchema.nullable(),
  draftRuleAst: StrategyDslDocumentSchema.nullable(),
  strategyHash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
  reverseTranslationPlainEnglish: z.string().nullable(),
  validationIssues: z.array(AstValidationIssueSchema),
  assumptions: z.array(z.string()),
  tokenUsage: z
    .object({
      inputTokens: z.number().int().nonnegative().nullable(),
      outputTokens: z.number().int().nonnegative().nullable(),
    })
    .optional(),
  caveat: z.string().min(1),
});
export type TranslateStrategyResult = z.infer<typeof TranslateStrategyResultSchema>;
