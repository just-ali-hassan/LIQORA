import { z } from 'zod';
import { UtcMsSchema } from './common.js';

/**
 * Canonical REST & system error code catalog (`API.md §4`).
 */
export const ErrorCodeSchema = z.enum([
  'VALIDATION_ERROR',
  'CONFIRMATION_REQUIRED',
  'UNAUTHORIZED',
  'LIVE_LOCKED',
  'NOT_FOUND',
  'DUPLICATE_ORDER',
  'PAYLOAD_MISMATCH',
  'TOKEN_EXPIRED',
  'RISK_REJECTED',
  'MARKET_CLOSED',
  'EMERGENCY_STOP_ACTIVE',
  'TILT_LOCKED',
  'UNKNOWN_ORDER_LOCK',
  'RATE_LIMITED',
  'FEED_STALE',
  'CLOCK_DRIFT_BLOCK',
  'BROKER_ERROR',
  'INVALID_TRANSITION',
  'AI_UNAVAILABLE',
  'STORAGE_CRITICAL',
]);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

/**
 * Canonical HTTP status code mapping for each domain error code.
 */
export const ERROR_HTTP_STATUS: Record<ErrorCode, number> = {
  VALIDATION_ERROR: 400,
  CONFIRMATION_REQUIRED: 400,
  UNAUTHORIZED: 401,
  LIVE_LOCKED: 403,
  NOT_FOUND: 404,
  DUPLICATE_ORDER: 409,
  PAYLOAD_MISMATCH: 409,
  TOKEN_EXPIRED: 409,
  INVALID_TRANSITION: 409,
  RISK_REJECTED: 422,
  MARKET_CLOSED: 422,
  CLOCK_DRIFT_BLOCK: 422,
  EMERGENCY_STOP_ACTIVE: 423,
  TILT_LOCKED: 423,
  UNKNOWN_ORDER_LOCK: 423,
  RATE_LIMITED: 429,
  BROKER_ERROR: 502,
  FEED_STALE: 503,
  AI_UNAVAILABLE: 503,
  STORAGE_CRITICAL: 503,
};

/**
 * Uniform REST response metadata envelope (`API.md §2.1`).
 */
export const ApiMetaSchema = z.object({
  requestId: z.string().min(1),
  serverTimeUtcMs: UtcMsSchema,
  nextCursor: z.string().optional(),
});
export type ApiMeta = z.infer<typeof ApiMetaSchema>;

/**
 * Uniform REST error response envelope (`API.md §2.1`).
 */
export const ApiErrorResponseSchema = z.object({
  ok: z.literal(false),
  error: z.object({
    code: ErrorCodeSchema,
    message: z.string().min(1),
    details: z.record(z.string(), z.unknown()).optional(),
    requestId: z.string().min(1),
  }),
});
export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>;

/**
 * Factory for typed REST success response envelopes (`API.md §2.1`).
 */
export function apiSuccessSchema<T extends z.ZodTypeAny>(dataSchema: T) {
  return z.object({
    ok: z.literal(true),
    data: dataSchema,
    meta: ApiMetaSchema,
  });
}
