import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import {
  ClientOrderIdSchema,
  ClosePaperPositionRequestSchema,
  PaperAccountResetRequestSchema,
  PaperFillsQuerySchema,
  PaperOrderIdParamsSchema,
  PaperOrdersQuerySchema,
  PaperPositionIdParamsSchema,
  PaperPositionsQuerySchema,
  PlacePaperOrderRequestSchema,
  RiskPreviewRequestSchema,
  type Clock,
} from '@liqora/contracts';
import { PaperTradingRepoError, type StorageRuntime } from '@liqora/storage';
import type { BackendConfig } from '../config.js';
import { PaperServiceError, type PaperService } from '../services/paper-service.js';
import type { SlidingWindowRateLimiter } from '../services/rate-limiter.js';
import { sendDomainError, sendSuccess } from './helpers.js';

export interface PaperRouteDeps {
  readonly config: BackendConfig;
  readonly clock: Clock;
  readonly storage: StorageRuntime;
  readonly paperService: PaperService;
  readonly paperMutationRateLimiter: SlidingWindowRateLimiter;
}

function handlePaperError(
  request: FastifyRequest,
  reply: FastifyReply,
  err: unknown,
): FastifyReply {
  if (err instanceof PaperServiceError) {
    const mappedCode = err.code === 'CONFLICT' ? 'DUPLICATE_ORDER' : err.code;
    return sendDomainError(request, reply, mappedCode, err.message, err.details);
  }
  if (err instanceof PaperTradingRepoError) {
    const mappedCode = err.code === 'CONFLICT' ? 'DUPLICATE_ORDER' : err.code;
    return sendDomainError(request, reply, mappedCode, err.message);
  }
  throw err;
}

