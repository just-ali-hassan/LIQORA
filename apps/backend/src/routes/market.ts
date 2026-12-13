import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import {
  MarketCandlesQuerySchema,
  MarketCandlesResponseSchema,
  MarketProviderInfoSchema,
  MarketSnapshotQuerySchema,
  MarketSnapshotSchema,
  UpdateWatchlistRequestSchema,
  WatchlistItemSchema,
  z,
  type Candle,
  type Clock,
} from '@liqora/contracts';
import {
  STARTER_SYMBOL_SPECS,
  type HybridMarketDataRouter,
  type StarterWatchlistSymbol,
} from '@liqora/market-data';
import type { StorageRuntime } from '@liqora/storage';
import type { AnalysisService } from '../services/analysis-service.js';
import type { CandleRingBuffer } from '../services/ring-buffer.js';
import type { WsHub } from '../ws/hub.js';
import { sendDomainError, sendSuccess } from './helpers.js';

export interface MarketRouteDeps {
  clock: Clock;
  storage: StorageRuntime;
  marketAdapter: HybridMarketDataRouter;
  ringBuffer: CandleRingBuffer;
  wsHub: WsHub;
  analysisService: AnalysisService;
  getWatchlistSymbols: () => readonly string[];
  setWatchlistSymbols: (symbols: readonly string[]) => void;
}

