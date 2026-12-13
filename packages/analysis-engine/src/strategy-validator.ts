import {
  RuleAstNodeSchema,
  StrategyDslDocumentSchema,
  measureRuleAstMetrics,
  scanRawAstSafety,
  type AstValidationIssue,
  type RuleAstNode,
  type StrategyAstValidationResult,
  type StrategyDslDocument,
} from '@liqora/contracts';
import { computeAnalysisInputHash, resolveSmcParams } from './math.js';

/**
 * Computes canonical deterministic SHA-256 `strategyHash` over mechanical params and Rule AST.
 */
export function computeStrategyHash(
  params: Record<string, unknown>,
  ruleAst: StrategyDslDocument,
): string {
  const resolvedParams = resolveSmcParams(params);
  return computeAnalysisInputHash({
    params: resolvedParams,
    ruleAst,
  });
}

function formatZodIssues(
  issues: ReadonlyArray<{
    readonly path: ReadonlyArray<PropertyKey>;
    readonly code: string;
    readonly message: string;
  }>,
): AstValidationIssue[] {
  return issues.map((issue) => ({
    path: issue.path.length > 0 ? issue.path.map((p) => String(p)).join('.') : '$',
    code: issue.code,
    message: issue.message,
  }));
}

/**
 * Validates an untrusted JSON payload against the closed-world `StrategyDslDocumentSchema`.
 * Performs a bounded iterative safety pre-scan before Zod validation to reject circular refs,
 * prototype-pollution keys, and excessive depth/size without stack overflow.
 */
export function validateStrategyAst(
  input: unknown,
  params: Record<string, unknown> = {},
): StrategyAstValidationResult {
  const safety = scanRawAstSafety(input);
  if (!safety.safe) {
    return {
      valid: false,
      issues: [
        {
          path: safety.path,
          code: 'UNSAFE_AST_STRUCTURE',
          message: safety.reason ?? 'Unsafe AST input.',
        },
      ],
      nodeCount: safety.visitedNodes,
      maxDepth: safety.maxDepth,
      strategyHash: null,
    };
  }

  const parsed = StrategyDslDocumentSchema.safeParse(input);
  if (!parsed.success) {
    return {
      valid: false,
      issues: formatZodIssues(parsed.error.issues),
      nodeCount: 0,
      maxDepth: 0,
      strategyHash: null,
    };
  }

  const doc = parsed.data;
  const rootMetrics = measureRuleAstMetrics(doc.root);
  let totalNodes = rootMetrics.nodeCount;
  let maxDepth = rootMetrics.maxDepth;
  for (const cr of doc.confluenceRules) {
    const m = measureRuleAstMetrics(cr.rule);
    totalNodes += m.nodeCount;
    if (m.maxDepth > maxDepth) {
      maxDepth = m.maxDepth;
    }
  }

  return {
    valid: true,
    issues: [],
    nodeCount: totalNodes,
    maxDepth,
    strategyHash: computeStrategyHash(params, doc),
    document: doc,
  };
}

/**
 * Validates a standalone `RuleAstNode` subtree (e.g., partial rule editor checks).
 */
export function validateRuleAstNode(input: unknown): {
  readonly valid: boolean;
  readonly issues: readonly AstValidationIssue[];
  readonly nodeCount: number;
  readonly maxDepth: number;
  readonly node?: RuleAstNode;
} {
  const safety = scanRawAstSafety(input);
  if (!safety.safe) {
    return {
      valid: false,
      issues: [
        {
          path: safety.path,
          code: 'UNSAFE_AST_STRUCTURE',
          message: safety.reason ?? 'Unsafe Rule AST node.',
        },
      ],
      nodeCount: safety.visitedNodes,
      maxDepth: safety.maxDepth,
    };
  }

  const parsed = RuleAstNodeSchema.safeParse(input);
  if (!parsed.success) {
    return {
      valid: false,
      issues: formatZodIssues(parsed.error.issues),
      nodeCount: 0,
      maxDepth: 0,
    };
  }

  const metrics = measureRuleAstMetrics(parsed.data);
  return {
    valid: true,
    issues: [],
    nodeCount: metrics.nodeCount,
    maxDepth: metrics.maxDepth,
    node: parsed.data,
  };
}

/**
 * Generates a deterministic plain-English reverse-translation of a single `RuleAstNode`
 * directly from the validated AST (`FEATURE_DEVELOPMENT.md §5.2`).
 */
