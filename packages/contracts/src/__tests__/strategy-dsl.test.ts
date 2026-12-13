import { describe, expect, it } from 'vitest';
import {
  AstEvalTraceNodeSchema,
  RuleAstNodeSchema,
  STRATEGY_DSL_MAX_CHILDREN,
  STRATEGY_DSL_MAX_DEPTH,
  STRATEGY_DSL_MAX_NODES,
  STRATEGY_DSL_MAX_RAW_DEPTH,
  STRATEGY_DSL_SCHEMA_VERSION,
  StrategyAstValidationResultSchema,
  StrategyDslDocumentSchema,
  StrategyEvaluationResultSchema,
  measureRuleAstMetrics,
  scanRawAstSafety,
  type RuleAstNode,
  type StrategyDslDocument,
} from '../index.js';

function makeValidDocument(overrides: Partial<StrategyDslDocument> = {}): StrategyDslDocument {
  return {
    dslVersion: STRATEGY_DSL_SCHEMA_VERSION,
    kind: 'strategy_rule_ast',
    root: {
      op: 'ALL',
      rules: [
        { predicate: 'htf_bias', tf: '4h', equals: 'BULLISH' },
        { predicate: 'liquidity_swept', targets: ['PDL', 'ASIAN_LOW'], withinBars: 8 },
        {
          op: 'NOT',
          rule: { predicate: 'in_killzone', killzones: ['ASIAN'] },
        },
        {
          op: 'ANY',
          rules: [
            { predicate: 'fvg_overlap', tf: '15m', unmitigatedOnly: true, minAtrMultiple: 0.25 },
            { predicate: 'ob_overlap', tf: '15m', unmitigatedOnly: true },
          ],
        },
        { predicate: 'rr_ratio', operator: 'between', min: 2.0, max: 5.0 },
      ],
    },
    confluenceRules: [
      {
        key: 'BOS_CONFIRM',
        label: '15m BOS confirmation',
        rule: {
          predicate: 'bos_confirmed',
          tf: '15m',
          direction: 'ALIGNED',
          breakMode: 'body_close',
          withinBars: 16,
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
      allowedDirections: ['LONG'],
      allowedTimeframes: ['15m', '1h'],
    },
    ...overrides,
  };
}

describe('@liqora/contracts Closed-World Strategy Rule AST DSL', () => {
  it('validates a complete versioned StrategyDslDocument and measures AST metrics', () => {
    const doc = makeValidDocument();
    const parsed = StrategyDslDocumentSchema.safeParse(doc);
    expect(parsed.success).toBe(true);

    const metrics = measureRuleAstMetrics(doc.root);
    expect(metrics.maxDepth).toBe(3);
    expect(metrics.nodeCount).toBe(9);
  });

  it('rejects unknown operators, extra properties, and uncataloged predicates', () => {
    const unknownOp = {
      ...makeValidDocument(),
      root: { op: 'XOR', rules: [{ predicate: 'in_killzone', killzones: ['NY_AM'] }] },
    };
    expect(StrategyDslDocumentSchema.safeParse(unknownOp).success).toBe(false);

    const extraProp = {
      ...makeValidDocument(),
      root: {
        predicate: 'in_killzone',
        killzones: ['NY_AM'],
        evilScript: 'process.exit(1)',
      },
    };
    expect(StrategyDslDocumentSchema.safeParse(extraProp).success).toBe(false);

    const badPredicate = {
      ...makeValidDocument(),
      root: { predicate: 'eval_js', code: '1+1' },
    };
    expect(StrategyDslDocumentSchema.safeParse(badPredicate).success).toBe(false);
  });

  it('enforces AST max depth (6) and max node count (64) limits', () => {
    // Depth = 7 exceeds STRATEGY_DSL_MAX_DEPTH = 6
    let deepNode: RuleAstNode = { predicate: 'in_killzone', killzones: ['NY_AM'] };
    for (let i = 0; i < STRATEGY_DSL_MAX_DEPTH; i += 1) {
      deepNode = { op: 'NOT', rule: deepNode };
    }
    expect(RuleAstNodeSchema.safeParse(deepNode).success).toBe(false);

    // Depth = 6 succeeds
    let validDeep: RuleAstNode = { predicate: 'in_killzone', killzones: ['NY_AM'] };
    for (let i = 0; i < STRATEGY_DSL_MAX_DEPTH - 1; i += 1) {
      validDeep = { op: 'NOT', rule: validDeep };
    }
    expect(RuleAstNodeSchema.safeParse(validDeep).success).toBe(true);

    // Node count > 64 (e.g., 5 groups * 14 leaves + 5 + 1 = 76 nodes) fails
    const wideChildren: RuleAstNode[] = Array.from({ length: 5 }, () => ({
      op: 'ALL',
      rules: Array.from({ length: 14 }, () => ({
        predicate: 'in_killzone',
        killzones: ['NY_AM'],
      })),
    }));
    const overNodeLimit = { op: 'ANY', rules: wideChildren };
    expect(RuleAstNodeSchema.safeParse(overNodeLimit).success).toBe(false);

    // Combinator children > 16 fails
    const overChildren = {
      op: 'ALL',
      rules: Array.from({ length: STRATEGY_DSL_MAX_CHILDREN + 1 }, () => ({
        predicate: 'in_killzone',
        killzones: ['NY_AM'],
      })),
    };
    expect(RuleAstNodeSchema.safeParse(overChildren).success).toBe(false);
    expect(STRATEGY_DSL_MAX_NODES).toBe(64);
  });

  it('rejects prototype pollution keys, circular references, non-plain objects, and excessive raw depth', () => {
    const protoJson = JSON.parse('{"__proto__":{"polluted":true},"dslVersion":1}') as unknown;
    const protoScan = scanRawAstSafety(protoJson);
    expect(protoScan.safe).toBe(false);
    expect(protoScan.reason).toContain('Forbidden object property');

    const constructorObj = { constructor: 'bad', dslVersion: 1 };
    expect(scanRawAstSafety(constructorObj).safe).toBe(false);

    const circular: Record<string, unknown> = { op: 'ALL' };
    circular['rules'] = [circular];
    expect(scanRawAstSafety(circular).safe).toBe(false);
    expect(scanRawAstSafety(circular).reason).toContain('Circular');

    expect(scanRawAstSafety(new Map()).safe).toBe(false);
    expect(scanRawAstSafety(null).safe).toBe(false);

    let hostile: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i <= STRATEGY_DSL_MAX_RAW_DEPTH + 1; i += 1) {
      hostile = { nested: hostile };
    }
    expect(scanRawAstSafety(hostile).safe).toBe(false);
  });

  it('enforces rr_ratio bounds, risk caps, and unique confluence keys', () => {
    expect(
      StrategyDslDocumentSchema.safeParse(
        makeValidDocument({
          root: { predicate: 'rr_ratio', operator: 'between', min: 3.0, max: 2.0 },
        }),
      ).success,
    ).toBe(false);

    expect(
      StrategyDslDocumentSchema.safeParse(
        makeValidDocument({
          risk: {
            minRrRatio: 2.0,
            maxRiskPerTradePct: 2.5,
            allowedDirections: ['LONG'],
            allowedTimeframes: ['15m'],
          },
        }),
      ).success,
    ).toBe(false);

    expect(
      StrategyDslDocumentSchema.safeParse(
        makeValidDocument({
          confluenceRules: [
            {
              key: 'DUP_KEY',
              label: 'First rule',
              rule: { predicate: 'in_killzone', killzones: ['NY_AM'] },
            },
            {
              key: 'DUP_KEY',
              label: 'Second rule',
              rule: { predicate: 'in_killzone', killzones: ['LONDON_OPEN'] },
            },
          ],
        }),
      ).success,
    ).toBe(false);
  });

  it('validates AST trace, validation result, and evaluation result schemas', () => {
    const trace = {
      nodePath: 'root',
      nodeKind: 'ALL' as const,
      passed: true,
      reason: 'All child rules passed.',
      evidenceRefIds: ['ob_bull_1'],
      children: [
        {
          nodePath: 'root.rules[0]',
          nodeKind: 'PREDICATE' as const,
          predicate: 'ob_overlap' as const,
          passed: true,
          reason: 'Matched OB',
          evidenceRefIds: ['ob_bull_1'],
        },
      ],
    };
    expect(AstEvalTraceNodeSchema.safeParse(trace).success).toBe(true);

    const validationRes = {
      valid: true,
      issues: [],
      nodeCount: 9,
      maxDepth: 3,
      strategyHash: 'a'.repeat(64),
      document: makeValidDocument(),
    };
    expect(StrategyAstValidationResultSchema.safeParse(validationRes).success).toBe(true);

    const evalRes = {
      dslVersion: 1 as const,
      tf: '15m' as const,
      evaluationNowUtc: 1765480000000,
      strategyHash: 'a'.repeat(64),
      inputHash: 'b'.repeat(64),
      evaluatedSetups: [],
      matchedSetups: [],
    };
    expect(StrategyEvaluationResultSchema.safeParse(evalRes).success).toBe(true);
  });
});
