import type { FastifyInstance } from 'fastify';
import type { AiExplanationService } from '@liqora/ai-layer';
import {
  BackupSummarySchema,
  SystemBackupsListResponseSchema,
  SystemHealthSchema,
  SystemIntegrityResponseSchema,
  SystemStatusSchema,
  TriggerBackupRequestSchema,
  TriggerBackupResponseSchema,
  type BackupSummary,
  type Clock,
  type DataProvenance,
} from '@liqora/contracts';
import type { HybridMarketDataRouter } from '@liqora/market-data';
import { DEFAULT_BACKUP_RETENTION_LIMIT, type StorageRuntime } from '@liqora/storage';
import type { BackendConfig } from '../config.js';
import type { SlidingWindowRateLimiter } from '../services/rate-limiter.js';
import type { CandleRingBuffer } from '../services/ring-buffer.js';
import { sendDomainError, sendSuccess } from './helpers.js';

export interface SystemRouteDeps {
  config: BackendConfig;
  clock: Clock;
  storage: StorageRuntime;
  marketAdapter: HybridMarketDataRouter;
  ringBuffer: CandleRingBuffer;
  aiService: AiExplanationService;
  backupRateLimiter: SlidingWindowRateLimiter;
  getWatchlistSymbols: () => readonly string[];
  startedAtUtcMs: number;
}

function resolveBackupSummary(storage: StorageRuntime): BackupSummary {
  if (!storage.backupManager) {
    return BackupSummarySchema.parse({
      backupRootConfigured: false,
      totalBackups: 0,
      latestBackupId: null,
      latestBackupUtcMs: null,
      latestBackupKind: null,
    });
  }
  return BackupSummarySchema.parse(storage.backupManager.getSummary());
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
      schemaVersion: deps.storage.schemaVersion,
      walStatus: deps.storage.getWalStatus(),
      backupSummary: resolveBackupSummary(deps.storage),
    });

    return sendSuccess(request, reply, deps.clock, payload);
  });

  app.get('/api/v1/system/integrity', async (request, reply) => {
    const sqliteQuickCheck = deps.storage.quickCheck();
    const auditVerification = deps.storage.repos.audit.verifyHashChain();
    const walStatus = deps.storage.getWalStatus();
    const backupSummary = resolveBackupSummary(deps.storage);
    const hasStale = deps
      .getWatchlistSymbols()
      .some((sym) => deps.marketAdapter.getProvenance(sym).feedState === 'STALE');

    const status =
      sqliteQuickCheck !== 'ok' || !auditVerification.valid
        ? 'CRITICAL'
        : hasStale
          ? 'DEGRADED'
          : 'OK';

    const payload = SystemIntegrityResponseSchema.parse({
      status,
      sqliteQuickCheck,
      schemaVersion: deps.storage.schemaVersion,
      walStatus,
      auditVerification,
      backupSummary,
    });

    return sendSuccess(request, reply, deps.clock, payload);
  });

  app.get('/api/v1/system/backups', async (request, reply) => {
    const backups = deps.storage.backupManager ? deps.storage.backupManager.listBackups() : [];
    const retentionLimit =
      deps.storage.backupManager?.defaultRetentionLimit ?? DEFAULT_BACKUP_RETENTION_LIMIT;
    const payload = SystemBackupsListResponseSchema.parse({
      backups,
      retentionLimit,
    });
    return sendSuccess(request, reply, deps.clock, payload);
  });

  app.post('/api/v1/system/backups', async (request, reply) => {
    const rateCheck = deps.backupRateLimiter.consume(request.ip || 'owner');
    if (!rateCheck.allowed) {
      reply.header('Retry-After', String(rateCheck.retryAfterSec));
      return sendDomainError(
        request,
        reply,
        'RATE_LIMITED',
        'Backup trigger rate limit exceeded. Try again later.',
        { retryAfterSec: rateCheck.retryAfterSec },
      );
    }

    const parsed = TriggerBackupRequestSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendDomainError(
        request,
        reply,
        'VALIDATION_ERROR',
        'Invalid backup trigger payload.',
        { issues: parsed.error.issues },
      );
    }

    if (!deps.storage.backupManager) {
      return sendDomainError(
        request,
        reply,
        'STORAGE_CRITICAL',
        'Verified backups are unavailable on :memory: storage.',
      );
    }

    try {
      const result = await deps.storage.createVerifiedBackup({
        ...(parsed.data.kind ? { kind: parsed.data.kind } : {}),
        ...(parsed.data.retentionLimit ? { retentionLimit: parsed.data.retentionLimit } : {}),
      });

      deps.storage.repos.audit.append({
        eventType: 'BackupCreated',
        occurredUtcMs: deps.clock.nowUtcMs(),
        source: 'api:system:backups',
        correlationId: String(request.id),
        payload: {
          backupId: result.manifest.backupId,
          kind: result.manifest.kind,
          dbSha256: result.manifest.dbSha256,
          dbByteSize: result.manifest.dbByteSize,
          auditTipSeq: result.manifest.auditTipSeq,
          prunedCount: result.prunedBackupIds.length,
        },
      });

      const payload = TriggerBackupResponseSchema.parse({
        backup: result.manifest,
        verification: result.verification,
        prunedBackupIds: result.prunedBackupIds,
      });

      return sendSuccess(request, reply, deps.clock, payload, { statusCode: 201 });
    } catch (error) {
      return sendDomainError(
        request,
        reply,
        'STORAGE_CRITICAL',
        error instanceof Error ? error.message : 'Verified backup creation failed.',
      );
    }
  });
}