export function formatRuleAstNodePlainEnglish(node: RuleAstNode): string {
  if ('op' in node) {
    if (node.op === 'NOT') {
      return `NOT (${formatRuleAstNodePlainEnglish(node.rule)})`;
    }
    const joiner = node.op === 'ALL' ? ' AND ' : ' OR ';
    const parts = node.rules.map((child) => formatRuleAstNodePlainEnglish(child));
    return parts.length === 1 ? parts[0]! : `(${parts.join(joiner)})`;
  }

  switch (node.predicate) {
    case 'htf_bias': {
      const override = node.allowChochOverride
        ? ` (or confirmed CHoCH reversal within ${node.chochLookbackBars ?? 12} bars)`
        : '';
      return `${node.tf} HTF bias equals ${node.equals}${override}`;
    }
    case 'liquidity_swept': {
      const dir = node.direction ? ` [${node.direction}]` : '';
      return `liquidity swept (${node.targets.join(', ')}) within ${node.withinBars} bars${dir}`;
    }
    case 'session_level_swept': {
      const closeMode =
        node.closeBackInside === false ? 'wick or close beyond' : 'close back inside';
      return `session level swept (${node.levels.join(', ')}) with ${closeMode} within ${node.withinBars} bars`;
    }
    case 'bos_confirmed': {
      const mode = node.breakMode ? ` via ${node.breakMode}` : '';
      const lookback = node.withinBars !== undefined ? ` within ${node.withinBars} bars` : '';
      return `${node.tf} ${node.direction} BOS confirmed${mode}${lookback}`;
    }
    case 'choch_confirmed': {
      const mode = node.breakMode ? ` via ${node.breakMode}` : '';
      const lookback = node.withinBars !== undefined ? ` within ${node.withinBars} bars` : '';
      return `${node.tf} ${node.direction} CHoCH confirmed${mode}${lookback}`;
    }
    case 'displacement_present': {
      const atrPart = node.minBodyAtr !== undefined ? ` >= ${node.minBodyAtr}x ATR` : '';
      const ratioPart =
        node.minBodyRatio !== undefined ? ` & body ratio >= ${node.minBodyRatio}` : '';
      const lookback = node.withinBars !== undefined ? ` within ${node.withinBars} bars` : '';
      return `${node.direction} displacement candle${atrPart}${ratioPart}${lookback}`;
    }
    case 'fvg_overlap': {
      const dir = node.direction ? `${node.direction} ` : '';
      const mit = node.unmitigatedOnly ? 'unmitigated ' : '';
      const minGap = node.minAtrMultiple !== undefined ? ` (>= ${node.minAtrMultiple}x ATR)` : '';
      return `${node.tf} ${mit}${dir}FVG POI overlap${minGap}`;
    }
    case 'ob_overlap': {
      const dir = node.direction ? `${node.direction} ` : '';
      const mit = node.unmitigatedOnly ? 'unmitigated ' : '';
      return `${node.tf} ${mit}${dir}Order Block POI overlap`;
    }
    case 'in_killzone':
      return `trigger inside killzone (${node.killzones.join(', ')})`;
    case 'rr_ratio':
      return node.operator === 'between'
        ? `R:R between ${node.min} and ${node.max}`
        : `R:R ${node.operator} ${node.value}`;
  }
}

/**
 * Generates a deterministic plain-English summary for an entire validated `StrategyDslDocument`.
 */
export function formatStrategyAstSummary(doc: StrategyDslDocument): string {
  const sections: string[] = [`Entry Gate: ${formatRuleAstNodePlainEnglish(doc.root)}.`];

  if (doc.confluenceRules.length > 0) {
    const confluenceText = doc.confluenceRules
      .map((c) => `${c.key}: ${formatRuleAstNodePlainEnglish(c.rule)}`)
      .join('; ');
    sections.push(`Confluence Rules (${doc.confluenceRules.length}): ${confluenceText}.`);
  }

  sections.push(
    `Invalidation: ${doc.invalidation.mode} (${doc.invalidation.atrBufferMultiple}x ATR buffer, close=${doc.invalidation.requireCloseInvalidation ? 'required' : 'optional'}).`,
  );
  sections.push(
    `Risk Bounds: min R:R ${doc.risk.minRrRatio}, max risk/trade ${doc.risk.maxRiskPerTradePct}%, directions [${doc.risk.allowedDirections.join(', ')}], timeframes [${doc.risk.allowedTimeframes.join(', ')}].`,
  );

  return sections.join(' ');
}
