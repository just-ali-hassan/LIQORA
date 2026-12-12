import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import {
  MarketCandlesQuerySchema,
  MarketCandlesResponseSchema,
  MarketSnapshotQuerySchema,
  MarketSnapshotSchema,
  UpdateWatchlistRequestSchema,
  WatchlistItemSchema,
  type Clock,
} from '@liqora/contracts';
import {
  STARTER_SYMBOL_SPECS,
  type MockMarketDataAdapter,
  type StarterWatchlistSymbol,
} from '@liqora/market-data';
import type { StorageRuntime } from '@liqora/storage';
import type { CandleRingBuffer } from '../services/ring-buffer.js';
import type { WsHub } from '../ws/hub.js';
import { sendDomainError, sendSuccess } from './helpers.js';

export interface MarketRouteDeps {
  clock: Clock;
  storage: StorageRuntime;
  marketAdapter: MockMarketDataAdapter;
  ringBuffer: CandleRingBuffer;
  wsHub: WsHub;
  getWatchlistSymbols: () => readonly string[];
  setWatchlistSymbols: (symbols: readonly string[]) => void;
}

export function registerMarketRoutes(app: FastifyInstance, deps: MarketRouteDeps): void {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.get('/api/v1/watchlist', async (request, reply) => {
    const instruments = deps.storage.repos.instruments.list();
    const bySymbol = new Map(instruments.map((inst) => [inst.symbol, inst]));

    const items = deps.getWatchlistSymbols().map((symbol) => {
      const inst = bySymbol.get(symbol);
      const spec =
        symbol in STARTER_SYMBOL_SPECS
          ? STARTER_SYMBOL_SPECS[symbol as StarterWatchlistSymbol]
          : undefined;
      const quote = deps.marketAdapter.getLatestQuote(symbol);
      return WatchlistItemSchema.parse({
        symbol,
        assetClass: inst?.assetClass ?? spec?.assetClass ?? 'CRYPTO',
        lastPrice: quote.lastPrice,
        change24hPct: quote.change24hPct,
        provenance: quote.provenance,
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
      const candles = await deps.marketAdapter.getHistory(symbol, tf, {
        fromUtcMs,
        toUtcMs,
        limit: request.query.limit,
      });

      deps.ringBuffer.seed(deps.marketAdapter.id, symbol, tf, candles);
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

      let candles = [...deps.ringBuffer.get(deps.marketAdapter.id, symbol, tf)];
      if (candles.length < 3) {
        const latestBuffered = candles.at(-1);
        candles = await deps.marketAdapter.getHistory(symbol, tf, {
          fromUtcMs: Math.max(0, nowUtcMs - lookbackMs),
          toUtcMs: nowUtcMs,
          limit: 500,
        });
        deps.ringBuffer.seed(deps.marketAdapter.id, symbol, tf, candles);
        if (latestBuffered) {
          deps.ringBuffer.upsertCandle(deps.marketAdapter.id, symbol, tf, latestBuffered);
          candles = [...deps.ringBuffer.get(deps.marketAdapter.id, symbol, tf)];
        }
      }

      const cursor = deps.wsHub.getTopicCursor(`market:${symbol}:${tf}`);
      const provenance = deps.marketAdapter.getProvenance(symbol);

      const snapshot = MarketSnapshotSchema.parse({
        snapshotVersion: cursor.snapshotVersion,
        seq: cursor.seq,
        symbol,
        tf,
        provenance,
        candles,
        overlays: [],
        activeSignal: null,
      });

      return sendSuccess(request, reply, deps.clock, snapshot);
    },
  );
}
