import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import {
  BacktestIdParamsSchema,
  BacktestRunsListQuerySchema,
  BacktestRunsListResponseSchema,
  BacktestRunDetailSchema,
  BacktestTradesListResponseSchema,
  BacktestTradesQuerySchema,
  CreateBacktestRequestSchema,
  CreateReplaySessionRequestSchema,
  ReplaySessionIdParamsSchema,
  ReplayStepRequestSchema,
  type Clock,
} from '@liqora/contracts';
import { BacktestRepoError, type StorageRuntime } from '@liqora/storage';
import { BacktestServiceError, type BacktestService } from '../services/backtest-service.js';
import type { SlidingWindowRateLimiter } from '../services/rate-limiter.js';
import { sendDomainError, sendSuccess } from './helpers.js';

export interface BacktestReplayRouteDeps {
  readonly clock: Clock;
  readonly storage: StorageRuntime;
  readonly backtestService: BacktestService;
  readonly backtestRateLimiter: SlidingWindowRateLimiter;
}

function handleBacktestError(
  request: FastifyRequest,
  reply: FastifyReply,
  err: unknown,
): FastifyReply {
  if (err instanceof BacktestServiceError) {
    return sendDomainError(request, reply, err.code, err.message);
  }
  if (err instanceof BacktestRepoError) {
    return sendDomainError(request, reply, err.code, err.message);
  }
  throw err;
}

export function registerBacktestReplayRoutes(
  app: FastifyInstance,
  deps: BacktestReplayRouteDeps,
): void {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.post('/api/v1/backtests', async (request, reply) => {
    const rateCheck = deps.backtestRateLimiter.consume('backtest:run');
    if (!rateCheck.allowed) {
      reply.header('Retry-After', String(rateCheck.retryAfterSec));
      return sendDomainError(
        request,
        reply,
        'RATE_LIMITED',
        `Backtest rate limit exceeded. Retry after ${rateCheck.retryAfterSec}s.`,
        { retryAfterSec: rateCheck.retryAfterSec },
      );
    }

    const parsed = CreateBacktestRequestSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendDomainError(request, reply, 'VALIDATION_ERROR', 'Invalid backtest request body.', {
        issues: parsed.error.issues,
      });
    }

    try {
      const saved = await deps.backtestService.runAndPersistBacktest(parsed.data, {
        source: 'api:backtests:create',
        correlationId: String(request.id),
      });
      return sendSuccess(request, reply, deps.clock, BacktestRunDetailSchema.parse(saved), {
        statusCode: 201,
      });
    } catch (err) {
      return handleBacktestError(request, reply, err);
    }
  });

  typedApp.get(
    '/api/v1/backtests',
    {
      schema: {
        querystring: BacktestRunsListQuerySchema,
      },
    },
    async (request, reply) => {
      try {
        const result = deps.storage.repos.backtests.listBacktestRuns({
          limit: request.query.limit,
          ...(request.query.cursor !== undefined ? { cursor: request.query.cursor } : {}),
          ...(request.query.symbol !== undefined ? { symbol: request.query.symbol } : {}),
          ...(request.query.tf !== undefined ? { tf: request.query.tf } : {}),
          ...(request.query.strategyVersionId !== undefined
            ? { strategyVersionId: request.query.strategyVersionId }
            : {}),
        });

        const payload = BacktestRunsListResponseSchema.parse({
          mode: 'PAPER_SIMULATED',
          items: result.items,
        });

        return sendSuccess(
          request,
          reply,
          deps.clock,
          payload,
          result.nextCursor ? { nextCursor: result.nextCursor } : {},
        );
      } catch (err) {
        return handleBacktestError(request, reply, err);
      }
    },
  );

  typedApp.get(
    '/api/v1/backtests/:id',
    {
      schema: {
        params: BacktestIdParamsSchema,
      },
    },
    async (request, reply) => {
      const run = deps.storage.repos.backtests.getBacktestRunById(request.params.id);
      if (!run) {
        return sendDomainError(
          request,
          reply,
          'NOT_FOUND',
          `Backtest run '${request.params.id}' not found.`,
        );
      }
      return sendSuccess(request, reply, deps.clock, BacktestRunDetailSchema.parse(run));
    },
  );

  typedApp.get(
    '/api/v1/backtests/:id/trades',
    {
      schema: {
        params: BacktestIdParamsSchema,
        querystring: BacktestTradesQuerySchema,
      },
    },
    async (request, reply) => {
      try {
        const result = deps.storage.repos.backtests.listBacktestTrades(request.params.id, {
          limit: request.query.limit,
          ...(request.query.cursor !== undefined ? { cursor: request.query.cursor } : {}),
          ...(request.query.grade !== undefined ? { grade: request.query.grade } : {}),
        });

        if (!result) {
          return sendDomainError(
            request,
            reply,
            'NOT_FOUND',
            `Backtest run '${request.params.id}' not found.`,
          );
        }

        const payload = BacktestTradesListResponseSchema.parse({
          mode: 'PAPER_SIMULATED',
          backtestRunId: request.params.id,
          items: result.items,
        });

        return sendSuccess(
          request,
          reply,
          deps.clock,
          payload,
          result.nextCursor ? { nextCursor: result.nextCursor } : {},
        );
      } catch (err) {
        return handleBacktestError(request, reply, err);
      }
    },
  );

  typedApp.post('/api/v1/replay/sessions', async (request, reply) => {
    const parsed = CreateReplaySessionRequestSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendDomainError(
        request,
        reply,
        'VALIDATION_ERROR',
        'Invalid replay session request body.',
        { issues: parsed.error.issues },
      );
    }

    try {
      const session = await deps.backtestService.createReplaySession(parsed.data, {
        source: 'api:replay:create',
        correlationId: String(request.id),
      });
      return sendSuccess(request, reply, deps.clock, session, { statusCode: 201 });
    } catch (err) {
      return handleBacktestError(request, reply, err);
    }
  });

  typedApp.get(
    '/api/v1/replay/sessions/:id',
    {
      schema: {
        params: ReplaySessionIdParamsSchema,
      },
    },
    async (request, reply) => {
      const session = await deps.backtestService.getReplaySession(request.params.id);
      if (!session) {
        return sendDomainError(
          request,
          reply,
          'NOT_FOUND',
          `Replay session '${request.params.id}' not found.`,
        );
      }
      return sendSuccess(request, reply, deps.clock, session);
    },
  );

  typedApp.post(
    '/api/v1/replay/sessions/:id/step',
    {
      schema: {
        params: ReplaySessionIdParamsSchema,
      },
    },
    async (request, reply) => {
      const parsed = ReplayStepRequestSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return sendDomainError(
          request,
          reply,
          'VALIDATION_ERROR',
          'Invalid replay step request body.',
          { issues: parsed.error.issues },
        );
      }

      try {
        const result = await deps.backtestService.stepReplaySession(
          request.params.id,
          parsed.data.steps,
          {
            source: 'api:replay:step',
            correlationId: String(request.id),
          },
        );
        return sendSuccess(request, reply, deps.clock, result);
      } catch (err) {
        return handleBacktestError(request, reply, err);
      }
    },
  );
}
