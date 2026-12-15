import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { ListTurboEvaluationsQuerySchema, type Clock } from '@liqora/contracts';
import { TurboRepoError, type StorageRuntime } from '@liqora/storage';
import type { SlidingWindowRateLimiter } from '../services/rate-limiter.js';
import { ExecutionServiceError } from '../services/execution-service.js';
import { TurboServiceError, type TurboService } from '../services/turbo-service.js';
import { sendDomainError, sendSuccess } from './helpers.js';

export interface TurboRouteDeps {
  readonly clock: Clock;
  readonly storage: StorageRuntime;
  readonly turboService: TurboService;
  readonly turboMutationRateLimiter: SlidingWindowRateLimiter;
}

function handleTurboError(
  request: FastifyRequest,
  reply: FastifyReply,
  err: unknown,
): FastifyReply {
  if (err instanceof TurboServiceError) {
    return sendDomainError(request, reply, err.code, err.message, err.details);
  }
  if (err instanceof ExecutionServiceError) {
    return sendDomainError(request, reply, err.code, err.message, err.details);
  }
  if (err instanceof TurboRepoError) {
    const mapped =
      err.code === 'NOT_FOUND'
        ? 'NOT_FOUND'
        : err.code === 'CONFLICT'
          ? 'DUPLICATE_ORDER'
          : 'VALIDATION_ERROR';
    return sendDomainError(request, reply, mapped, err.message);
  }
  throw err;
}

export function registerTurboRoutes(app: FastifyInstance, deps: TurboRouteDeps): void {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  const checkRateLimit = (request: FastifyRequest, reply: FastifyReply): boolean => {
    const rateCheck = deps.turboMutationRateLimiter.consume('turbo:mutation');
    if (!rateCheck.allowed) {
      reply.header('Retry-After', String(rateCheck.retryAfterSec));
      void sendDomainError(
        request,
        reply,
        'RATE_LIMITED',
        `Turbo mutation rate limit exceeded. Retry after ${rateCheck.retryAfterSec}s.`,
        { retryAfterSec: rateCheck.retryAfterSec },
      );
      return false;
    }
    return true;
  };

  typedApp.get('/api/v1/turbo/status', async (request, reply) => {
    try {
      const status = deps.turboService.getStatus();
      return sendSuccess(request, reply, deps.clock, status);
    } catch (err) {
      return handleTurboError(request, reply, err);
    }
  });

  typedApp.get(
    '/api/v1/turbo/evaluations',
    {
      schema: {
        querystring: ListTurboEvaluationsQuerySchema,
      },
    },
    async (request, reply) => {
      try {
        const result = deps.storage.repos.turbo.listEvaluations({
          limit: request.query.limit,
          ...(request.query.cursor !== undefined ? { cursor: request.query.cursor } : {}),
          ...(request.query.outcome !== undefined ? { outcome: request.query.outcome } : {}),
          ...(request.query.symbol !== undefined ? { symbol: request.query.symbol } : {}),
        });
        return sendSuccess(
          request,
          reply,
          deps.clock,
          { items: result.items },
          result.nextCursor ? { nextCursor: result.nextCursor } : {},
        );
      } catch (err) {
        return handleTurboError(request, reply, err);
      }
    },
  );

  typedApp.put('/api/v1/turbo/policy', async (request, reply) => {
    if (!checkRateLimit(request, reply)) {
      return reply;
    }
    try {
      const result = deps.turboService.updatePolicy(request.body ?? {}, 'PUT', {
        source: 'api:turbo:policy:put',
        correlationId: String(request.id),
      });
      return sendSuccess(request, reply, deps.clock, result);
    } catch (err) {
      return handleTurboError(request, reply, err);
    }
  });

  typedApp.patch('/api/v1/turbo/policy', async (request, reply) => {
    if (!checkRateLimit(request, reply)) {
      return reply;
    }
    try {
      const result = deps.turboService.updatePolicy(request.body ?? {}, 'PATCH', {
        source: 'api:turbo:policy:patch',
        correlationId: String(request.id),
      });
      return sendSuccess(request, reply, deps.clock, result);
    } catch (err) {
      return handleTurboError(request, reply, err);
    }
  });

  typedApp.post('/api/v1/turbo/arm', async (request, reply) => {
    if (!checkRateLimit(request, reply)) {
      return reply;
    }
    try {
      const status = deps.turboService.arm(request.body ?? {}, {
        source: 'api:turbo:arm',
        correlationId: String(request.id),
      });
      return sendSuccess(request, reply, deps.clock, status);
    } catch (err) {
      return handleTurboError(request, reply, err);
    }
  });

  // Immediate, idempotent, zero-friction manual disarm (never throttled)
  typedApp.post('/api/v1/turbo/disarm', async (request, reply) => {
    try {
      const status = deps.turboService.disarm(request.body ?? {}, {
        source: 'api:turbo:disarm',
        correlationId: String(request.id),
      });
      return sendSuccess(request, reply, deps.clock, status);
    } catch (err) {
      return handleTurboError(request, reply, err);
    }
  });
}
