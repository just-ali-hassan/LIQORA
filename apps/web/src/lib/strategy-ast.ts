import {
  AstBreakModeSchema,
  AstDirectionMatchSchema,
  AstHtfBiasEqualsSchema,
  AstHtfBiasTargetSchema,
  AstInvalidationModeSchema,
  AstKillzoneSchema,
  AstLiquidityTargetSchema,
  AstPredicateNameSchema,
  AstSessionLevelSchema,
  AstStructureTimeframeSchema,
  STRATEGY_DSL_SCHEMA_VERSION,
  StrategyDslDocumentSchema,
  StrategyMechanicalParamsSchema,
  type AstPredicateName,
  type AstValidationIssue,
  type RuleAstNode,
  type RulePredicateNode,
  type StrategyDslDocument,
  type StrategyMechanicalParams,
} from '@liqora/contracts';

export const PREDICATE_OPTIONS: readonly AstPredicateName[] = AstPredicateNameSchema.options;
export const HTF_BIAS_TARGET_OPTIONS = AstHtfBiasTargetSchema.options;
export const HTF_BIAS_EQUALS_OPTIONS = AstHtfBiasEqualsSchema.options;
export const DIRECTION_MATCH_OPTIONS = AstDirectionMatchSchema.options;
export const LIQUIDITY_TARGET_OPTIONS = AstLiquidityTargetSchema.options;
export const SESSION_LEVEL_OPTIONS = AstSessionLevelSchema.options;
export const KILLZONE_OPTIONS = AstKillzoneSchema.options;
export const BREAK_MODE_OPTIONS = AstBreakModeSchema.options;
export const STRUCTURE_TF_OPTIONS = AstStructureTimeframeSchema.options;
export const INVALIDATION_MODE_OPTIONS = AstInvalidationModeSchema.options;

export const DEFAULT_MECHANICAL_PARAMS: StrategyMechanicalParams =
  StrategyMechanicalParamsSchema.parse({});

export const DEFAULT_DRAFT_RULE_AST: StrategyDslDocument = {
  dslVersion: STRATEGY_DSL_SCHEMA_VERSION,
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
        predicate: 'liquidity_swept',
        targets: ['OPPOSING_LIQUIDITY'],
        withinBars: 24,
        direction: 'ALIGNED',
      },
    },
    {
      key: 'ACTIVE_KILLZONE',
      label: 'Trigger confirmed inside an active ICT Killzone window',
      rule: {
        predicate: 'in_killzone',
        killzones: ['LONDON_OPEN', 'NY_AM', 'NY_SILVER_BULLET'],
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

export function createDefaultPredicate(predicate: AstPredicateName): RulePredicateNode {
  switch (predicate) {
    case 'htf_bias':
      return {
        predicate: 'htf_bias',
        tf: 'OVERALL',
        equals: 'ALIGNED',
        allowChochOverride: true,
        chochLookbackBars: 12,
      };
    case 'liquidity_swept':
      return {
        predicate: 'liquidity_swept',
        targets: ['PDL', 'ASIAN_LOW'],
        withinBars: 12,
        direction: 'ALIGNED',
      };
    case 'session_level_swept':
      return {
        predicate: 'session_level_swept',
        levels: ['PDH', 'PDL'],
        withinBars: 16,
        closeBackInside: true,
      };
    case 'bos_confirmed':
      return {
        predicate: 'bos_confirmed',
        tf: 'ENTRY',
        direction: 'ALIGNED',
        breakMode: 'body_close',
        withinBars: 16,
      };
    case 'choch_confirmed':
      return {
        predicate: 'choch_confirmed',
        tf: 'ENTRY',
        direction: 'ALIGNED',
        breakMode: 'body_close',
        withinBars: 16,
      };
    case 'displacement_present':
      return {
        predicate: 'displacement_present',
        direction: 'ALIGNED',
        minBodyAtr: 1.5,
        minBodyRatio: 0.65,
        withinBars: 4,
      };
    case 'fvg_overlap':
      return {
        predicate: 'fvg_overlap',
        tf: 'ENTRY',
        direction: 'ALIGNED',
        unmitigatedOnly: true,
      };
    case 'ob_overlap':
      return {
        predicate: 'ob_overlap',
        tf: 'ENTRY',
        direction: 'ALIGNED',
        unmitigatedOnly: true,
      };
    case 'in_killzone':
      return {
        predicate: 'in_killzone',
        killzones: ['LONDON_OPEN', 'NY_AM'],
      };
    case 'rr_ratio':
      return {
        predicate: 'rr_ratio',
        operator: '>=',
        value: 2.0,
      };
  }
}

export function createDefaultAstNode(kind: 'ALL' | 'ANY' | 'NOT' | AstPredicateName): RuleAstNode {
  if (kind === 'ALL') {
    return { op: 'ALL', rules: [createDefaultPredicate('htf_bias')] };
  }
  if (kind === 'ANY') {
    return { op: 'ANY', rules: [createDefaultPredicate('ob_overlap')] };
  }
  if (kind === 'NOT') {
    return { op: 'NOT', rule: createDefaultPredicate('in_killzone') };
  }
  return createDefaultPredicate(kind);
}

export function resolveParamsDraft(
  raw: Record<string, unknown> | undefined,
): StrategyMechanicalParams {
  const parsed = StrategyMechanicalParamsSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : { ...DEFAULT_MECHANICAL_PARAMS };
}

export function resolveAstDraft(raw: Record<string, unknown> | undefined): StrategyDslDocument {
  const parsed = StrategyDslDocumentSchema.safeParse(raw);
  if (parsed.success) {
    return structuredClone(parsed.data);
  }
  return structuredClone(DEFAULT_DRAFT_RULE_AST);
}

export function extractValidationIssuesFromError(
  details: Readonly<Record<string, unknown>> | undefined,
): AstValidationIssue[] {
  const rawIssues = details?.['issues'];
  if (!Array.isArray(rawIssues)) {
    return [];
  }
  const issues: AstValidationIssue[] = [];
  for (const item of rawIssues) {
    if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      const rawPath = rec['path'];
      const path = Array.isArray(rawPath)
        ? rawPath.map((p) => String(p)).join('.') || '$'
        : typeof rawPath === 'string' && rawPath.length > 0
          ? rawPath
          : '$';
      const code = typeof rec['code'] === 'string' ? rec['code'] : 'VALIDATION_ERROR';
      const message =
        typeof rec['message'] === 'string' ? rec['message'] : 'Invalid strategy definition.';
      issues.push({ path, code, message });
    }
  }
  return issues;
}

export function formatShortHash(hash: string | null | undefined, length = 12): string {
  if (!hash) {
    return '—';
  }
  return hash.slice(0, length);
}

export function formatStrategyLabel(name: string, versionNumber: number): string {
  const trimmed = name.trim();
  const suffix = `v${versionNumber}`;
  if (trimmed.toLowerCase().endsWith(suffix.toLowerCase())) {
    return trimmed;
  }
  return `${trimmed} ${suffix}`;
}

export function deriveSlugSuggestion(name: string): string {
  const cleaned = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned.length >= 3 ? cleaned : 'custom-strategy';
}
