import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { SUPPORTED_TRANSLATE_PROMPT_VERSIONS, type AiExplanationService } from '@liqora/ai-layer';
import {
  DEFAULT_SMC_BASELINE_PARAMS,
  SMC_ICT_BASELINE_RULE_AST,
  computeStrategyHash,
  formatStrategyAstSummary,
  validateStrategyAst,
} from '@liqora/analysis-engine';
import {
  AI_RULE_TRANSLATE_PROMPT_VERSION,
  CloneStrategyRequestSchema,
  CreateStrategyRequestSchema,
  CreateStrategyVersionRequestSchema,
  StrategiesListQuerySchema,
  StrategyDetailResponseSchema,
  StrategyIdParamsSchema,
  StrategyMechanicalParamsSchema,
  StrategySummarySchema,
  StrategyVersionRecordSchema,
  TranslateStrategyRequestSchema,
  TranslateStrategyResultSchema,
  UpdateStrategyRequestSchema,
  ValidateStrategyRequestSchema,
  ValidateStrategyResponseSchema,
  z,
  type AstValidationIssue,
  type Clock,
  type StrategySummary,
  type StrategyVersionRecord,
} from '@liqora/contracts';
import { StrategyRepoError, type StorageRuntime } from '@liqora/storage';
import { buildErrorEnvelope } from '../plugins/security.js';
import type { LiqoraEventBus } from '../services/event-bus.js';
import type { SlidingWindowRateLimiter } from '../services/rate-limiter.js';
import type { WsHub } from '../ws/hub.js';
import { sendDomainError, sendSuccess } from './helpers.js';

export interface StrategyRouteDeps {
  readonly clock: Clock;
  readonly storage: StorageRuntime;
  readonly aiService: AiExplanationService;
  readonly aiTranslateRateLimiter: SlidingWindowRateLimiter;
  readonly eventBus: LiqoraEventBus;
  readonly wsHub: WsHub;
}

function enrichVersionForResponse(
  version: StrategyVersionRecord,
  isDefault: boolean,
): StrategyVersionRecord {
  if (!isDefault) {
    return version;
  }
  const hasDslAst = version.ruleAst['kind'] === 'strategy_rule_ast';
  const ruleAst = hasDslAst
    ? version.ruleAst
    : (SMC_ICT_BASELINE_RULE_AST as unknown as Record<string, unknown>);
  const strategyHash =
    version.strategyHash ?? computeStrategyHash(version.params, SMC_ICT_BASELINE_RULE_AST);

  return StrategyVersionRecordSchema.parse({
    ...version,
    ruleAst,
    strategyHash,
  });
}

function enrichStrategyForResponse(strategy: StrategySummary): StrategySummary {
  if (!strategy.isDefault || !strategy.activeVersion) {
    return strategy;
  }
  return StrategySummarySchema.parse({
    ...strategy,
    activeVersion: enrichVersionForResponse(strategy.activeVersion, true),
  });
}

function computeReversePlainEnglish(
  version: StrategyVersionRecord | null,
  isDefault: boolean,
): string | null {
  if (!version) {
    return null;
  }
  if (isDefault && version.ruleAst['kind'] !== 'strategy_rule_ast') {
    return formatStrategyAstSummary(SMC_ICT_BASELINE_RULE_AST);
  }
  const validation = validateStrategyAst(version.ruleAst, version.params);
  return validation.valid && validation.document
    ? formatStrategyAstSummary(validation.document)
    : null;
}

