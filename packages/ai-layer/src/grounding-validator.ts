import {
  AiStructuredExplanationSchema,
  MANDATORY_AI_CAVEAT,
  type AiConfidenceLevel,
  type AiGroundedLevels,
  type AiStructuredExplanation,
  type ExplainSignalInput,
} from '@liqora/contracts';

export type GroundedValidationResult =
  | { readonly ok: true; readonly explanation: AiStructuredExplanation }
  | { readonly ok: false; readonly reason: string };

const LABELED_LEVEL_MENTION_REGEX =
  /\b(entry|sl|stop\s*loss|tp1|tp2|take\s*profit|target|invalidation)\b(?:\s+price)?\s*(?:at|is|:|=|@|around|near|above|below)?\s*\$?(-?\d[\d,]*(?:\.\d+)?)(?!\s*(?:ticks?|pips?|bars?|candles?|pts?|points?|r\b|%|x\b|m\b|h\b|d\b|\/|:))/gi;

const FORBIDDEN_EXECUTION_OR_GUARANTEE_REGEX =
  /\b(execute\s+(?:this\s+)?(?:buy|sell|long|short|trade|order)|place\s+(?:a\s+)?(?:market|limit)\s+order|submit\s+(?:the\s+)?order|auto[- ]?execute|override\s+risk|guaranteed\s+profit|100%\s+(?:win|sure|certain|profitable)|sure[- ]?shot|risk[- ]?free\s+trade)\b/i;

/**
 * Exact canonical decimal string normalization without IEEE-754 float drift.
 */
function normalizeDecimalTuple(
  raw: string,
): { sign: 1 | -1; digits: string; scale: number } | null {
  const cleaned = raw.replaceAll(',', '').trim();
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(cleaned);
  if (!match) {
    return null;
  }
  const sign: 1 | -1 = match[1] === '-' ? -1 : 1;
  const intPart = (match[2] ?? '0').replace(/^0+(?=\d)/, '');
  const fracPart = (match[3] ?? '').replace(/0+$/, '');
  const combined = `${intPart}${fracPart}`.replace(/^0+(?=\d)/, '');
  if (combined === '0') {
    return { sign: 1, digits: '0', scale: 0 };
  }
  return { sign, digits: combined, scale: fracPart.length };
}

export function canonicalDecimalEquals(a: string, b: string): boolean {
  const normA = normalizeDecimalTuple(a);
  const normB = normalizeDecimalTuple(b);
  if (!normA || !normB) {
    return false;
  }
  if (normA.digits === '0' && normB.digits === '0') {
    return true;
  }
  return normA.sign === normB.sign && normA.digits === normB.digits && normA.scale === normB.scale;
}

function collectAllowedNumericDecimals(input: ExplainSignalInput): readonly string[] {
  const candidates: Array<string | null | undefined> = [
    input.entryPrice,
    input.slPrice,
    input.tp1Price,
    input.tp2Price,
    input.invalidationPrice,
    input.evidence.poiHighPrice,
    input.evidence.poiLowPrice,
  ];
  return candidates.filter((v): v is string => typeof v === 'string' && v.length > 0);
}

function validateGroundedLevels(
  levels: AiGroundedLevels,
  input: ExplainSignalInput,
): string | null {
  if (levels.direction !== input.direction) {
    return `groundedLevels.direction mismatch (${levels.direction} !== ${input.direction})`;
  }
  if (levels.grade !== input.grade) {
    return `groundedLevels.grade mismatch (${levels.grade} !== ${input.grade})`;
  }
  if (!canonicalDecimalEquals(levels.entryPrice, input.entryPrice)) {
    return `groundedLevels.entryPrice drift (${levels.entryPrice} !== ${input.entryPrice})`;
  }
  if (!canonicalDecimalEquals(levels.slPrice, input.slPrice)) {
    return `groundedLevels.slPrice drift (${levels.slPrice} !== ${input.slPrice})`;
  }
  if (!canonicalDecimalEquals(levels.tp1Price, input.tp1Price)) {
    return `groundedLevels.tp1Price drift (${levels.tp1Price} !== ${input.tp1Price})`;
  }
  if (input.tp2Price === null) {
    if (levels.tp2Price !== null) {
      return `groundedLevels.tp2Price drift (${levels.tp2Price} !== null)`;
    }
  } else if (levels.tp2Price === null || !canonicalDecimalEquals(levels.tp2Price, input.tp2Price)) {
    return `groundedLevels.tp2Price drift (${String(levels.tp2Price)} !== ${input.tp2Price})`;
  }
  if (!canonicalDecimalEquals(levels.invalidationPrice, input.invalidationPrice)) {
    return `groundedLevels.invalidationPrice drift (${levels.invalidationPrice} !== ${input.invalidationPrice})`;
  }
  if (Math.abs(levels.rrRatio - input.rrRatio) > 1e-6) {
    return `groundedLevels.rrRatio drift (${levels.rrRatio} !== ${input.rrRatio})`;
  }
  return null;
}

