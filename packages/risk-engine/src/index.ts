import type { ClientOrderId, OperatingMode, RiskScope } from '@liqora/contracts';

/**
 * Pure deterministic Risk Engine & 30s approval token contracts (Phase 1A stub).
 * Full limit evaluator & HMAC-SHA256 signer/verifier activate in Phases 6 and 8.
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

export interface ApprovalTokenClaims {
  readonly tokenId: string;
  readonly clientOrderId: ClientOrderId;
  readonly payloadHash: string;
  readonly mode: Exclude<OperatingMode, 'SIGNAL'>;
  readonly issuedAtUtc: number;
  readonly expiresAtUtc: number;
}

export interface VerifyTokenResult {
  readonly valid: boolean;
  readonly reason: string | null;
}

export function verifyApprovalToken(
  _token: string,
  _expectedPayloadHash: string,
  _nowUtcMs: number,
): VerifyTokenResult {
  return {
    valid: false,
    reason: 'Risk Engine token verification is not enabled in Phase 1.',
  };
}
