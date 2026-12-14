import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import {
  AlertEventSchema,
  AlertIdParamsSchema,
  AlertListQuerySchema,
  AlertListResponseSchema,
  AlertRuleIdParamsSchema,
  AlertRuleListQuerySchema,
  AlertRuleListResponseSchema,
  AlertRuleSchema,
  CreateAlertRuleRequestSchema,
  DeleteAlertRuleResponseSchema,
  DismissAlertResponseSchema,
  TelegramStatusResponseSchema,
  TestAlertRequestSchema,
  TestAlertResponseSchema,
  UpdateAlertRuleRequestSchema,
  type Clock,
} from '@liqora/contracts';
import { AlertsRepoError, type StorageRuntime } from '@liqora/storage';
import {
  DEFAULT_ALERT_COOLDOWN_MS,
  DEFAULT_TELEGRAM_RATE_LIMIT_MAX,
  DEFAULT_TELEGRAM_RATE_LIMIT_WINDOW_MS,
  type AlertDispatcher,
} from '../services/alert-dispatcher.js';
import type { SlidingWindowRateLimiter } from '../services/rate-limiter.js';
import type { TelegramOutboundClient } from '../services/telegram-client.js';
import { sendDomainError, sendSuccess } from './helpers.js';

export interface AlertRouteDeps {
  readonly clock: Clock;
  readonly storage: StorageRuntime;
  readonly alertDispatcher: AlertDispatcher;
  readonly telegramClient: TelegramOutboundClient;
  readonly alertTestRateLimiter: SlidingWindowRateLimiter;
}

