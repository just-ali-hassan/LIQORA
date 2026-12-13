import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import {
  AnalysisLatestQuerySchema,
  AnalysisSnapshotPayloadSchema,
  SignalIdParamsSchema,
  SignalRecordSchema,
  SignalsListQuerySchema,
  SignalsListResponseSchema,
  StrategySummarySchema,
  z,
  type Clock,
} from '@liqora/contracts';
import type { HybridMarketDataRouter } from '@liqora/market-data';
import type { StorageRuntime } from '@liqora/storage';
import type { AnalysisService } from '../services/analysis-service.js';
import { sendDomainError, sendSuccess } from './helpers.js';

export interface AnalysisRouteDeps {
  readonly clock: Clock;
  readonly storage: StorageRuntime;
  readonly marketAdapter: HybridMarketDataRouter;
  readonly analysisService: AnalysisService;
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

  typedApp.get('/api/v1/strategies', async (request, reply) => {
    const strategies = z
      .array(StrategySummarySchema)
      .parse(deps.storage.repos.analysis.listStrategies());
    return sendSuccess(request, reply, deps.clock, strategies);
  });
}
