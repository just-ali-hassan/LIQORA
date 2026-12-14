import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  ApprovalTokenClaimsSchema,
  ClientOrderIdSchema,
  type ClientOrderId,
  type OperatingMode,
} from '@liqora/contracts';
import { canonicalizeJson } from './decimal.js';

export const MAX_APPROVAL_TOKEN_TTL_MS = 30_000;

export interface ApprovalTokenClaims {
  readonly tokenId: string;
  readonly clientOrderId: ClientOrderId;
  readonly payloadHash: string;
  readonly mode: Exclude<OperatingMode, 'SIGNAL'>;
  readonly issuedAtUtc: number;
  readonly expiresAtUtc: number;
}

export interface MintApprovalTokenInput {
  readonly tokenId: string;
  readonly clientOrderId: ClientOrderId;
  readonly payloadHash: string;
  readonly mode: Exclude<OperatingMode, 'SIGNAL'>;
  readonly issuedAtUtc: number;
  readonly ttlMs?: number;
  readonly secret: string | Buffer;
}

export interface VerifyTokenOptions {
  readonly secret?: string | Buffer;
  readonly expectedClientOrderId?: ClientOrderId;
  readonly consumedTokenIds?: Set<string>;
}

export interface VerifyTokenResult {
  readonly valid: boolean;
  readonly reason: string | null;
  readonly claims?: ApprovalTokenClaims;
}

function constantTimeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

function signClaimsBase64Url(claimsB64: string, secret: string | Buffer): string {
  return createHmac('sha256', secret).update(claimsB64, 'utf8').digest('base64url');
}

function isValidSecret(secret: string | Buffer | undefined): secret is string | Buffer {
  if (secret === undefined) {
    return false;
  }
  const len = typeof secret === 'string' ? Buffer.byteLength(secret, 'utf8') : secret.byteLength;
  return len >= 16;
}

/**
 * Mints a hash-bound, single-use HMAC-SHA256 approval token (`TTL <= 30s`).
 */
export function mintApprovalToken(input: MintApprovalTokenInput): {
  readonly token: string;
  readonly claims: ApprovalTokenClaims;
} {
  if (!isValidSecret(input.secret)) {
    throw new Error('Approval token HMAC secret must be at least 16 bytes.');
  }
  if (!ClientOrderIdSchema.safeParse(input.clientOrderId).success) {
    throw new Error('clientOrderId must match lq-<ULID>.');
  }
  if (!/^[0-9a-f]{64}$/.test(input.payloadHash)) {
    throw new Error('payloadHash must be a 64-character lowercase SHA-256 hex digest.');
  }
  if (!Number.isInteger(input.issuedAtUtc) || input.issuedAtUtc < 0) {
    throw new Error('issuedAtUtc must be a non-negative integer UTC timestamp.');
  }
  const ttlMs = input.ttlMs ?? MAX_APPROVAL_TOKEN_TTL_MS;
  if (!Number.isInteger(ttlMs) || ttlMs <= 0 || ttlMs > MAX_APPROVAL_TOKEN_TTL_MS) {
    throw new Error(`Approval token TTL must be between 1ms and ${MAX_APPROVAL_TOKEN_TTL_MS}ms.`);
  }

  const claims: ApprovalTokenClaims = ApprovalTokenClaimsSchema.parse({
    tokenId: input.tokenId,
    clientOrderId: input.clientOrderId,
    payloadHash: input.payloadHash,
    mode: input.mode,
    issuedAtUtc: input.issuedAtUtc,
    expiresAtUtc: input.issuedAtUtc + ttlMs,
  });

  const claimsB64 = Buffer.from(canonicalizeJson(claims), 'utf8').toString('base64url');
  const signatureB64 = signClaimsBase64Url(claimsB64, input.secret);
  return {
    token: `${claimsB64}.${signatureB64}`,
    claims,
  };
}

/**
 * Verifies an HMAC-SHA256 single-use 30s approval token.
 * Fails closed on missing secret, malformed structure, signature mismatch, TTL expiry,
 * payloadHash tamper, clientOrderId mismatch, or token replay.
 */
export function verifyApprovalToken(
  token: string,
  expectedPayloadHash: string,
  nowUtcMs: number,
  options?: VerifyTokenOptions,
): VerifyTokenResult {
  if (!options || !isValidSecret(options.secret)) {
    return {
      valid: false,
      reason: 'Verification secret missing or too short.',
    };
  }
  if (!Number.isFinite(nowUtcMs) || !Number.isInteger(nowUtcMs) || nowUtcMs < 0) {
    return {
      valid: false,
      reason: 'Invalid evaluation timestamp.',
    };
  }
  if (typeof token !== 'string') {
    return {
      valid: false,
      reason: 'Malformed approval token.',
    };
  }
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx === token.length - 1 || token.indexOf('.', dotIdx + 1) !== -1) {
    return {
      valid: false,
      reason: 'Malformed approval token format.',
    };
  }

  const claimsB64 = token.slice(0, dotIdx);
  const sigB64 = token.slice(dotIdx + 1);
  const expectedSigB64 = signClaimsBase64Url(claimsB64, options.secret);

  if (!constantTimeStringEqual(sigB64, expectedSigB64)) {
    return {
      valid: false,
      reason: 'Approval token signature mismatch.',
    };
  }

  let parsedRaw: unknown;
  try {
    const jsonText = Buffer.from(claimsB64, 'base64url').toString('utf8');
    parsedRaw = JSON.parse(jsonText);
  } catch {
    return {
      valid: false,
      reason: 'Approval token claims could not be decoded.',
    };
  }

  const parsedClaims = ApprovalTokenClaimsSchema.safeParse(parsedRaw);
  if (!parsedClaims.success) {
    return {
      valid: false,
      reason: 'Approval token claims failed schema validation.',
    };
  }

  const claims = parsedClaims.data;
  if (
    claims.expiresAtUtc <= claims.issuedAtUtc ||
    claims.expiresAtUtc - claims.issuedAtUtc > MAX_APPROVAL_TOKEN_TTL_MS
  ) {
    return {
      valid: false,
      reason: 'Approval token TTL exceeds maximum 30s bound.',
    };
  }

  if (nowUtcMs < claims.issuedAtUtc) {
    return {
      valid: false,
      reason: 'Approval token is not yet valid.',
    };
  }

  if (nowUtcMs > claims.expiresAtUtc) {
    return {
      valid: false,
      reason: 'Approval token expired.',
    };
  }

  if (!constantTimeStringEqual(claims.payloadHash, expectedPayloadHash)) {
    return {
      valid: false,
      reason: 'Approval token payloadHash mismatch.',
    };
  }

  if (
    options.expectedClientOrderId !== undefined &&
    !constantTimeStringEqual(claims.clientOrderId, options.expectedClientOrderId)
  ) {
    return {
      valid: false,
      reason: 'Approval token clientOrderId mismatch.',
    };
  }

  if (options.consumedTokenIds?.has(claims.tokenId)) {
    return {
      valid: false,
      reason: 'Approval token already consumed.',
    };
  }

  options.consumedTokenIds?.add(claims.tokenId);
  return {
    valid: true,
    reason: null,
    claims,
  };
}