export function registerAlertRoutes(app: FastifyInstance, deps: AlertRouteDeps): void {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.get(
    '/api/v1/alert-rules',
    {
      schema: {
        querystring: AlertRuleListQuerySchema,
      },
    },
    async (request, reply) => {
      const items = deps.storage.repos.alerts.listRules({
        ...(request.query.enabledOnly !== undefined
          ? { enabledOnly: request.query.enabledOnly }
          : {}),
        ...(request.query.eventType !== undefined ? { eventType: request.query.eventType } : {}),
      });
      return sendSuccess(request, reply, deps.clock, AlertRuleListResponseSchema.parse({ items }));
    },
  );

  app.post('/api/v1/alert-rules', async (request, reply) => {
    const parsed = CreateAlertRuleRequestSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendDomainError(request, reply, 'VALIDATION_ERROR', 'Invalid alert rule payload.', {
        issues: parsed.error.issues,
      });
    }

    const normalizedSymbols = parsed.data.symbols
      .map((s) => s.trim().toUpperCase())
      .filter((s) => s.length > 0);

    try {
      const created = deps.storage.repos.alerts.createRule(
        {
          ...parsed.data,
          symbols: normalizedSymbols,
        },
        {
          source: 'api:alert-rules:create',
          correlationId: String(request.id),
        },
      );
      return sendSuccess(request, reply, deps.clock, AlertRuleSchema.parse(created), {
        statusCode: 201,
      });
    } catch (err) {
      if (err instanceof AlertsRepoError) {
        return sendDomainError(request, reply, 'VALIDATION_ERROR', err.message);
      }
      throw err;
    }
  });

  typedApp.patch(
    '/api/v1/alert-rules/:id',
    {
      schema: {
        params: AlertRuleIdParamsSchema,
      },
    },
    async (request, reply) => {
      const parsed = UpdateAlertRuleRequestSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return sendDomainError(
          request,
          reply,
          'VALIDATION_ERROR',
          'Invalid alert rule update payload.',
          { issues: parsed.error.issues },
        );
      }

      const patch = {
        ...parsed.data,
        ...(parsed.data.symbols !== undefined
          ? {
              symbols: parsed.data.symbols
                .map((s) => s.trim().toUpperCase())
                .filter((s) => s.length > 0),
            }
          : {}),
      };

      try {
        const updated = deps.storage.repos.alerts.updateRule(request.params.id, patch, {
          source: 'api:alert-rules:update',
          correlationId: String(request.id),
        });
        return sendSuccess(request, reply, deps.clock, AlertRuleSchema.parse(updated));
      } catch (err) {
        if (err instanceof AlertsRepoError) {
          return sendDomainError(
            request,
            reply,
            err.code === 'NOT_FOUND' ? 'NOT_FOUND' : 'VALIDATION_ERROR',
            err.message,
          );
        }
        throw err;
      }
    },
  );

  typedApp.delete(
    '/api/v1/alert-rules/:id',
    {
      schema: {
        params: AlertRuleIdParamsSchema,
      },
    },
    async (request, reply) => {
      try {
        const deleted = deps.storage.repos.alerts.deleteRule(request.params.id, {
          source: 'api:alert-rules:delete',
          correlationId: String(request.id),
        });
        return sendSuccess(
          request,
          reply,
          deps.clock,
          DeleteAlertRuleResponseSchema.parse({
            id: request.params.id,
            deleted,
          }),
        );
      } catch (err) {
        if (err instanceof AlertsRepoError) {
          return sendDomainError(
            request,
            reply,
            err.code === 'NOT_FOUND' ? 'NOT_FOUND' : 'VALIDATION_ERROR',
            err.message,
          );
        }
        throw err;
      }
    },
  );

  typedApp.get(
    '/api/v1/alerts',
    {
      schema: {
        querystring: AlertListQuerySchema,
      },
    },
    async (request, reply) => {
      let result;
      try {
        result = deps.storage.repos.alerts.listAlerts({
          limit: request.query.limit,
          ...(request.query.cursor !== undefined ? { cursor: request.query.cursor } : {}),
          ...(request.query.eventType !== undefined ? { eventType: request.query.eventType } : {}),
          ...(request.query.severity !== undefined ? { severity: request.query.severity } : {}),
          ...(request.query.acknowledged !== undefined
            ? { acknowledged: request.query.acknowledged }
            : {}),
        });
      } catch (err) {
        if (err instanceof AlertsRepoError && err.code === 'VALIDATION_ERROR') {
          return sendDomainError(request, reply, 'VALIDATION_ERROR', err.message);
        }
        return sendDomainError(
          request,
          reply,
          'VALIDATION_ERROR',
          'Invalid alerts pagination cursor.',
        );
      }

      return sendSuccess(
        request,
        reply,
        deps.clock,
        AlertListResponseSchema.parse({ items: result.items }),
        result.nextCursor ? { nextCursor: result.nextCursor } : {},
      );
    },
  );

  typedApp.post(
    '/api/v1/alerts/:id/acknowledge',
    {
      schema: {
        params: AlertIdParamsSchema,
      },
    },
    async (request, reply) => {
      try {
        const updated = deps.storage.repos.alerts.acknowledgeAlert(request.params.id);
        return sendSuccess(request, reply, deps.clock, AlertEventSchema.parse(updated));
      } catch (err) {
        if (err instanceof AlertsRepoError) {
          return sendDomainError(
            request,
            reply,
            err.code === 'NOT_FOUND' ? 'NOT_FOUND' : 'VALIDATION_ERROR',
            err.message,
          );
        }
        throw err;
      }
    },
  );

  typedApp.post(
    '/api/v1/alerts/:id/dismiss',
    {
      schema: {
        params: AlertIdParamsSchema,
      },
    },
    async (request, reply) => {
      try {
        const dismissed = deps.storage.repos.alerts.dismissAlert(request.params.id);
        return sendSuccess(
          request,
          reply,
          deps.clock,
          DismissAlertResponseSchema.parse({
            id: request.params.id,
            dismissed,
          }),
        );
      } catch (err) {
        if (err instanceof AlertsRepoError) {
          return sendDomainError(
            request,
            reply,
            err.code === 'NOT_FOUND' ? 'NOT_FOUND' : 'VALIDATION_ERROR',
            err.message,
          );
        }
        throw err;
      }
    },
  );

  app.get('/api/v1/alerts/telegram/status', async (request, reply) => {
    const alertSettings = deps.storage.repos.settings.get('alerts').value;
    const configured = deps.telegramClient.isConfigured();

    return sendSuccess(
      request,
      reply,
      deps.clock,
      TelegramStatusResponseSchema.parse({
        configured,
        enabled: alertSettings.telegramEnabled,
        chatIdConfigured: configured,
        permissionScope: 'outbound-only-phase7',
        cooldownDefaultMs: DEFAULT_ALERT_COOLDOWN_MS,
        rateLimit: {
          maxPerWindow: DEFAULT_TELEGRAM_RATE_LIMIT_MAX,
          windowMs: DEFAULT_TELEGRAM_RATE_LIMIT_WINDOW_MS,
        },
      }),
    );
  });

  app.post('/api/v1/alerts/test', async (request, reply) => {
    const parsed = TestAlertRequestSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendDomainError(request, reply, 'VALIDATION_ERROR', 'Invalid test alert payload.', {
        issues: parsed.error.issues,
      });
    }

    const rateCheck = deps.alertTestRateLimiter.consume('alerts:test');
    if (!rateCheck.allowed) {
      reply.header('Retry-After', String(rateCheck.retryAfterSec));
      return sendDomainError(
        request,
        reply,
        'RATE_LIMITED',
        `Test alert dispatch rate limit exceeded (10 requests/min). Retry after ${rateCheck.retryAfterSec}s.`,
        { retryAfterSec: rateCheck.retryAfterSec },
      );
    }

    const normalizedSymbol =
      parsed.data.symbol === undefined
        ? 'BTCUSDT'
        : parsed.data.symbol === null
          ? null
          : parsed.data.symbol.trim().toUpperCase();

    const result = await deps.alertDispatcher.dispatch(
      {
        eventType: 'SETUP_DETECTED',
        severity: parsed.data.severity,
        symbol: normalizedSymbol,
        tf: parsed.data.tf === undefined ? '15m' : parsed.data.tf,
        dedupKey: null,
        grade: 'A+',
        direction: null,
        title: parsed.data.title ?? 'LIQORA Alert Pipeline Test',
        message:
          parsed.data.message ??
          'Local alert feed and outbound notification pipeline verification.',
        screenRef: '/alerts',
        payload: { test: true },
      },
      {
        source: 'api:alerts:test',
        correlationId: String(request.id),
      },
    );

    const telegramDelivery =
      result.alert?.deliveries?.find((delivery) => delivery.channel === 'TELEGRAM') ?? null;

    return sendSuccess(
      request,
      reply,
      deps.clock,
      TestAlertResponseSchema.parse({
        dispatched: result.matched,
        alert: result.alert,
        telegramDelivery,
        skipReason: result.skipReason ?? null,
      }),
    );
  });
}
