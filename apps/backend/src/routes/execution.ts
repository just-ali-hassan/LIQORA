import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import {
  ApprovalTicketIdParamsSchema,
  ApproveTicketRequestSchema,
  CancelExecutionOrderRequestSchema,
  ClientOrderIdSchema,
  CreateApprovalRequestSchema,
  EmergencyCloseExecutionRequestSchema,
  ExecutionOrderIdParamsSchema,
  ExecutionTargetSchema,
  ListApprovalsQuerySchema,
  ListExecutionFillsQuerySchema,
  ListExecutionOrdersQuerySchema,
  ListExecutionPositionsQuerySchema,
  RejectTicketRequestSchema,
  type Clock,
  type ExecutionTarget,
} from '@liqora/contracts';
import { BrokerAdapterError } from '@liqora/execution/live';
import { LiveTradingRepoError, type StorageRuntime } from '@liqora/storage';
import type { BackendConfig } from '../config.js';
import { ExecutionServiceError, type ExecutionService } from '../services/execution-service.js';
import type { SlidingWindowRateLimiter } from '../services/rate-limiter.js';
import { sendDomainError, sendSuccess } from './helpers.js';

export interface ExecutionRouteDeps {
  readonly config: BackendConfig;
  readonly clock: Clock;
  readonly storage: StorageRuntime;
  readonly executionService: ExecutionService;
  readonly executionMutationRateLimiter: SlidingWindowRateLimiter;
}