function validateParamsAndAst(
  rawParams: Record<string, unknown>,
  rawRuleAst: unknown,
):
  | {
      readonly ok: true;
      readonly resolvedParams: Record<string, unknown>;
      readonly ruleAst: Record<string, unknown>;
      readonly strategyHash: string;
      readonly nodeCount: number;
      readonly maxDepth: number;
      readonly reverseTranslationPlainEnglish: string;
    }
  | {
      readonly ok: false;
      readonly message: string;
      readonly issues: readonly AstValidationIssue[];
      readonly nodeCount: number;
      readonly maxDepth: number;
    } {
  const paramsParsed = StrategyMechanicalParamsSchema.safeParse(rawParams);
  if (!paramsParsed.success) {
    const issues: AstValidationIssue[] = paramsParsed.error.issues.map((issue) => ({
      path:
        issue.path.length > 0 ? `params.${issue.path.map((p) => String(p)).join('.')}` : 'params',
      code: issue.code,
      message: issue.message,
    }));
    return {
      ok: false,
      message: 'Strategy mechanical parameters failed validation.',
      issues,
      nodeCount: 0,
      maxDepth: 0,
    };
  }

  const resolvedParams = paramsParsed.data;
  const astResult = validateStrategyAst(rawRuleAst, resolvedParams);
  if (!astResult.valid || !astResult.document || !astResult.strategyHash) {
    return {
      ok: false,
      message: 'Strategy Rule AST failed closed-world DSL validation.',
      issues: astResult.issues,
      nodeCount: astResult.nodeCount,
      maxDepth: astResult.maxDepth,
    };
  }

  return {
    ok: true,
    resolvedParams,
    ruleAst: astResult.document as unknown as Record<string, unknown>,
    strategyHash: astResult.strategyHash,
    nodeCount: astResult.nodeCount,
    maxDepth: astResult.maxDepth,
    reverseTranslationPlainEnglish: formatStrategyAstSummary(astResult.document),
  };
}

function handleStrategyRepoError(
  request: FastifyRequest,
  reply: FastifyReply,
  err: unknown,
): FastifyReply {
  if (err instanceof StrategyRepoError) {
    if (err.code === 'NOT_FOUND') {
      return sendDomainError(request, reply, 'NOT_FOUND', err.message);
    }
    if (err.code === 'CONFLICT') {
      return reply
        .code(409)
        .send(buildErrorEnvelope('VALIDATION_ERROR', err.message, String(request.id)));
    }
    return sendDomainError(request, reply, 'VALIDATION_ERROR', err.message);
  }
  throw err;
}

