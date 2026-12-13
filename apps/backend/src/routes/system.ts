import type { FastifyInstance } from 'fastify';
import type { AiExplanationService } from '@liqora/ai-layer';
import {
  SystemHealthSchema,
  SystemStatusSchema,
  type Clock,
  type DataProvenance,
} from '@liqora/contracts';
import type { HybridMarketDataRouter } from '@liqora/market-data';
import type { StorageRuntime } from '@liqora/storage';
import type { BackendConfig } from '../config.js';
import type { CandleRingBuffer } from '../services/ring-buffer.js';
import { sendSuccess } from './helpers.js';

export interface SystemRouteDeps {
  config: BackendConfig;
  clock: Clock;
  storage: StorageRuntime;
  marketAdapter: HybridMarketDataRouter;
  ringBuffer: CandleRingBuffer;
  aiService: AiExplanationService;
  getWatchlistSymbols: () => readonly string[];
  startedAtUtcMs: number;
}

export function registerSystemRoutes(app: FastifyInstance, deps: SystemRouteDeps): void {
  app.get('/api/v1/system/status', async (request, reply) => {
    const riskStates = deps.storage.repos.riskState.getAll();
    const engaged = riskStates.paper.emergencyStopEngaged || riskStates.live.emergencyStopEngaged;
    const closeOpenPositionsOnStop =
      riskStates.paper.closeOpenPositionsOnStop || riskStates.live.closeOpenPositionsOnStop;

    const feeds: Record<string, DataProvenance> = {};
    let hasStale = false;
    for (const symbol of deps.getWatchlistSymbols()) {
      const prov = deps.marketAdapter.getProvenance(symbol);
      feeds[symbol] = prov;
      if (prov.feedState === 'STALE') {
        hasStale = true;
      }
    }

    const storageOk = deps.storage.bootStatus.auditVerification.valid;
    const watchdogStatus = !storageOk ? 'CRITICAL' : hasStale ? 'DEGRADED' : 'OK';

    const payload = SystemStatusSchema.parse({
      mode: 'SIGNAL',
      liveTradingEnabled: deps.config.liveTradingEnabled,
      autoTradingGate: false,
      emergencyStop: {
        engaged,
        closeOpenPositionsOnStop,
      },
      watchdog: {
        status: watchdogStatus,
        storageIntegrity: storageOk ? 'OK' : 'CRITICAL',
        aiStatus: deps.aiService.getStatus().status,
      },
      feeds,
      lanModeEnabled: deps.config.lanModeEnabled,
    });

    return sendSuccess(request, reply, deps.clock, payload);
  });

  app.get('/api/v1/system/health', async (request, reply) => {
    const quickCheck = deps.storage.quickCheck();
    const auditVerify = deps.storage.repos.audit.verifyHashChain();
    const hasStale = deps
      .getWatchlistSymbols()
      .some((sym) => deps.marketAdapter.getProvenance(sym).feedState === 'STALE');

    const status =
      quickCheck !== 'ok' || !auditVerify.valid ? 'CRITICAL' : hasStale ? 'DEGRADED' : 'OK';

    const uptimeSec = Math.max(0, Math.floor((deps.clock.nowUtcMs() - deps.startedAtUtcMs) / 1000));
    const cacheSummary = deps.storage.repos.candles.getCacheSummary('binance-public');
    const binance = deps.marketAdapter.binanceAdapter;
    const rateState = binance?.getRateLimitState();
    const transport = binance?.getTransportHealth();

    const payload = SystemHealthSchema.parse({
      status,
      sqliteQuickCheck: quickCheck,
      auditChainValid: auditVerify.valid,
      auditCheckedRows: auditVerify.checkedRows,
      auditLastSeq: auditVerify.lastSeq,
      ringBufferKeys: deps.ringBuffer.keyCount,
      uptimeSec,
      candleCache: {
        totalVerifiedCandles: cacheSummary.totalVerifiedCandles,
        lastIngestedUtcMs: cacheSummary.lastIngestedUtcMs,
        bySymbol: cacheSummary.bySymbol,
      },
      binanceThrottler: {
        enabled: deps.config.binancePublicEnabled,
        connected: deps.config.binancePublicEnabled ? (transport?.connected ?? false) : false,
        usedWeight1m: rateState?.usedWeight1m ?? 0,
        weightLimit1m: rateState?.weightLimit1m ?? 6000,
        utilizationPct: rateState?.utilizationPct ?? 0,
        headroomPct: Number((100 - (rateState?.utilizationPct ?? 0)).toFixed(2)),
        backgroundPaused: rateState?.backgroundPaused ?? false,
        retryAfterUntilUtcMs: rateState?.retryAfterUntilUtcMs ?? null,
        queuedBackgroundCount: rateState?.queuedBackgroundCount ?? 0,
        lastBackfillUtcMs: binance?.getLastBackfillUtcMs() ?? null,
      },
      ai: deps.aiService.getStatus(),
    });

    return sendSuccess(request, reply, deps.clock, payload);
  });
}