function handleExecutionError(
  request: FastifyRequest,
  reply: FastifyReply,
  err: unknown,
): FastifyReply {
  if (err instanceof ExecutionServiceError) {
    return sendDomainError(request, reply, err.code, err.message, err.details);
  }
  if (err instanceof BrokerAdapterError) {
    return sendDomainError(request, reply, err.code, err.message, {
      brokerCode: err.brokerCode,
      isUnknownOutcome: err.isUnknownOutcome,
    });
  }
  if (err instanceof LiveTradingRepoError) {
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

function parseIdempotencyHeader(request: FastifyRequest): string | null {
  const raw = request.headers['idempotency-key'];
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseTargetQuery(raw: unknown): ExecutionTarget | null {
  if (raw === undefined || raw === null || raw === '') {
    return 'testnet';
  }
  const parsed = ExecutionTargetSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function registerExecutionRoutes(app: FastifyInstance, deps: ExecutionRouteDeps): void {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  const checkRateLimit = (request: FastifyRequest, reply: FastifyReply): boolean => {
    const rateCheck = deps.executionMutationRateLimiter.consume('execution:mutation');
    if (!rateCheck.allowed) {
      reply.header('Retry-After', String(rateCheck.retryAfterSec));
      void sendDomainError(
        request,
        reply,
        'RATE_LIMITED',
        `Execution mutation rate limit exceeded. Retry after ${rateCheck.retryAfterSec}s.`,
        { retryAfterSec: rateCheck.retryAfterSec },
      );
      return false;
    }
    return true;
  };

  // Physically isolated /api/v1/live/* scope — unconditionally 403 LIVE_LOCKED when LIVE_TRADING_ENABLED !== true
  app.register(async function liveHardLockedScope(scoped) {
    scoped.addHook('preHandler', async (request, reply) => {
      if (!deps.config.liveTradingEnabled) {
        return sendDomainError(
          request,
          reply,
          'LIVE_LOCKED',
          'Live execution routes are disabled (LIVE_TRADING_ENABLED=false).',
          { liveTradingEnabled: false },
        );
      }
      return sendDomainError(
        request,
        reply,
        'LIVE_LOCKED',
        'Live execution is locked until Phase 8 soak & Auto-Trading gate complete.',
        { liveTradingEnabled: deps.config.liveTradingEnabled },
      );
    });

    scoped.all('/api/v1/live', async (_req, reply) => reply);
    scoped.all('/api/v1/live/*', async (_req, reply) => reply);
  });

  // /api/v1/approvals/* scope — locked with 403 LIVE_LOCKED when both liveTradingEnabled & binanceTestnetEnabled are false
  app.register(async function approvalsScope(scoped) {
    const typedScoped = scoped.withTypeProvider<ZodTypeProvider>();

    typedScoped.addHook('preHandler', async (request, reply) => {
      if (!deps.executionService.isApprovalRoutesUnlocked()) {
        return sendDomainError(
          request,
          reply,
          'LIVE_LOCKED',
          'Execution approval routes are disabled (LIVE_TRADING_ENABLED=false, BINANCE_TESTNET_ENABLED=false).',
          {
            liveTradingEnabled: deps.config.liveTradingEnabled,
            binanceTestnetEnabled: deps.config.binanceTestnetEnabled,
          },
        );
      }
    });

    typedScoped.get(
      '/api/v1/approvals',
      {
        schema: {
          querystring: ListApprovalsQuerySchema,
        },
      },
      async (request, reply) => {
        if (request.query.executionTarget === 'live' && !deps.config.liveTradingEnabled) {
          return sendDomainError(
            request,
            reply,
            'LIVE_LOCKED',
            'Live approval queries are disabled (LIVE_TRADING_ENABLED=false).',
          );
        }

        const result = deps.storage.repos.live.listApprovalTickets({
          limit: request.query.limit,
          ...(request.query.cursor !== undefined ? { cursor: request.query.cursor } : {}),
          ...(request.query.status !== undefined ? { status: request.query.status } : {}),
          ...(request.query.executionTarget !== undefined
            ? { executionTarget: request.query.executionTarget }
            : {}),
          ...(request.query.symbol !== undefined ? { symbol: request.query.symbol } : {}),
        });

        return sendSuccess(
          request,
          reply,
          deps.clock,
          { items: result.items },
          result.nextCursor ? { nextCursor: result.nextCursor } : {},
        );
      },
    );

    typedScoped.get(
      '/api/v1/approvals/:id',
      {
        schema: {
          params: ApprovalTicketIdParamsSchema,
        },
      },
      async (request, reply) => {
        try {
          const ticket = deps.storage.repos.live.getApprovalTicketById(request.params.id);
          if (ticket.executionTarget === 'live' && !deps.config.liveTradingEnabled) {
            return sendDomainError(
              request,
              reply,
              'LIVE_LOCKED',
              'Live approval inspection is disabled (LIVE_TRADING_ENABLED=false).',
            );
          }
          const order = deps.storage.repos.live.getOrderByApprovalRequestId(ticket.id);
          return sendSuccess(request, reply, deps.clock, { ticket, order });
        } catch (err) {
          return handleExecutionError(request, reply, err);
        }
      },
    );

    typedScoped.post('/api/v1/approvals', async (request, reply) => {
      if (!checkRateLimit(request, reply)) {
        return reply;
      }

      const parsed = CreateApprovalRequestSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return sendDomainError(
          request,
          reply,
          'VALIDATION_ERROR',
          'Invalid approval ticket request body.',
          { issues: parsed.error.issues },
        );
      }

      const headerKey = parseIdempotencyHeader(request);
      if (headerKey !== null && !ClientOrderIdSchema.safeParse(headerKey).success) {
        return sendDomainError(
          request,
          reply,
          'VALIDATION_ERROR',
          'Invalid Idempotency-Key header (expected lq-<ULID>).',
        );
      }

      const resolvedKey = headerKey ?? parsed.data.idempotencyKey;
      if (!resolvedKey) {
        return sendDomainError(
          request,
          reply,
          'VALIDATION_ERROR',
          'Missing Idempotency-Key header or body idempotencyKey (expected lq-<ULID>).',
        );
      }
      if (headerKey && parsed.data.idempotencyKey && headerKey !== parsed.data.idempotencyKey) {
        return sendDomainError(
          request,
          reply,
          'VALIDATION_ERROR',
          'Idempotency-Key header and body idempotencyKey must match.',
        );
      }

      try {
        const result = deps.executionService.createApproval(resolvedKey, parsed.data, {
          source: 'api:approvals:create',
          correlationId: String(request.id),
        });
        return sendSuccess(request, reply, deps.clock, result, {
          statusCode: result.idempotentReplay ? 200 : 201,
        });
      } catch (err) {
        return handleExecutionError(request, reply, err);
      }
    });

    typedScoped.post('/api/v1/approvals/:id/approve', async (request, reply) => {
      if (!checkRateLimit(request, reply)) {
        return reply;
      }

      const paramsParsed = ApprovalTicketIdParamsSchema.safeParse(request.params);
      if (!paramsParsed.success) {
        return sendDomainError(request, reply, 'VALIDATION_ERROR', 'Invalid approval ticket ID.', {
          issues: paramsParsed.error.issues,
        });
      }

      const headerKey = parseIdempotencyHeader(request);
      const keyParsed = ClientOrderIdSchema.safeParse(headerKey ?? '');
      if (!keyParsed.success) {
        return sendDomainError(
          request,
          reply,
          'VALIDATION_ERROR',
          'Missing or invalid Idempotency-Key header (expected lq-<ULID>).',
          { issues: keyParsed.error.issues },
        );
      }

      const bodyParsed = ApproveTicketRequestSchema.safeParse(request.body ?? {});
      if (!bodyParsed.success) {
        return sendDomainError(
          request,
          reply,
          'VALIDATION_ERROR',
          'Invalid approval confirmation body (approvalHash required).',
          { issues: bodyParsed.error.issues },
        );
      }

      const expectedHash = (bodyParsed.data.approvalHash ?? bodyParsed.data.payloadHash)!;

      try {
        const result = await deps.executionService.approveTicket(
          paramsParsed.data.id,
          keyParsed.data,
          expectedHash,
          {
            source: 'api:approvals:approve',
            correlationId: String(request.id),
          },
        );
        return sendSuccess(request, reply, deps.clock, result, { statusCode: 200 });
      } catch (err) {
        return handleExecutionError(request, reply, err);
      }
    });

    typedScoped.post('/api/v1/approvals/:id/reject', async (request, reply) => {
      if (!checkRateLimit(request, reply)) {
        return reply;
      }

      const paramsParsed = ApprovalTicketIdParamsSchema.safeParse(request.params);
      if (!paramsParsed.success) {
        return sendDomainError(request, reply, 'VALIDATION_ERROR', 'Invalid approval ticket ID.', {
          issues: paramsParsed.error.issues,
        });
      }

      const bodyParsed = RejectTicketRequestSchema.safeParse(request.body ?? {});
      if (!bodyParsed.success) {
        return sendDomainError(
          request,
          reply,
          'VALIDATION_ERROR',
          'Invalid approval rejection body.',
          { issues: bodyParsed.error.issues },
        );
      }

      try {
        const ticket = deps.executionService.rejectTicket(
          paramsParsed.data.id,
          bodyParsed.data.reason,
          {
            source: 'api:approvals:reject',
            correlationId: String(request.id),
          },
        );
        return sendSuccess(request, reply, deps.clock, { ticket });
      } catch (err) {
        return handleExecutionError(request, reply, err);
      }
    });
  });

  // Read-only broker & safety status endpoint (zero secrets)
  typedApp.get('/api/v1/execution/status', async (request, reply) => {
    return sendSuccess(request, reply, deps.clock, deps.executionService.getBrokerStatus());
  });

  // /api/v1/execution/* operational endpoints
  app.register(async function executionScope(scoped) {
    const typedScoped = scoped.withTypeProvider<ZodTypeProvider>();

    typedScoped.addHook('preHandler', async (request, reply) => {
      const qTarget = (request.query as Record<string, unknown> | undefined)?.['executionTarget'];
      const bTarget = (request.body as Record<string, unknown> | undefined)?.['executionTarget'];
      if (qTarget === 'live' || bTarget === 'live') {
        if (!deps.config.liveTradingEnabled) {
          return sendDomainError(
            request,
            reply,
            'LIVE_LOCKED',
            'Live execution is hard-locked (LIVE_TRADING_ENABLED=false).',
            { executionTarget: 'live', liveTradingEnabled: false },
          );
        }
      }

      if (!deps.executionService.isApprovalRoutesUnlocked()) {
        return sendDomainError(
          request,
          reply,
          'LIVE_LOCKED',
          'Execution endpoints are disabled (LIVE_TRADING_ENABLED=false, BINANCE_TESTNET_ENABLED=false).',
          {
            liveTradingEnabled: deps.config.liveTradingEnabled,
            binanceTestnetEnabled: deps.config.binanceTestnetEnabled,
          },
        );
      }
    });

    typedScoped.post('/api/v1/execution/preview', async (request, reply) => {
      const parsed = CreateApprovalRequestSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return sendDomainError(
          request,
          reply,
          'VALIDATION_ERROR',
          'Invalid execution risk preview request body.',
          { issues: parsed.error.issues },
        );
      }

      try {
        const verdict = deps.executionService.previewApprovalRisk(parsed.data);
        return sendSuccess(request, reply, deps.clock, verdict);
      } catch (err) {
        return handleExecutionError(request, reply, err);
      }
    });

    typedScoped.get('/api/v1/execution/account', async (request, reply) => {
      const target = parseTargetQuery(
        (request.query as Record<string, unknown> | undefined)?.['executionTarget'],
      );
      if (!target) {
        return sendDomainError(
          request,
          reply,
          'VALIDATION_ERROR',
          'Invalid executionTarget query.',
        );
      }
      try {
        const account = deps.executionService.getAccount(target);
        const riskState = deps.storage.repos.riskState.get('LIVE');
        return sendSuccess(request, reply, deps.clock, { account, riskState });
      } catch (err) {
        return handleExecutionError(request, reply, err);
      }
    });

    typedScoped.post('/api/v1/execution/account/sync', async (request, reply) => {
      if (!checkRateLimit(request, reply)) {
        return reply;
      }
      const target = parseTargetQuery(
        (request.body as Record<string, unknown> | undefined)?.['executionTarget'],
      );
      if (!target) {
        return sendDomainError(request, reply, 'VALIDATION_ERROR', 'Invalid executionTarget.');
      }
      try {
        const account = await deps.executionService.syncAccount(target);
        return sendSuccess(request, reply, deps.clock, { account });
      } catch (err) {
        return handleExecutionError(request, reply, err);
      }
    });

    typedScoped.get(
      '/api/v1/execution/orders',
      {
        schema: {
          querystring: ListExecutionOrdersQuerySchema,
        },
      },
      async (request, reply) => {
        const result = deps.storage.repos.live.listOrders({
          limit: request.query.limit,
          ...(request.query.cursor !== undefined ? { cursor: request.query.cursor } : {}),
          ...(request.query.status !== undefined ? { status: request.query.status } : {}),
          ...(request.query.executionTarget !== undefined
            ? { executionTarget: request.query.executionTarget }
            : {}),
          ...(request.query.symbol !== undefined ? { symbol: request.query.symbol } : {}),
        });
        return sendSuccess(
          request,
          reply,
          deps.clock,
          { items: result.items },
          result.nextCursor ? { nextCursor: result.nextCursor } : {},
        );
      },
    );

    typedScoped.get(
      '/api/v1/execution/orders/:id',
      {
        schema: {
          params: ExecutionOrderIdParamsSchema,
        },
      },
      async (request, reply) => {
        try {
          const order = deps.storage.repos.live.getOrderById(request.params.id);
          if (order.executionTarget === 'live' && !deps.config.liveTradingEnabled) {
            return sendDomainError(
              request,
              reply,
              'LIVE_LOCKED',
              'Live order inspection is locked (LIVE_TRADING_ENABLED=false).',
            );
          }
          const fills = deps.storage.repos.live.listFills({ orderId: order.id }).items;
          return sendSuccess(request, reply, deps.clock, { order, fills });
        } catch (err) {
          return handleExecutionError(request, reply, err);
        }
      },
    );

    typedScoped.post('/api/v1/execution/orders/:id/cancel', async (request, reply) => {
      if (!checkRateLimit(request, reply)) {
        return reply;
      }

      const paramsParsed = ExecutionOrderIdParamsSchema.safeParse(request.params);
      if (!paramsParsed.success) {
        return sendDomainError(request, reply, 'VALIDATION_ERROR', 'Invalid execution order ID.', {
          issues: paramsParsed.error.issues,
        });
      }

      const bodyParsed = CancelExecutionOrderRequestSchema.safeParse(request.body ?? {});
      if (!bodyParsed.success) {
        return sendDomainError(request, reply, 'VALIDATION_ERROR', 'Invalid cancel request body.', {
          issues: bodyParsed.error.issues,
        });
      }

      try {
        const result = await deps.executionService.cancelOrder(
          paramsParsed.data.id,
          bodyParsed.data.reason ?? 'Cancelled by owner',
          {
            source: 'api:execution:orders:cancel',
            correlationId: String(request.id),
          },
        );
        return sendSuccess(request, reply, deps.clock, result);
      } catch (err) {
        return handleExecutionError(request, reply, err);
      }
    });

    typedScoped.post('/api/v1/execution/orders/:id/reconcile', async (request, reply) => {
      if (!checkRateLimit(request, reply)) {
        return reply;
      }

      const paramsParsed = ExecutionOrderIdParamsSchema.safeParse(request.params);
      if (!paramsParsed.success) {
        return sendDomainError(request, reply, 'VALIDATION_ERROR', 'Invalid execution order ID.', {
          issues: paramsParsed.error.issues,
        });
      }

      try {
        const result = await deps.executionService.reconcileOrder(paramsParsed.data.id, {
          source: 'api:execution:orders:reconcile',
          correlationId: String(request.id),
        });
        return sendSuccess(request, reply, deps.clock, result);
      } catch (err) {
        return handleExecutionError(request, reply, err);
      }
    });

    typedScoped.get(
      '/api/v1/execution/fills',
      {
        schema: {
          querystring: ListExecutionFillsQuerySchema,
        },
      },
      async (request, reply) => {
        const result = deps.storage.repos.live.listFills({
          limit: request.query.limit,
          ...(request.query.cursor !== undefined ? { cursor: request.query.cursor } : {}),
          ...(request.query.orderId !== undefined ? { orderId: request.query.orderId } : {}),
          ...(request.query.executionTarget !== undefined
            ? { executionTarget: request.query.executionTarget }
            : {}),
          ...(request.query.symbol !== undefined ? { symbol: request.query.symbol } : {}),
        });
        return sendSuccess(
          request,
          reply,
          deps.clock,
          { items: result.items },
          result.nextCursor ? { nextCursor: result.nextCursor } : {},
        );
      },
    );

    typedScoped.get(
      '/api/v1/execution/positions',
      {
        schema: {
          querystring: ListExecutionPositionsQuerySchema,
        },
      },
      async (request, reply) => {
        const items = deps.storage.repos.live.listPositions({
          executionTarget: request.query.executionTarget ?? 'testnet',
          ...(request.query.status !== undefined ? { status: request.query.status } : {}),
          ...(request.query.symbol !== undefined ? { symbol: request.query.symbol } : {}),
        });
        return sendSuccess(request, reply, deps.clock, { items });
      },
    );

    typedScoped.post('/api/v1/execution/emergency-close', async (request, reply) => {
      const headerKey = parseIdempotencyHeader(request);
      if (!ClientOrderIdSchema.safeParse(headerKey ?? '').success) {
        return sendDomainError(
          request,
          reply,
          'VALIDATION_ERROR',
          'Missing or invalid Idempotency-Key header (expected lq-<ULID>).',
        );
      }

      const rawBody = (request.body ?? {}) as Record<string, unknown>;
      if (rawBody['confirmationPhrase'] !== 'CLOSE_ALL') {
        return sendDomainError(
          request,
          reply,
          'CONFIRMATION_REQUIRED',
          "Emergency close requires exact confirmationPhrase 'CLOSE_ALL'.",
        );
      }

      const parsed = EmergencyCloseExecutionRequestSchema.safeParse(rawBody);
      if (!parsed.success) {
        return sendDomainError(
          request,
          reply,
          'VALIDATION_ERROR',
          'Invalid emergency-close request body.',
          { issues: parsed.error.issues },
        );
      }

      try {
        deps.executionService.assertTargetUnlocked(parsed.data.executionTarget);
        const riskState = deps.storage.repos.riskState.get('LIVE');
        if (!riskState.emergencyStopEngaged) {
          return sendDomainError(
            request,
            reply,
            'INVALID_TRANSITION',
            'Emergency close requires Emergency Stop to be ENGAGED first.',
          );
        }

        const result = await deps.executionService.handleEmergencyStopEngaged(parsed.data.reason, {
          source: 'api:execution:emergency-close',
          correlationId: String(request.id),
        });
        return sendSuccess(request, reply, deps.clock, result);
      } catch (err) {
        return handleExecutionError(request, reply, err);
      }
    });
  });
}