function findDriftedLevelMention(
  explanation: AiStructuredExplanation,
  input: ExplainSignalInput,
): string | null {
  const allowedPrices = collectAllowedNumericDecimals(input);
  const textFields = [
    explanation.rationale,
    explanation.invalidationSummary,
    explanation.riskRewardSummary,
    explanation.qualifiedConfidence.evidenceBasis,
    ...explanation.evidenceChecklist,
  ];

  for (const field of textFields) {
    LABELED_LEVEL_MENTION_REGEX.lastIndex = 0;
    let match = LABELED_LEVEL_MENTION_REGEX.exec(field);
    while (match !== null) {
      const label = match[1] ?? 'level';
      const mentionedValue = match[2] ?? '';
      const matchesAllowedPrice = allowedPrices.some((allowed) =>
        canonicalDecimalEquals(mentionedValue, allowed),
      );
      if (!matchesAllowedPrice) {
        return `Unverified numeric level mention in narrative (${label}: ${mentionedValue})`;
      }
      match = LABELED_LEVEL_MENTION_REGEX.exec(field);
    }
  }

  return null;
}

function findForbiddenAdvisoryViolation(explanation: AiStructuredExplanation): string | null {
  const textFields = [
    explanation.rationale,
    explanation.invalidationSummary,
    explanation.riskRewardSummary,
    explanation.qualifiedConfidence.evidenceBasis,
    ...explanation.evidenceChecklist,
  ];

  for (const field of textFields) {
    const match = FORBIDDEN_EXECUTION_OR_GUARANTEE_REGEX.exec(field);
    if (match) {
      return `Forbidden execution or certainty claim detected ("${match[0]}")`;
    }
  }

  return null;
}

/**
 * Strictly parses, Zod-validates, and verifies grounding & advisory-only invariants on raw LLM JSON.
 */
export function validateGroundedExplanation(
  rawText: string,
  input: ExplainSignalInput,
): GroundedValidationResult {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) {
    return { ok: false, reason: 'Empty AI provider response' };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(trimmed);
  } catch {
    return { ok: false, reason: 'Malformed non-JSON AI provider response' };
  }

  const parsedSchema = AiStructuredExplanationSchema.safeParse(parsedJson);
  if (!parsedSchema.success) {
    const firstIssue = parsedSchema.error.issues[0];
    const path = firstIssue ? firstIssue.path.join('.') : 'root';
    const msg = firstIssue ? firstIssue.message : 'Schema validation failed';
    return { ok: false, reason: `AI output failed Zod validation (${path}: ${msg})` };
  }

  const explanation = parsedSchema.data;

  const levelsError = validateGroundedLevels(explanation.groundedLevels, input);
  if (levelsError !== null) {
    return { ok: false, reason: levelsError };
  }

  const driftError = findDriftedLevelMention(explanation, input);
  if (driftError !== null) {
    return { ok: false, reason: driftError };
  }

  const advisoryError = findForbiddenAdvisoryViolation(explanation);
  if (advisoryError !== null) {
    return { ok: false, reason: advisoryError };
  }

  return { ok: true, explanation };
}

/**
 * Pure deterministic fallback explanation produced directly from the Phase 3 signal snapshot
 * when both Gemini and Ollama are unconfigured, failing, or tripped by circuit breakers.
 */
export function buildDeterministicFallbackExplanation(
  input: ExplainSignalInput,
): AiStructuredExplanation {
  const confidenceLevel: AiConfidenceLevel =
    input.grade === 'A+' ? 'HIGH' : input.grade === 'A' ? 'MODERATE' : 'LOW';
  const tp2Text = input.tp2Price !== null ? `, TP2 ${input.tp2Price}` : '';

  const checklistLines = input.evidence.checklist.map(
    (item) => `${item.passed ? 'Confirmed' : 'Not met'} (${item.ruleKey}): ${item.reason}`,
  );

  const kzText =
    input.evidence.activeKillzones.length > 0
      ? `Active killzones: ${input.evidence.activeKillzones.join(', ')}.`
      : 'Outside tracked ICT killzone windows.';

  const rationale =
    input.direction === 'NO_SETUP'
      ? `${input.symbol} ${input.tf} evaluated under ${input.strategyName}: no qualifying directional setup detected (${input.evidence.passedRulesCount}/6 rules met; MTF alignment ${input.evidence.mtfConfluence.alignment}). Deterministic summary only — AI narrative unavailable.`
      : `${input.symbol} ${input.tf} ${input.direction} setup graded ${input.grade} under ${input.strategyName} (${input.evidence.passedRulesCount}/6 rules confirmed, MTF alignment ${input.evidence.mtfConfluence.alignment}, confluence score ${input.evidence.mtfConfluence.confluenceScore}/100). ${kzText} Deterministic summary only — AI narrative unavailable.`;

  return AiStructuredExplanationSchema.parse({
    rationale,
    invalidationSummary: `Invalidation at ${input.invalidationPrice}: ${input.evidence.invalidationRule}`,
    riskRewardSummary: `Deterministic plan: Entry ${input.entryPrice}, SL ${input.slPrice}, TP1 ${input.tp1Price}${tp2Text}, R:R ${input.rrRatio.toFixed(2)}.`,
    qualifiedConfidence: {
      level: confidenceLevel,
      evidenceBasis: `Deterministic rule summary only (${input.evidence.passedRulesCount}/6 rules confirmed, grade ${input.grade}); AI explanation unavailable.`,
    },
    evidenceChecklist: checklistLines,
    caveat: MANDATORY_AI_CAVEAT,
    groundedLevels: {
      direction: input.direction,
      grade: input.grade,
      entryPrice: input.entryPrice,
      slPrice: input.slPrice,
      tp1Price: input.tp1Price,
      tp2Price: input.tp2Price,
      invalidationPrice: input.invalidationPrice,
      rrRatio: input.rrRatio,
    },
  });
}
