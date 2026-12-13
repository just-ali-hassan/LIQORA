import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { SUPPORTED_EXPLAIN_PROMPT_VERSIONS, type AiExplanationService } from '@liqora/ai-layer';
import {
  AiExplanationResultSchema,
  AnalysisLatestQuerySchema,
  AnalysisSnapshotPayloadSchema,
  ExplainSignalInputSchema,
  ExplainSignalRequestSchema,
  SignalIdParamsSchema,
  SignalRecordSchema,
  SignalsListQuerySchema,
  SignalsListResponseSchema,
  StrategySummarySchema,
  WsSignalsDeltaSchema,
  z,
  type AI_EXPLAIN_PROMPT_VERSION,
  type Clock,
} from '@liqora/contracts';
import type { HybridMarketDataRouter } from '@liqora/market-data';
import type { StorageRuntime } from '@liqora/storage';
import type { AnalysisService } from '../services/analysis-service.js';
import type { LiqoraEventBus } from '../services/event-bus.js';
import type { SlidingWindowRateLimiter } from '../services/rate-limiter.js';
import type { WsHub } from '../ws/hub.js';
import { sendDomainError, sendSuccess } from './helpers.js';

export interface AnalysisRouteDeps {
  readonly clock: Clock;
  readonly storage: StorageRuntime;
  readonly marketAdapter: HybridMarketDataRouter;
  readonly analysisService: AnalysisService;
  readonly aiService: AiExplanationService;
  readonly aiExplainRateLimiter: SlidingWindowRateLimiter;
  readonly eventBus: LiqoraEventBus;
  readonly wsHub: WsHub;
  readonly getWatchlistSymbols: () => readonly string[];
}