export function registerPaperRoutes(app: FastifyInstance, deps: PaperRouteDeps): void {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.get('/api/v1/paper/account', async (request, reply) => {
    const account = deps.paperService.getAccountDetail();
    const riskState = deps.storage.repos.riskState.get('PAPER');
    return sendSuccess(request, reply, deps.clock, {
      ...account,
      riskState,
    });
  });

  typedApp.post('/api/v1/paper/account/reset', async (request, reply) => {
    const rateCheck = deps.paperMutationRateLimiter.consume('paper:mutation');
    if (!rateCheck.allowed) {
      reply.header('Retry-After', String(rateCheck.retryAfterSec));
      return sendDomainError(
        request,
        reply,
        'RATE_LIMITED',
        `Paper mutation rate limit exceeded. Retry after ${rateCheck.retryAfterSec}s.`,
        { retryAfterSec: rateCheck.retryAfterSec },
      );
    }

    const parsed = PaperAccountResetRequestSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendDomainError(
        request,
        reply,
        'VALIDATION_ERROR',
        'Invalid paper account reset request.',
        { issues: parsed.error.issues },
      );
    }

    const detail = deps.paperService.resetAccount(
      {
        initialBalance: parsed.data.initialBalance,
        reason: parsed.data.reason ?? 'Owner reset paper account',
      },
      {
        source: 'api:paper:reset',
        correlationId: String(request.id),
      },
    );

    const riskState = deps.storage.repos.riskState.get('PAPER');
    return sendSuccess(request, reply, deps.clock, {
      ...detail,
      riskState,
    });
  });

  typedApp.get(
    '/api/v1/paper/orders',
    {
      schema: {
        querystring: PaperOrdersQuerySchema,
      },
    },
    async (request, reply) => {
      try {
        const result = deps.storage.repos.paper.listOrders({
          limit: request.query.limit,
          activeEpochOnly: true,
          ...(request.query.cursor !== undefined ? { cursor: request.query.cursor } : {}),
          ...(request.query.status !== undefined ? { status: request.query.status } : {}),
          ...(request.query.symbol !== undefined ? { symbol: request.query.symbol } : {}),
        });

        return sendSuccess(
          request,
          reply,
          deps.clock,
          {
            mode: 'PAPER_SIMULATED' as const,
            items: result.items,
          },
          result.nextCursor ? { nextCursor: result.nextCursor } : {},
        );
      } catch (err) {
        return handlePaperError(request, reply, err);
      }
    },
  );

  typedApp.post('/api/v1/paper/orders', async (request, reply) => {
    const rateCheck = deps.paperMutationRateLimiter.consume('paper:mutation');
    if (!rateCheck.allowed) {
      reply.header('Retry-After', String(rateCheck.retryAfterSec));
      return sendDomainError(
        request,
        reply,
        'RATE_LIMITED',
        `Paper mutation rate limit exceeded. Retry after ${rateCheck.retryAfterSec}s.`,
        { retryAfterSec: rateCheck.retryAfterSec },
      );
    }

    const rawIdempotencyKey = request.headers['idempotency-key'];
    const keyValue = typeof rawIdempotencyKey === 'string' ? rawIdempotencyKey.trim() : '';
    const keyParsed = ClientOrderIdSchema.safeParse(keyValue);
    if (!keyParsed.success) {
      return sendDomainError(
        request,
        reply,
        'VALIDATION_ERROR',
        'Missing or invalid Idempotency-Key header (expected lq-<ULID>).',
        { issues: keyParsed.error.issues },
      );
    }

    const parsed = PlacePaperOrderRequestSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendDomainError(
        request,
        reply,
        'VALIDATION_ERROR',
        'Invalid paper order request body.',
        { issues: parsed.error.issues },
      );
    }

    try {
      const result = deps.paperService.placeOrder(keyParsed.data, parsed.data, {
        source: 'api:paper:orders:create',
        correlationId: String(request.id),
      });

      return sendSuccess(request, reply, deps.clock, result, {
        statusCode: result.idempotentReplay ? 200 : 201,
      });
    } catch (err) {
      return handlePaperError(request, reply, err);
    }
  });

  typedApp.delete(
    '/api/v1/paper/orders/:id',
    {
      schema: {
        params: PaperOrderIdParamsSchema,
      },
    },
    async (request, reply) => {
      const rateCheck = deps.paperMutationRateLimiter.consume('paper:mutation');
      if (!rateCheck.allowed) {
        reply.header('Retry-After', String(rateCheck.retryAfterSec));
        return sendDomainError(
          request,
          reply,
          'RATE_LIMITED',
          `Paper mutation rate limit exceeded. Retry after ${rateCheck.retryAfterSec}s.`,
          { retryAfterSec: rateCheck.retryAfterSec },
        );
      }

      try {
        const result = deps.paperService.cancelOrder(request.params.id, {
          source: 'api:paper:orders:cancel',
          correlationId: String(request.id),
        });
        return sendSuccess(request, reply, deps.clock, result);
      } catch (err) {
        return handlePaperError(request, reply, err);
      }
    },
  );

  typedApp.get(
    '/api/v1/paper/positions',
    {
      schema: {
        querystring: PaperPositionsQuerySchema,
      },
    },
    async (request, reply) => {
      const items = deps.storage.repos.paper.listPositions({
        activeEpochOnly: true,
        ...(request.query.status !== undefined ? { status: request.query.status } : {}),
        ...(request.query.symbol !== undefined ? { symbol: request.query.symbol } : {}),
      });

      return sendSuccess(request, reply, deps.clock, {
        mode: 'PAPER_SIMULATED' as const,
        items,
      });
    },
  );

  typedApp.post(
    '/api/v1/paper/positions/:id/close',
    {
      schema: {
        params: PaperPositionIdParamsSchema,
      },
    },
    async (request, reply) => {
      const rateCheck = deps.paperMutationRateLimiter.consume('paper:mutation');
      if (!rateCheck.allowed) {
        reply.header('Retry-After', String(rateCheck.retryAfterSec));
        return sendDomainError(
          request,
          reply,
          'RATE_LIMITED',
          `Paper mutation rate limit exceeded. Retry after ${rateCheck.retryAfterSec}s.`,
          { retryAfterSec: rateCheck.retryAfterSec },
        );
      }

      const parsed = ClosePaperPositionRequestSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return sendDomainError(
          request,
          reply,
          'VALIDATION_ERROR',
          'Invalid close paper position request.',
          { issues: parsed.error.issues },
        );
      }

      try {
        const result = deps.paperService.closePosition(
          request.params.id,
          {
            ...(parsed.data.exitPrice !== undefined ? { exitPrice: parsed.data.exitPrice } : {}),
            reason: parsed.data.reason,
          },
          {
            source: 'api:paper:positions:close',
            correlationId: String(request.id),
          },
        );
        return sendSuccess(request, reply, deps.clock, result);
      } catch (err) {
        return handlePaperError(request, reply, err);
      }
    },
  );

  typedApp.get(
    '/api/v1/paper/fills',
    {
      schema: {
        querystring: PaperFillsQuerySchema,
      },
    },
    async (request, reply) => {
      try {
        const result = deps.storage.repos.paper.listFills({
          limit: request.query.limit,
          activeEpochOnly: true,
          ...(request.query.cursor !== undefined ? { cursor: request.query.cursor } : {}),
          ...(request.query.symbol !== undefined ? { symbol: request.query.symbol } : {}),
          ...(request.query.orderId !== undefined ? { orderId: request.query.orderId } : {}),
        });

        return sendSuccess(
          request,
          reply,
          deps.clock,
          {
            mode: 'PAPER_SIMULATED' as const,
            items: result.items,
          },
          result.nextCursor ? { nextCursor: result.nextCursor } : {},
        );
      } catch (err) {
        return handlePaperError(request, reply, err);
      }
    },
  );

  typedApp.post('/api/v1/risk/preview', async (request, reply) => {
    const parsed = RiskPreviewRequestSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendDomainError(
        request,
        reply,
        'VALIDATION_ERROR',
        'Invalid risk preview request body.',
        { issues: parsed.error.issues },
      );
    }

    if (parsed.data.scope === 'LIVE' && !deps.config.liveTradingEnabled) {
      return sendDomainError(
        request,
        reply,
        'LIVE_LOCKED',
        'Live risk preview is locked (LIVE_TRADING_ENABLED=false).',
      );
    }

    try {
      const preview = deps.paperService.previewRisk(parsed.data);
      return sendSuccess(request, reply, deps.clock, preview);
    } catch (err) {
      return handlePaperError(request, reply, err);
    }
  });
}
