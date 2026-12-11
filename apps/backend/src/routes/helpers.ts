import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  ERROR_HTTP_STATUS,
  type ApiErrorResponse,
  type Clock,
  type ErrorCode,
} from '@liqora/contracts';
import { buildErrorEnvelope } from '../plugins/security.js';

export interface ApiSuccessEnvelope<T> {
  readonly ok: true;
  readonly data: T;
  readonly meta: {
    readonly requestId: string;
    readonly serverTimeUtcMs: number;
    readonly nextCursor?: string;
  };
}

export function sendSuccess<T>(
  request: FastifyRequest,
  reply: FastifyReply,
  clock: Clock,
  data: T,
  options: { statusCode?: number; nextCursor?: string } = {},
): FastifyReply {
  const meta: ApiSuccessEnvelope<T>['meta'] = {
    requestId: String(request.id),
    serverTimeUtcMs: clock.nowUtcMs(),
  };
  if (options.nextCursor !== undefined) {
    (meta as { nextCursor?: string }).nextCursor = options.nextCursor;
  }

  const body: ApiSuccessEnvelope<T> = {
    ok: true,
    data,
    meta,
  };

  return reply.code(options.statusCode ?? 200).send(body);
}

export function sendDomainError(
  request: FastifyRequest,
  reply: FastifyReply,
  code: ErrorCode,
  message: string,
  details?: Record<string, unknown>,
): FastifyReply {
  const statusCode = ERROR_HTTP_STATUS[code];
  const body: ApiErrorResponse = buildErrorEnvelope(code, message, String(request.id), details);
  return reply.code(statusCode).send(body);
}