export function registerAnalysisRoutes(app: FastifyInstance, deps: AnalysisRouteDeps): void {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.get(
    '/api/v1/analysis/latest',
    {
      schema: {
        querystring: AnalysisLatestQuerySchema,
      },
    },
    async (request, reply) => {
      const symbol = request.query.symbol.toUpperCase();
      const knownSymbols = new Set([
        ...deps.getWatchlistSymbols(),
        ...deps.storage.repos.instruments.list().map((i) => i.symbol),
      ]);
      if (!knownSymbols.has(symbol)) {
        return sendDomainError(request, reply, 'NOT_FOUND', `Unknown symbol: ${symbol}`);
      }

      const snapshot = await deps.analysisService.getLatestSnapshot(symbol, request.query.tf);
      if (!snapshot) {
        return sendDomainError(
          request,
          reply,
          'FEED_STALE',
          `Deterministic analysis snapshot unavailable for ${symbol} ${request.query.tf}.`,
        );
      }

      const validated = AnalysisSnapshotPayloadSchema.parse(snapshot);
      return sendSuccess(request, reply, deps.clock, validated);
    },
  );

  typedApp.get(
    '/api/v1/signals',
    {
      schema: {
        querystring: SignalsListQuerySchema,
      },
    },
    async (request, reply) => {
      const normalizedSymbol = request.query.symbol?.toUpperCase();

      let result;
      try {
        result = deps.storage.repos.analysis.listSignals(
          {
            limit: request.query.limit,
            ...(request.query.cursor !== undefined ? { cursor: request.query.cursor } : {}),
            ...(normalizedSymbol !== undefined ? { symbol: normalizedSymbol } : {}),
            ...(request.query.tf !== undefined ? { tf: request.query.tf } : {}),
            ...(request.query.grade !== undefined ? { grade: request.query.grade } : {}),
            ...(request.query.strategyVersionId !== undefined
              ? { strategyVersionId: request.query.strategyVersionId }
              : {}),
            ...(request.query.includeSkip !== undefined
              ? { includeSkip: request.query.includeSkip }
              : {}),
          },
          deps.analysisService.resolveSignalProvenance,
        );
      } catch {
        return sendDomainError(
          request,
          reply,
          'VALIDATION_ERROR',
          'Invalid signal pagination cursor.',
        );
      }

      const topProvenance =
        normalizedSymbol !== undefined
          ? deps.marketAdapter.getProvenance(normalizedSymbol)
          : (result.items[0]?.provenance ?? null);

      const payload = SignalsListResponseSchema.parse({
        items: result.items,
        provenance: topProvenance,
      });

      return sendSuccess(
        request,
        reply,
        deps.clock,
        payload,
        result.nextCursor ? { nextCursor: result.nextCursor } : {},
      );
    },
  );

  typedApp.get(
    '/api/v1/signals/:id',
    {
      schema: {
        params: SignalIdParamsSchema,
      },
    },
    async (request, reply) => {
      const signal = deps.storage.repos.analysis.getSignalById(
        request.params.id,
        deps.analysisService.resolveSignalProvenance,
      );
      if (!signal) {
        return sendDomainError(
          request,
          reply,
          'NOT_FOUND',
          `Signal '${request.params.id}' not found.`,
        );
      }

      return sendSuccess(request, reply, deps.clock, SignalRecordSchema.parse(signal));
    },
  );

  typedApp.post(
    '/api/v1/signals/:id/explain',
    {
      schema: {
        params: SignalIdParamsSchema,
      },
    },
    async (request, reply) => {
      const bodyParsed = ExplainSignalRequestSchema.safeParse(request.body ?? {});
      if (!bodyParsed.success) {
        return sendDomainError(
          request,
          reply,
          'VALIDATION_ERROR',
          'Invalid AI explanation request body.',
          { issues: bodyParsed.error.issues },
        );
      }

      const { promptVersion, forceRefresh } = bodyParsed.data;
      if (
        !SUPPORTED_EXPLAIN_PROMPT_VERSIONS.includes(
          promptVersion as typeof AI_EXPLAIN_PROMPT_VERSION,
        )
      ) {
        return sendDomainError(
          request,
          reply,
          'VALIDATION_ERROR',
          `Unsupported promptVersion '${promptVersion}'.`,
          { supportedPromptVersions: SUPPORTED_EXPLAIN_PROMPT_VERSIONS },
        );
      }

      const rateCheck = deps.aiExplainRateLimiter.consume('ai:explain');
      if (!rateCheck.allowed) {
        reply.header('Retry-After', String(rateCheck.retryAfterSec));
        return sendDomainError(
          request,
          reply,
          'RATE_LIMITED',
          `AI explanation rate limit exceeded (10 requests/min). Retry after ${rateCheck.retryAfterSec}s.`,
          { retryAfterSec: rateCheck.retryAfterSec },
        );
      }

      const signal = deps.storage.repos.analysis.getSignalById(
        request.params.id,
        deps.analysisService.resolveSignalProvenance,
      );
      if (!signal) {
        return sendDomainError(
          request,
          reply,
          'NOT_FOUND',
          `Signal '${request.params.id}' not found.`,
        );
      }

      if (!forceRefresh) {
        const cached = deps.storage.repos.aiExplanations.getCached(
          signal.id,
          promptVersion,
          signal.inputHash,
        );
        if (cached) {
          return sendSuccess(request, reply, deps.clock, AiExplanationResultSchema.parse(cached));
        }
      }

      const strategies = deps.storage.repos.analysis.listStrategies();
      const matchedStrategy = strategies.find(
        (s) =>
          s.activeVersionId === signal.strategyVersionId ||
          s.activeVersion?.id === signal.strategyVersionId,
      );

      const explainInput = ExplainSignalInputSchema.parse({
        signalId: signal.id,
        symbol: signal.symbol,
        tf: signal.tf,
        provenance: signal.provenance,
        strategyName: matchedStrategy?.name ?? 'SMC/ICT Baseline v1',
        strategyVersionId: signal.strategyVersionId,
        direction: signal.direction,
        grade: signal.grade,
        entryPrice: signal.entryPrice,
        slPrice: signal.slPrice,
        tp1Price: signal.tp1Price,
        tp2Price: signal.tp2Price,
        invalidationPrice: signal.invalidationPrice,
        rrRatio: signal.rrRatio,
        inputHash: signal.inputHash,
        candleOpenUtcMs: signal.candleOpenUtcMs,
        evidence: signal.evidence,
      });

      const generated = await deps.aiService.explainSignal(explainInput, { promptVersion });
      const persisted = deps.storage.repos.aiExplanations.saveAndAudit({
        result: generated,
        source: 'api:signals:explain',
        correlationId: String(request.id),
      });

      deps.eventBus.emit({
        type: persisted.explanationMode === 'AI_ENRICHED' ? 'AiExplanationReady' : 'AiDegraded',
        source: 'ai-layer',
        correlationId: String(request.id),
        payload: {
          signalId: persisted.signalId,
          promptVersion: persisted.promptVersion,
          inputHash: persisted.inputHash,
          provider: persisted.provider,
          model: persisted.model,
          explanationMode: persisted.explanationMode,
          degradedReason: persisted.degradedReason,
        },
      });

      const aiStatus = deps.aiService.getStatus();
      deps.wsHub.broadcastDelta('system_health', {
        aiStatus: aiStatus.status,
        ai: aiStatus,
      });

      if (persisted.explanationMode === 'AI_ENRICHED') {
        const updatedSignal = deps.storage.repos.analysis.getSignalById(
          signal.id,
          deps.analysisService.resolveSignalProvenance,
        );
        if (updatedSignal) {
          const wsSignalData = WsSignalsDeltaSchema.parse({
            eventType: 'AiExplanationReady',
            provenance: updatedSignal.provenance,
            signal: updatedSignal,
          });
          deps.wsHub.broadcastDelta('signals', wsSignalData);
        }
      }

      return sendSuccess(request, reply, deps.clock, AiExplanationResultSchema.parse(persisted));
    },
  );

  typedApp.get('/api/v1/strategies', async (request, reply) => {
    const strategies = z
      .array(StrategySummarySchema)
      .parse(deps.storage.repos.analysis.listStrategies());
    return sendSuccess(request, reply, deps.clock, strategies);
  });
}