export function registerStrategyRoutes(app: FastifyInstance, deps: StrategyRouteDeps): void {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.get(
    '/api/v1/strategies',
    {
      schema: {
        querystring: StrategiesListQuerySchema,
      },
    },
    async (request, reply) => {
      const items = deps.storage.repos.strategies
        .listStrategies({
          ...(request.query.includeArchived !== undefined
            ? { includeArchived: request.query.includeArchived }
            : {}),
        })
        .map(enrichStrategyForResponse);

      return sendSuccess(request, reply, deps.clock, z.array(StrategySummarySchema).parse(items));
    },
  );

  typedApp.get(
    '/api/v1/strategies/:id',
    {
      schema: {
        params: StrategyIdParamsSchema,
      },
    },
    async (request, reply) => {
      const detail = deps.storage.repos.strategies.getStrategyDetail(request.params.id);
      if (!detail) {
        return sendDomainError(
          request,
          reply,
          'NOT_FOUND',
          `Strategy '${request.params.id}' not found.`,
        );
      }

      const enrichedStrategy = enrichStrategyForResponse(detail.strategy);
      const enrichedVersions = detail.versions.map((v) =>
        enrichVersionForResponse(v, detail.strategy.isDefault),
      );
      const payload = StrategyDetailResponseSchema.parse({
        strategy: enrichedStrategy,
        versions: enrichedVersions,
        reverseTranslationPlainEnglish: computeReversePlainEnglish(
          enrichedStrategy.activeVersion,
          enrichedStrategy.isDefault,
        ),
      });

      return sendSuccess(request, reply, deps.clock, payload);
    },
  );

  typedApp.get(
    '/api/v1/strategies/:id/versions',
    {
      schema: {
        params: StrategyIdParamsSchema,
      },
    },
    async (request, reply) => {
      try {
        const strategy = deps.storage.repos.strategies.getStrategyById(request.params.id);
        if (!strategy) {
          return sendDomainError(
            request,
            reply,
            'NOT_FOUND',
            `Strategy '${request.params.id}' not found.`,
          );
        }
        const versions = deps.storage.repos.strategies
          .listVersions(request.params.id)
          .map((v) => enrichVersionForResponse(v, strategy.isDefault));
        return sendSuccess(
          request,
          reply,
          deps.clock,
          z.array(StrategyVersionRecordSchema).parse(versions),
        );
      } catch (err) {
        return handleStrategyRepoError(request, reply, err);
      }
    },
  );

  typedApp.post('/api/v1/strategies/validate', async (request, reply) => {
    const bodyParsed = ValidateStrategyRequestSchema.safeParse(request.body ?? {});
    if (!bodyParsed.success) {
      return sendDomainError(
        request,
        reply,
        'VALIDATION_ERROR',
        'Invalid strategy validation request body.',
        { issues: bodyParsed.error.issues },
      );
    }

    const check = validateParamsAndAst(bodyParsed.data.params, bodyParsed.data.ruleAst);
    if (!check.ok) {
      return sendSuccess(
        request,
        reply,
        deps.clock,
        ValidateStrategyResponseSchema.parse({
          valid: false,
          issues: check.issues,
          nodeCount: check.nodeCount,
          maxDepth: check.maxDepth,
          strategyHash: null,
          resolvedParams: null,
          reverseTranslationPlainEnglish: null,
        }),
      );
    }

    return sendSuccess(
      request,
      reply,
      deps.clock,
      ValidateStrategyResponseSchema.parse({
        valid: true,
        issues: [],
        nodeCount: check.nodeCount,
        maxDepth: check.maxDepth,
        strategyHash: check.strategyHash,
        document: check.ruleAst,
        resolvedParams: check.resolvedParams,
        reverseTranslationPlainEnglish: check.reverseTranslationPlainEnglish,
      }),
    );
  });

  typedApp.post('/api/v1/strategies', async (request, reply) => {
    const bodyParsed = CreateStrategyRequestSchema.safeParse(request.body ?? {});
    if (!bodyParsed.success) {
      return sendDomainError(
        request,
        reply,
        'VALIDATION_ERROR',
        'Invalid create strategy request body.',
        { issues: bodyParsed.error.issues },
      );
    }

    const check = validateParamsAndAst(bodyParsed.data.params, bodyParsed.data.ruleAst);
    if (!check.ok) {
      return reply.code(422).send(
        buildErrorEnvelope('VALIDATION_ERROR', check.message, String(request.id), {
          issues: check.issues,
        }),
      );
    }

    try {
      const created = deps.storage.repos.strategies.createStrategy({
        name: bodyParsed.data.name,
        ...(bodyParsed.data.slug !== undefined ? { slug: bodyParsed.data.slug } : {}),
        description: bodyParsed.data.description,
        params: check.resolvedParams,
        ruleAst: check.ruleAst,
        strategyHash: check.strategyHash,
        audit: {
          source: 'api:strategies:create',
          correlationId: String(request.id),
        },
      });

      deps.eventBus.emit({
        type: 'StrategyCreated',
        source: 'api:strategies:create',
        correlationId: String(request.id),
        payload: {
          strategyId: created.strategy.id,
          versionId: created.version.id,
          slug: created.strategy.slug,
          strategyHash: check.strategyHash,
        },
      });

      return sendSuccess(
        request,
        reply,
        deps.clock,
        StrategySummarySchema.parse(created.strategy),
        { statusCode: 201 },
      );
    } catch (err) {
      return handleStrategyRepoError(request, reply, err);
    }
  });

  typedApp.post(
    '/api/v1/strategies/:id/versions',
    {
      schema: {
        params: StrategyIdParamsSchema,
      },
    },
    async (request, reply) => {
      const bodyParsed = CreateStrategyVersionRequestSchema.safeParse(request.body ?? {});
      if (!bodyParsed.success) {
        return sendDomainError(
          request,
          reply,
          'VALIDATION_ERROR',
          'Invalid strategy version request body.',
          { issues: bodyParsed.error.issues },
        );
      }

      const check = validateParamsAndAst(bodyParsed.data.params, bodyParsed.data.ruleAst);
      if (!check.ok) {
        return reply.code(422).send(
          buildErrorEnvelope('VALIDATION_ERROR', check.message, String(request.id), {
            issues: check.issues,
          }),
        );
      }

      try {
        const updated = deps.storage.repos.strategies.createStrategyVersion({
          strategyId: request.params.id,
          params: check.resolvedParams,
          ruleAst: check.ruleAst,
          strategyHash: check.strategyHash,
          audit: {
            source: 'api:strategies:version',
            correlationId: String(request.id),
          },
        });

        deps.eventBus.emit({
          type: 'StrategyVersionCreated',
          source: 'api:strategies:version',
          correlationId: String(request.id),
          payload: {
            strategyId: updated.strategy.id,
            versionId: updated.version.id,
            versionNumber: updated.version.versionNumber,
            strategyHash: check.strategyHash,
          },
        });

        return sendSuccess(
          request,
          reply,
          deps.clock,
          StrategySummarySchema.parse(updated.strategy),
          { statusCode: 201 },
        );
      } catch (err) {
        return handleStrategyRepoError(request, reply, err);
      }
    },
  );

  typedApp.post(
    '/api/v1/strategies/:id/clone',
    {
      schema: {
        params: StrategyIdParamsSchema,
      },
    },
    async (request, reply) => {
      const bodyParsed = CloneStrategyRequestSchema.safeParse(request.body ?? {});
      if (!bodyParsed.success) {
        return sendDomainError(
          request,
          reply,
          'VALIDATION_ERROR',
          'Invalid clone strategy request body.',
          { issues: bodyParsed.error.issues },
        );
      }

      try {
        const source = deps.storage.repos.strategies.getStrategyById(request.params.id);
        if (!source || source.isArchived) {
          return sendDomainError(
            request,
            reply,
            'NOT_FOUND',
            `Strategy '${request.params.id}' not found.`,
          );
        }

        const isBaselineNeedsCanonicalAst =
          source.isDefault && source.activeVersion?.ruleAst['kind'] !== 'strategy_rule_ast';

        const cloned = deps.storage.repos.strategies.cloneStrategy({
          sourceStrategyId: source.id,
          ...(bodyParsed.data.name !== undefined ? { name: bodyParsed.data.name } : {}),
          ...(bodyParsed.data.slug !== undefined ? { slug: bodyParsed.data.slug } : {}),
          ...(bodyParsed.data.description !== undefined
            ? { description: bodyParsed.data.description }
            : {}),
          ...(isBaselineNeedsCanonicalAst
            ? {
                overrideParams: { ...DEFAULT_SMC_BASELINE_PARAMS },
                overrideRuleAst: SMC_ICT_BASELINE_RULE_AST as unknown as Record<string, unknown>,
                overrideStrategyHash: computeStrategyHash(
                  { ...DEFAULT_SMC_BASELINE_PARAMS },
                  SMC_ICT_BASELINE_RULE_AST,
                ),
              }
            : {}),
          audit: {
            source: 'api:strategies:clone',
            correlationId: String(request.id),
          },
        });

        deps.eventBus.emit({
          type: 'StrategyCreated',
          source: 'api:strategies:clone',
          correlationId: String(request.id),
          payload: {
            strategyId: cloned.strategy.id,
            versionId: cloned.version.id,
            clonedFromStrategyId: source.id,
          },
        });

        return sendSuccess(
          request,
          reply,
          deps.clock,
          StrategySummarySchema.parse(cloned.strategy),
          { statusCode: 201 },
        );
      } catch (err) {
        return handleStrategyRepoError(request, reply, err);
      }
    },
  );

  typedApp.patch(
    '/api/v1/strategies/:id',
    {
      schema: {
        params: StrategyIdParamsSchema,
      },
    },
    async (request, reply) => {
      const bodyParsed = UpdateStrategyRequestSchema.safeParse(request.body ?? {});
      if (!bodyParsed.success) {
        return sendDomainError(
          request,
          reply,
          'VALIDATION_ERROR',
          'Invalid update strategy request body.',
          { issues: bodyParsed.error.issues },
        );
      }

      try {
        const updated = deps.storage.repos.strategies.updateStrategyMetadata({
          id: request.params.id,
          ...(bodyParsed.data.name !== undefined ? { name: bodyParsed.data.name } : {}),
          ...(bodyParsed.data.description !== undefined
            ? { description: bodyParsed.data.description }
            : {}),
          ...(bodyParsed.data.isEnabled !== undefined
            ? { isEnabled: bodyParsed.data.isEnabled }
            : {}),
          audit: {
            source: 'api:strategies:update',
            correlationId: String(request.id),
          },
        });

        const enriched = enrichStrategyForResponse(updated);
        deps.eventBus.emit({
          type:
            bodyParsed.data.isEnabled === true
              ? 'StrategyActivated'
              : bodyParsed.data.isEnabled === false
                ? 'StrategyDeactivated'
                : 'StrategyUpdated',
          source: 'api:strategies:update',
          correlationId: String(request.id),
          payload: {
            strategyId: enriched.id,
            isEnabled: enriched.isEnabled,
            activeVersionId: enriched.activeVersionId,
          },
        });

        return sendSuccess(request, reply, deps.clock, StrategySummarySchema.parse(enriched));
      } catch (err) {
        return handleStrategyRepoError(request, reply, err);
      }
    },
  );

  typedApp.post(
    '/api/v1/strategies/:id/activate',
    {
      schema: {
        params: StrategyIdParamsSchema,
      },
    },
    async (request, reply) => {
      try {
        const activated = deps.storage.repos.strategies.activateStrategy(request.params.id, {
          source: 'api:strategies:activate',
          correlationId: String(request.id),
        });
        const enriched = enrichStrategyForResponse(activated);

        deps.eventBus.emit({
          type: 'StrategyActivated',
          source: 'api:strategies:activate',
          correlationId: String(request.id),
          payload: {
            strategyId: enriched.id,
            slug: enriched.slug,
            activeVersionId: enriched.activeVersionId,
          },
        });

        return sendSuccess(request, reply, deps.clock, StrategySummarySchema.parse(enriched));
      } catch (err) {
        return handleStrategyRepoError(request, reply, err);
      }
    },
  );

  typedApp.post(
    '/api/v1/strategies/:id/deactivate',
    {
      schema: {
        params: StrategyIdParamsSchema,
      },
    },
    async (request, reply) => {
      try {
        const deactivated = deps.storage.repos.strategies.deactivateStrategy(request.params.id, {
          source: 'api:strategies:deactivate',
          correlationId: String(request.id),
        });
        const enriched = enrichStrategyForResponse(deactivated);

        deps.eventBus.emit({
          type: 'StrategyDeactivated',
          source: 'api:strategies:deactivate',
          correlationId: String(request.id),
          payload: {
            strategyId: enriched.id,
            slug: enriched.slug,
            activeVersionId: enriched.activeVersionId,
          },
        });

        return sendSuccess(request, reply, deps.clock, StrategySummarySchema.parse(enriched));
      } catch (err) {
        return handleStrategyRepoError(request, reply, err);
      }
    },
  );

  typedApp.delete(
    '/api/v1/strategies/:id',
    {
      schema: {
        params: StrategyIdParamsSchema,
      },
    },
    async (request, reply) => {
      try {
        const archived = deps.storage.repos.strategies.archiveStrategy(request.params.id, {
          source: 'api:strategies:archive',
          correlationId: String(request.id),
        });

        deps.eventBus.emit({
          type: 'StrategyArchived',
          source: 'api:strategies:archive',
          correlationId: String(request.id),
          payload: {
            strategyId: archived.id,
            slug: archived.slug,
            archivedUtcMs: archived.archivedUtcMs,
          },
        });

        return sendSuccess(request, reply, deps.clock, StrategySummarySchema.parse(archived));
      } catch (err) {
        return handleStrategyRepoError(request, reply, err);
      }
    },
  );

  typedApp.post('/api/v1/strategies/translate', async (request, reply) => {
    const bodyParsed = TranslateStrategyRequestSchema.safeParse(request.body ?? {});
    if (!bodyParsed.success) {
      return sendDomainError(
        request,
        reply,
        'VALIDATION_ERROR',
        'Invalid NL-to-AST translation request body.',
        { issues: bodyParsed.error.issues },
      );
    }

    const rateCheck = deps.aiTranslateRateLimiter.consume('ai:translate');
    if (!rateCheck.allowed) {
      reply.header('Retry-After', String(rateCheck.retryAfterSec));
      return sendDomainError(
        request,
        reply,
        'RATE_LIMITED',
        `AI strategy translation rate limit exceeded (10 requests/min). Retry after ${rateCheck.retryAfterSec}s.`,
        { retryAfterSec: rateCheck.retryAfterSec },
      );
    }

    const promptVersion = AI_RULE_TRANSLATE_PROMPT_VERSION;
    if (!SUPPORTED_TRANSLATE_PROMPT_VERSIONS.includes(promptVersion)) {
      return sendDomainError(
        request,
        reply,
        'VALIDATION_ERROR',
        `Unsupported translate promptVersion '${promptVersion}'.`,
      );
    }

    const translated = TranslateStrategyResultSchema.parse(
      await deps.aiService.translateStrategy(bodyParsed.data, { promptVersion }),
    );

    deps.storage.repos.strategies.recordTranslationAudit({
      promptVersion: translated.promptVersion,
      status: translated.status,
      provider: translated.provider,
      model: translated.model,
      strategyHash: translated.strategyHash,
      descriptionLength: bodyParsed.data.description.length,
      issueCount: translated.validationIssues.length,
      degradedReason: translated.degradedReason,
      audit: {
        source: 'api:strategies:translate',
        correlationId: String(request.id),
      },
    });

    deps.eventBus.emit({
      type: 'StrategyTranslated',
      source: 'ai-layer',
      correlationId: String(request.id),
      payload: {
        promptVersion: translated.promptVersion,
        status: translated.status,
        provider: translated.provider,
        model: translated.model,
        strategyHash: translated.strategyHash,
        issueCount: translated.validationIssues.length,
        degradedReason: translated.degradedReason,
      },
    });

    const aiStatus = deps.aiService.getStatus();
    deps.wsHub.broadcastDelta('system_health', {
      aiStatus: aiStatus.status,
      ai: aiStatus,
    });

    if (translated.status === 'REJECTED') {
      return reply.code(422).send(
        buildErrorEnvelope(
          'VALIDATION_ERROR',
          translated.degradedReason ?? 'Translated strategy AST failed closed-world validation.',
          String(request.id),
          {
            status: 'REJECTED',
            provider: translated.provider,
            model: translated.model,
            issues: translated.validationIssues,
          },
        ),
      );
    }

    if (translated.status === 'UNAVAILABLE') {
      return sendDomainError(
        request,
        reply,
        'AI_UNAVAILABLE',
        translated.degradedReason ?? 'AI strategy translation providers are unavailable.',
        {
          status: 'UNAVAILABLE',
          provider: translated.provider,
          model: translated.model,
        },
      );
    }

    return sendSuccess(request, reply, deps.clock, translated);
  });
}
