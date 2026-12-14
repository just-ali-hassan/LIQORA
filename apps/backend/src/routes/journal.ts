import type { FastifyInstance } from 'fastify';
import multipart from '@fastify/multipart';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import {
  SUPPORTED_JOURNAL_REVIEW_PROMPT_VERSIONS,
  computeJournalReviewInputHash,
  type AiExplanationService,
} from '@liqora/ai-layer';
import {
  AttachmentIdParamsSchema,
  CreateJournalEntryRequestSchema,
  DeleteAttachmentResponseSchema,
  DeleteJournalEntryResponseSchema,
  JournalAiReviewResultSchema,
  JournalAttachmentDescriptorSchema,
  JournalAttachmentUploadParamsSchema,
  JournalEntryIdParamsSchema,
  JournalEntrySchema,
  JournalListQuerySchema,
  JournalListResponseSchema,
  MAX_JOURNAL_ATTACHMENT_BYTES,
  ReviewJournalEntryInputSchema,
  ReviewJournalEntryRequestSchema,
  UpdateJournalEntryRequestSchema,
  type AI_JOURNAL_REVIEW_PROMPT_VERSION,
  type Clock,
} from '@liqora/contracts';
import { AttachmentStoreError, JournalRepoError, type StorageRuntime } from '@liqora/storage';
import { buildErrorEnvelope } from '../plugins/security.js';
import type { LiqoraEventBus } from '../services/event-bus.js';
import type { SlidingWindowRateLimiter } from '../services/rate-limiter.js';
import type { WsHub } from '../ws/hub.js';
import { sendDomainError, sendSuccess } from './helpers.js';

export interface JournalRouteDeps {
  readonly clock: Clock;
  readonly storage: StorageRuntime;
  readonly aiService: AiExplanationService;
  readonly aiReviewRateLimiter: SlidingWindowRateLimiter;
  readonly eventBus: LiqoraEventBus;
  readonly wsHub: WsHub;
}

