import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { AuditListQuerySchema, AuditVerifyResultSchema, type Clock } from '@liqora/contracts';
import type { StorageRuntime } from '@liqora/storage';
import { sendDomainError, sendSuccess } from './helpers.js';

export interface AuditRouteDeps {
  clock: Clock;
  storage: StorageRuntime;
}

export function registerAuditRoutes(app: FastifyInstance, deps: AuditRouteDeps): void {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.get(
    '/api/v1/audit',
    {
      schema: {
        querystring: AuditListQuerySchema,
      },
    },
    async (request, reply) => {
      let cursorSeq: number | undefined;
      if (request.query.cursor !== undefined) {
        const parsedCursor = Number(request.query.cursor);
        if (!Number.isInteger(parsedCursor) || parsedCursor <= 0) {
          return sendDomainError(
            request,
            reply,
            'VALIDATION_ERROR',
            'Invalid audit pagination cursor.',
          );
        }
        cursorSeq = parsedCursor;
      }

      const result = deps.storage.repos.audit.list({
        limit: request.query.limit,
        ...(cursorSeq !== undefined ? { cursorSeq } : {}),
        ...(request.query.eventType !== undefined ? { eventType: request.query.eventType } : {}),
        ...(request.query.correlationId !== undefined
          ? { correlationId: request.query.correlationId }
          : {}),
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

  app.post('/api/v1/audit/verify', async (request, reply) => {
    const verification = AuditVerifyResultSchema.parse(deps.storage.repos.audit.verifyHashChain());
    return sendSuccess(request, reply, deps.clock, verification);
  });
}