export function registerMarketRoutes(app: FastifyInstance, deps: MarketRouteDeps): void {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.get('/api/v1/market/providers', async (request, reply) => {
    const providers = z
      .array(MarketProviderInfoSchema)
      .parse(deps.marketAdapter.listProviders(deps.getWatchlistSymbols()));
    return sendSuccess(request, reply, deps.clock, providers);
  });

  typedApp.get('/api/v1/watchlist', async (request, reply) => {
    const instruments = deps.storage.repos.instruments.list();
    const bySymbol = new Map(instruments.map((inst) => [inst.symbol, inst]));
    const cacheSummary = deps.storage.repos.candles.getCacheSummary('binance-public');
    const allTfs = ['15m', '1h', '4h', '1D'] as const;

    const items = deps.getWatchlistSymbols().map((symbol) => {
      const inst = bySymbol.get(symbol);
      const spec =
        symbol in STARTER_SYMBOL_SPECS
          ? STARTER_SYMBOL_SPECS[symbol as StarterWatchlistSymbol]
          : undefined;
      const quote = deps.marketAdapter.getLatestQuote(symbol);
      const providerId = deps.marketAdapter.resolveProviderId(symbol);
      const readyTimeframes =
        providerId === 'mock-seeded'
          ? [...allTfs]
          : allTfs.filter(
              (tf) =>
                deps.ringBuffer.get(providerId, symbol, tf).length > 0 ||
                (cacheSummary.readyTimeframesBySymbol[symbol]?.includes(tf) ?? false),
            );
      return WatchlistItemSchema.parse({
        symbol,
        assetClass: inst?.assetClass ?? spec?.assetClass ?? 'CRYPTO',
        lastPrice: quote.lastPrice,
        change24hPct: quote.change24hPct,
        provenance: quote.provenance,
        readyTimeframes,
      });
    });

    return sendSuccess(request, reply, deps.clock, items);
  });

  typedApp.put(
    '/api/v1/watchlist',
    {
      schema: {
        body: UpdateWatchlistRequestSchema,
      },
    },
    async (request, reply) => {
      const normalized = [...new Set(request.body.symbols.map((s) => s.toUpperCase()))];
      const known = new Set(deps.storage.repos.instruments.list().map((i) => i.symbol));
      const unknown = normalized.filter((s) => !known.has(s));
      if (unknown.length > 0) {
        return sendDomainError(
          request,
          reply,
          'NOT_FOUND',
          `Unknown watchlist symbol(s): ${unknown.join(', ')}`,
        );
      }

      const previous = [...deps.getWatchlistSymbols()];
      deps.setWatchlistSymbols(normalized);

      deps.storage.repos.audit.append({
        eventType: 'SettingsUpdated',
        occurredUtcMs: deps.clock.nowUtcMs(),
        source: 'api:watchlist',
        correlationId: String(request.id),
        payload: {
          domain: 'watchlist',
          oldSymbols: previous,
          newSymbols: normalized,
        },
      });

      const bySymbol = new Map(
        deps.storage.repos.instruments.list().map((inst) => [inst.symbol, inst]),
      );
      const items = normalized.map((symbol) => {
        const quote = deps.marketAdapter.getLatestQuote(symbol);
        return WatchlistItemSchema.parse({
          symbol,
          assetClass: bySymbol.get(symbol)?.assetClass ?? 'CRYPTO',
          lastPrice: quote.lastPrice,
          change24hPct: quote.change24hPct,
          provenance: quote.provenance,
        });
      });

      return sendSuccess(request, reply, deps.clock, items);
    },
  );

  typedApp.get(
    '/api/v1/market/candles',
    {
      schema: {
        querystring: MarketCandlesQuerySchema,
      },
    },
    async (request, reply) => {
      const symbol = request.query.symbol.toUpperCase();
      const tf = request.query.tf;
      const nowUtcMs = deps.clock.nowUtcMs();
      const defaultLookbackMs =
        tf === '1D'
          ? 60 * 24 * 60 * 60 * 1000
          : tf === '4h'
            ? 14 * 24 * 60 * 60 * 1000
            : 4 * 24 * 60 * 60 * 1000;

      const fromUtcMs = request.query.fromUtcMs ?? Math.max(0, nowUtcMs - defaultLookbackMs);
      const toUtcMs = request.query.toUtcMs ?? nowUtcMs;
      const providerId = deps.marketAdapter.resolveProviderId(symbol);

      let candles: Candle[];
      try {
        candles = await deps.marketAdapter.getHistory(symbol, tf, {
          fromUtcMs,
          toUtcMs,
          limit: request.query.limit,
        });
      } catch {
        if (providerId === 'mock-seeded') {
          return sendDomainError(
            request,
            reply,
            'FEED_STALE',
            `Market history unavailable for ${symbol} ${tf}.`,
          );
        }
        const persisted = deps.storage.repos.candles.queryCandles({
          provider: providerId,
          symbol,
          tf,
          fromUtcMs,
          toUtcMs,
          limit: request.query.limit,
        });
        if (persisted.length === 0) {
          return sendDomainError(
            request,
            reply,
            'FEED_STALE',
            `Verified feed unavailable for ${symbol} ${tf} and no cached candles exist.`,
          );
        }
        candles = persisted;
      }

      deps.ringBuffer.seed(providerId, symbol, tf, candles);
      const provenance = deps.marketAdapter.getProvenance(symbol);

      const responsePayload = MarketCandlesResponseSchema.parse({
        symbol,
        tf,
        provenance,
        candles,
      });

      return sendSuccess(request, reply, deps.clock, responsePayload);
    },
  );

  typedApp.get(
    '/api/v1/snapshots/market',
    {
      schema: {
        querystring: MarketSnapshotQuerySchema,
      },
    },
    async (request, reply) => {
      const symbol = request.query.symbol.toUpperCase();
      const tf = request.query.tf;
      const nowUtcMs = deps.clock.nowUtcMs();
      const lookbackMs = tf === '1D' ? 60 * 24 * 60 * 60 * 1000 : 4 * 24 * 60 * 60 * 1000;
      const fromUtcMs = Math.max(0, nowUtcMs - lookbackMs);
      const providerId = deps.marketAdapter.resolveProviderId(symbol);

      let candles = [...deps.ringBuffer.get(providerId, symbol, tf)];
      if (candles.length < 3) {
        const latestBuffered = candles.at(-1);

        let loaded: Candle[] = [];
        if (providerId !== 'mock-seeded') {
          loaded = deps.storage.repos.candles.queryCandles({
            provider: providerId,
            symbol,
            tf,
            fromUtcMs,
            toUtcMs: nowUtcMs,
            limit: 500,
          });
        }

        if (loaded.length < 3) {
          try {
            loaded = await deps.marketAdapter.getHistory(symbol, tf, {
              fromUtcMs,
              toUtcMs: nowUtcMs,
              limit: 500,
            });
          } catch {
            if (loaded.length === 0) {
              return sendDomainError(
                request,
                reply,
                'FEED_STALE',
                `Market snapshot unavailable for ${symbol} ${tf}.`,
              );
            }
          }
        }

        deps.ringBuffer.seed(providerId, symbol, tf, loaded);
        if (latestBuffered) {
          deps.ringBuffer.upsertCandle(providerId, symbol, tf, latestBuffered);
        }
        candles = [...deps.ringBuffer.get(providerId, symbol, tf)];
      }

      const cursor = deps.wsHub.getTopicCursor(`market:${symbol}:${tf}`);
      const provenance = deps.marketAdapter.getProvenance(symbol);
      const analysisSnap = await deps.analysisService.evaluateKnownWindow(
        symbol,
        tf,
        candles,
        provenance,
      );

      const snapshot = MarketSnapshotSchema.parse({
        snapshotVersion: cursor.snapshotVersion,
        seq: cursor.seq,
        symbol,
        tf,
        provenance,
        candles,
        overlays: analysisSnap.overlays,
        activeSignal: analysisSnap.activeSignal,
      });

      return sendSuccess(request, reply, deps.clock, snapshot);
    },
  );
}