export function registerJournalRoutes(app: FastifyInstance, deps: JournalRouteDeps): void {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.get(
    '/api/v1/journal',
    {
      schema: {
        querystring: JournalListQuerySchema,
      },
    },
    async (request, reply) => {
      const normalizedSymbol = request.query.symbol?.trim().toUpperCase();

      if (
        request.query.fromUtcMs !== undefined &&
        request.query.toUtcMs !== undefined &&
        request.query.fromUtcMs > request.query.toUtcMs
      ) {
        return sendDomainError(
          request,
          reply,
          'VALIDATION_ERROR',
          'fromUtcMs must be less than or equal to toUtcMs.',
        );
      }

      let result;
      try {
        result = deps.storage.repos.journal.listEntries({
          limit: request.query.limit,
          ...(request.query.cursor !== undefined ? { cursor: request.query.cursor } : {}),
          ...(normalizedSymbol !== undefined ? { symbol: normalizedSymbol } : {}),
          ...(request.query.environment !== undefined
            ? { environment: request.query.environment }
            : {}),
          ...(request.query.grade !== undefined ? { grade: request.query.grade } : {}),
          ...(request.query.tag !== undefined ? { tag: request.query.tag } : {}),
          ...(request.query.strategyVersionId !== undefined
            ? { strategyVersionId: request.query.strategyVersionId }
            : {}),
          ...(request.query.outcome !== undefined ? { outcome: request.query.outcome } : {}),
          ...(request.query.fromUtcMs !== undefined ? { fromUtcMs: request.query.fromUtcMs } : {}),
          ...(request.query.toUtcMs !== undefined ? { toUtcMs: request.query.toUtcMs } : {}),
        });
      } catch (err) {
        if (err instanceof JournalRepoError && err.code === 'VALIDATION_ERROR') {
          return sendDomainError(request, reply, 'VALIDATION_ERROR', err.message);
        }
        return sendDomainError(
          request,
          reply,
          'VALIDATION_ERROR',
          'Invalid journal query parameters.',
        );
      }

      return sendSuccess(
        request,
        reply,
        deps.clock,
        JournalListResponseSchema.parse({ items: result.items }),
        result.nextCursor ? { nextCursor: result.nextCursor } : {},
      );
    },
  );

  typedApp.get(
    '/api/v1/journal/:id',
    {
      schema: {
        params: JournalEntryIdParamsSchema,
      },
    },
    async (request, reply) => {
      const entry = deps.storage.repos.journal.getEntryById(request.params.id);
      if (!entry) {
        return sendDomainError(
          request,
          reply,
          'NOT_FOUND',
          `Journal entry '${request.params.id}' not found.`,
        );
      }

      return sendSuccess(request, reply, deps.clock, JournalEntrySchema.parse(entry));
    },
  );

  app.post('/api/v1/journal', async (request, reply) => {
    const parsed = CreateJournalEntryRequestSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendDomainError(request, reply, 'VALIDATION_ERROR', 'Invalid journal entry payload.', {
        issues: parsed.error.issues,
      });
    }

    try {
      const created = deps.storage.repos.journal.createEntry(
        {
          ...parsed.data,
          symbol: parsed.data.symbol.trim().toUpperCase(),
        },
        {
          source: 'api:journal:create',
          correlationId: String(request.id),
        },
      );
      return sendSuccess(request, reply, deps.clock, JournalEntrySchema.parse(created), {
        statusCode: 201,
      });
    } catch (err) {
      if (err instanceof JournalRepoError) {
        return sendDomainError(
          request,
          reply,
          err.code === 'NOT_FOUND' ? 'NOT_FOUND' : 'VALIDATION_ERROR',
          err.message,
        );
      }
      throw err;
    }
  });

  typedApp.patch(
    '/api/v1/journal/:id',
    {
      schema: {
        params: JournalEntryIdParamsSchema,
      },
    },
    async (request, reply) => {
      const parsed = UpdateJournalEntryRequestSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return sendDomainError(
          request,
          reply,
          'VALIDATION_ERROR',
          'Invalid journal entry update payload.',
          { issues: parsed.error.issues },
        );
      }

      try {
        const updated = deps.storage.repos.journal.updateEntry(request.params.id, parsed.data, {
          source: 'api:journal:update',
          correlationId: String(request.id),
        });
        return sendSuccess(request, reply, deps.clock, JournalEntrySchema.parse(updated));
      } catch (err) {
        if (err instanceof JournalRepoError) {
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
    '/api/v1/journal/:id',
    {
      schema: {
        params: JournalEntryIdParamsSchema,
      },
    },
    async (request, reply) => {
      try {
        const deleted = deps.storage.repos.journal.deleteEntry(request.params.id, {
          source: 'api:journal:delete',
          correlationId: String(request.id),
        });
        return sendSuccess(
          request,
          reply,
          deps.clock,
          DeleteJournalEntryResponseSchema.parse({
            id: request.params.id,
            deleted: deleted.deleted,
            removedAttachments: deleted.removedAttachments,
          }),
        );
      } catch (err) {
        if (err instanceof JournalRepoError) {
          if (err.code === 'NOT_FOUND') {
            return sendDomainError(request, reply, 'NOT_FOUND', err.message);
          }
          if (err.code === 'ATTACHMENT_STORE_UNCONFIGURED') {
            return sendDomainError(request, reply, 'STORAGE_CRITICAL', err.message);
          }
          return sendDomainError(request, reply, 'VALIDATION_ERROR', err.message);
        }
        if (err instanceof AttachmentStoreError) {
          return sendDomainError(request, reply, 'VALIDATION_ERROR', err.message);
        }
        throw err;
      }
    },
  );

  typedApp.post(
    '/api/v1/journal/:id/review',
    {
      schema: {
        params: JournalEntryIdParamsSchema,
      },
    },
    async (request, reply) => {
      const bodyParsed = ReviewJournalEntryRequestSchema.safeParse(request.body ?? {});
      if (!bodyParsed.success) {
        return sendDomainError(
          request,
          reply,
          'VALIDATION_ERROR',
          'Invalid AI post-trade review request body.',
          { issues: bodyParsed.error.issues },
        );
      }

      const { promptVersion, forceRefresh } = bodyParsed.data;
      if (
        !SUPPORTED_JOURNAL_REVIEW_PROMPT_VERSIONS.includes(
          promptVersion as typeof AI_JOURNAL_REVIEW_PROMPT_VERSION,
        )
      ) {
        return sendDomainError(
          request,
          reply,
          'VALIDATION_ERROR',
          `Unsupported promptVersion '${promptVersion}'.`,
          { supportedPromptVersions: SUPPORTED_JOURNAL_REVIEW_PROMPT_VERSIONS },
        );
      }

      const rateCheck = deps.aiReviewRateLimiter.consume('ai:review');
      if (!rateCheck.allowed) {
        reply.header('Retry-After', String(rateCheck.retryAfterSec));
        return sendDomainError(
          request,
          reply,
          'RATE_LIMITED',
          `AI post-trade review rate limit exceeded (10 requests/min). Retry after ${rateCheck.retryAfterSec}s.`,
          { retryAfterSec: rateCheck.retryAfterSec },
        );
      }

      const entry = deps.storage.repos.journal.getEntryById(request.params.id);
      if (!entry) {
        return sendDomainError(
          request,
          reply,
          'NOT_FOUND',
          `Journal entry '${request.params.id}' not found.`,
        );
      }

      const reviewInput = ReviewJournalEntryInputSchema.parse({
        journalEntryId: entry.id,
        environment: entry.environment,
        symbol: entry.symbol,
        tf: entry.tf,
        side: entry.side,
        setupGrade: entry.setupGrade,
        planned: entry.planned,
        actual: entry.actual,
        ruleContext: entry.ruleContext,
        tags: entry.tags,
        emotionNotes: entry.emotionNotes,
        ownerNotes: entry.ownerNotes,
        openedUtcMs: entry.openedUtcMs,
        closedUtcMs: entry.closedUtcMs,
      });

      if (!forceRefresh) {
        const inputHash = computeJournalReviewInputHash(reviewInput);
        const cached = deps.storage.repos.journal.getCachedAiReview(
          entry.id,
          promptVersion,
          inputHash,
        );
        if (cached) {
          return sendSuccess(request, reply, deps.clock, JournalAiReviewResultSchema.parse(cached));
        }
      }

      const generated = await deps.aiService.reviewJournalEntry(reviewInput, { promptVersion });
      const persisted = deps.storage.repos.journal.saveAiReviewAndAudit({
        result: generated,
        source: 'api:journal:review',
        correlationId: String(request.id),
      });

      deps.eventBus.emit({
        type:
          persisted.reviewMode === 'AI_ENRICHED'
            ? 'JournalAiReviewReady'
            : 'JournalAiReviewDegraded',
        source: 'ai-layer',
        correlationId: String(request.id),
        payload: {
          journalEntryId: persisted.journalEntryId,
          promptVersion: persisted.promptVersion,
          inputHash: persisted.inputHash,
          provider: persisted.provider,
          model: persisted.model,
          reviewMode: persisted.reviewMode,
          degradedReason: persisted.degradedReason,
        },
      });

      const aiStatus = deps.aiService.getStatus();
      deps.wsHub.broadcastDelta('system_health', {
        aiStatus: aiStatus.status,
        ai: aiStatus,
      });

      return sendSuccess(request, reply, deps.clock, JournalAiReviewResultSchema.parse(persisted));
    },
  );

  // Encapsulated multipart scope strictly for journal screenshot upload (`API.md §3.1`, `§5.9`).
  // Global 256 KB JSON `bodyLimit` remains untouched on every other route.
  app.register(async function attachmentUploadScope(scoped) {
    await scoped.register(multipart, {
      limits: {
        fieldNameSize: 128,
        fields: 4,
        fileSize: MAX_JOURNAL_ATTACHMENT_BYTES,
        files: 1,
        parts: 5,
      },
    });

    scoped.setErrorHandler((err, request, reply) => {
      const reqId = String(request.id);
      const errCode = (err as { code?: unknown }).code;

      if (errCode === 'FST_REQ_FILE_TOO_LARGE') {
        return reply
          .code(413)
          .send(
            buildErrorEnvelope(
              'VALIDATION_ERROR',
              `Attachment exceeds ${MAX_JOURNAL_ATTACHMENT_BYTES} byte limit.`,
              reqId,
            ),
          );
      }
      if (errCode === 'FST_FILES_LIMIT') {
        return reply
          .code(400)
          .send(
            buildErrorEnvelope(
              'VALIDATION_ERROR',
              'Only one attachment file may be uploaded per request.',
              reqId,
            ),
          );
      }
      if (typeof errCode === 'string' && errCode.startsWith('FST_')) {
        return reply
          .code(400)
          .send(buildErrorEnvelope('VALIDATION_ERROR', 'Invalid multipart upload request.', reqId));
      }
      throw err;
    });

    const typedScoped = scoped.withTypeProvider<ZodTypeProvider>();
    typedScoped.post(
      '/api/v1/journal/:entryId/attachments',
      {
        schema: {
          params: JournalAttachmentUploadParamsSchema,
        },
      },
      async (request, reply) => {
        if (!request.isMultipart()) {
          return sendDomainError(
            request,
            reply,
            'VALIDATION_ERROR',
            'Attachment upload requires multipart/form-data.',
          );
        }

        if (!deps.storage.attachmentStore) {
          return sendDomainError(
            request,
            reply,
            'STORAGE_CRITICAL',
            'Attachment store is not configured.',
          );
        }

        const existingEntry = deps.storage.repos.journal.getEntryById(request.params.entryId);
        if (!existingEntry) {
          return sendDomainError(
            request,
            reply,
            'NOT_FOUND',
            `Journal entry '${request.params.entryId}' not found.`,
          );
        }

        let fileBuffer: Buffer | null = null;
        let claimedMimeType: string | undefined;
        let caption = '';
        let fileCount = 0;

        for await (const part of request.parts()) {
          if (part.type === 'field') {
            if (part.fieldname === 'caption') {
              caption = typeof part.value === 'string' ? part.value.slice(0, 300) : '';
            }
            continue;
          }

          fileCount += 1;
          if (fileCount > 1) {
            return sendDomainError(
              request,
              reply,
              'VALIDATION_ERROR',
              'Only one attachment file may be uploaded per request.',
            );
          }

          const buf = await part.toBuffer();
          if (part.file.truncated) {
            return reply
              .code(413)
              .send(
                buildErrorEnvelope(
                  'VALIDATION_ERROR',
                  `Attachment exceeds ${MAX_JOURNAL_ATTACHMENT_BYTES} byte limit.`,
                  String(request.id),
                ),
              );
          }

          fileBuffer = buf;
          claimedMimeType = part.mimetype;
        }

        if (fileBuffer === null) {
          return sendDomainError(
            request,
            reply,
            'VALIDATION_ERROR',
            'Multipart request must include a PNG or WebP file part.',
          );
        }

        try {
          const descriptor = deps.storage.repos.journal.addAttachment({
            journalEntryId: request.params.entryId,
            buffer: fileBuffer,
            ...(claimedMimeType !== undefined ? { claimedMimeType } : {}),
            caption,
            audit: {
              source: 'api:journal:attachment-upload',
              correlationId: String(request.id),
            },
          });

          return sendSuccess(
            request,
            reply,
            deps.clock,
            JournalAttachmentDescriptorSchema.parse(descriptor),
            { statusCode: 201 },
          );
        } catch (err) {
          if (err instanceof AttachmentStoreError) {
            if (err.code === 'ATTACHMENT_TOO_LARGE') {
              return reply
                .code(413)
                .send(buildErrorEnvelope('VALIDATION_ERROR', err.message, String(request.id)));
            }
            if (err.code === 'PATH_TRAVERSAL_BLOCKED') {
              return sendDomainError(request, reply, 'VALIDATION_ERROR', err.message);
            }
            return sendDomainError(request, reply, 'VALIDATION_ERROR', err.message);
          }
          if (err instanceof JournalRepoError) {
            if (err.code === 'NOT_FOUND') {
              return sendDomainError(request, reply, 'NOT_FOUND', err.message);
            }
            if (err.code === 'ATTACHMENT_STORE_UNCONFIGURED') {
              return sendDomainError(request, reply, 'STORAGE_CRITICAL', err.message);
            }
            return sendDomainError(request, reply, 'VALIDATION_ERROR', err.message);
          }
          throw err;
        }
      },
    );
  });

  typedApp.get(
    '/api/v1/attachments/:id',
    {
      schema: {
        params: AttachmentIdParamsSchema,
      },
    },
    async (request, reply) => {
      try {
        const { descriptor, buffer } = deps.storage.repos.journal.readAttachmentBytes(
          request.params.id,
        );

        reply.header('Content-Type', descriptor.mimeType);
        reply.header('X-Content-Type-Options', 'nosniff');
        reply.header('Content-Disposition', 'inline');
        reply.header('Content-Security-Policy', 'sandbox');
        reply.header('Cache-Control', 'no-store');
        return reply.code(200).send(buffer);
      } catch (err) {
        if (err instanceof JournalRepoError) {
          if (err.code === 'NOT_FOUND') {
            return sendDomainError(request, reply, 'NOT_FOUND', err.message);
          }
          if (err.code === 'ATTACHMENT_STORE_UNCONFIGURED') {
            return sendDomainError(request, reply, 'STORAGE_CRITICAL', err.message);
          }
          return sendDomainError(request, reply, 'VALIDATION_ERROR', err.message);
        }
        if (err instanceof AttachmentStoreError) {
          if (err.code === 'NOT_FOUND') {
            return sendDomainError(request, reply, 'NOT_FOUND', err.message);
          }
          return sendDomainError(request, reply, 'VALIDATION_ERROR', err.message);
        }
        throw err;
      }
    },
  );

  typedApp.delete(
    '/api/v1/attachments/:id',
    {
      schema: {
        params: AttachmentIdParamsSchema,
      },
    },
    async (request, reply) => {
      try {
        const attachment = deps.storage.repos.journal.deleteAttachment(request.params.id, {
          source: 'api:journal:attachment-delete',
          correlationId: String(request.id),
        });
        return sendSuccess(
          request,
          reply,
          deps.clock,
          DeleteAttachmentResponseSchema.parse({
            attachment,
            deleted: true,
          }),
        );
      } catch (err) {
        if (err instanceof JournalRepoError) {
          if (err.code === 'NOT_FOUND') {
            return sendDomainError(request, reply, 'NOT_FOUND', err.message);
          }
          if (err.code === 'ATTACHMENT_STORE_UNCONFIGURED') {
            return sendDomainError(request, reply, 'STORAGE_CRITICAL', err.message);
          }
          return sendDomainError(request, reply, 'VALIDATION_ERROR', err.message);
        }
        if (err instanceof AttachmentStoreError) {
          return sendDomainError(request, reply, 'VALIDATION_ERROR', err.message);
        }
        throw err;
      }
    },
  );
}
