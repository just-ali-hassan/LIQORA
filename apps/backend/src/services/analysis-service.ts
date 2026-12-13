import {
  DEFAULT_BASELINE_STRATEGY_VERSION,
  buildMtfHtfStructures,
  onCandleClosed as runAnalysisStep,
  type GradedSetup,
  type StrategyVersionSpec,
} from '@liqora/analysis-engine';
import {
  AnalysisSnapshotPayloadSchema,
  SignalRecordSchema,
  WsOverlaysDeltaSchema,
  WsSignalsDeltaSchema,
  type AnalysisSnapshotPayload,
  type Candle,
  type Clock,
  type DataProvenance,
  type SignalRecord,
  type Timeframe,
} from '@liqora/contracts';
import type { HybridMarketDataRouter } from '@liqora/market-data';
import type { StorageRuntime } from '@liqora/storage';
import type { LiqoraEventBus } from './event-bus.js';
import type { CandleRingBuffer } from './ring-buffer.js';
import type { WsHub } from '../ws/hub.js';

const ALL_TIMEFRAMES: readonly Timeframe[] = ['15m', '1h', '4h', '1D'];

const HIGHER_TIMEFRAMES_FOR: Record<Timeframe, readonly Timeframe[]> = {
  '15m': ['1h', '4h', '1D'],
  '1h': ['4h', '1D'],
  '4h': ['1D'],
  '1D': [],
};

function defaultLookbackMs(tf: Timeframe): number {
  switch (tf) {
    case '1D':
      return 90 * 24 * 60 * 60 * 1000;
    case '4h':
      return 21 * 24 * 60 * 60 * 1000;
    case '1h':
      return 7 * 24 * 60 * 60 * 1000;
    case '15m':
      return 4 * 24 * 60 * 60 * 1000;
  }
}

export interface AnalysisServiceDeps {
  readonly clock: Clock;
  readonly storage: StorageRuntime;
  readonly marketAdapter: HybridMarketDataRouter;
  readonly ringBuffer: CandleRingBuffer;
  readonly eventBus: LiqoraEventBus;
  readonly wsHub: WsHub;
}

/**
 * Deterministic analysis orchestrator bridging `MarketDataAdapter`, `CandleRingBuffer`,
 * `@liqora/analysis-engine`, `AnalysisRepo`, `LiqoraEventBus`, and `/ws` (`API.md §5.2–5.3, §7.2`).
 */
export class AnalysisService {
  readonly #deps: AnalysisServiceDeps;
  readonly #lastProcessedCloseByKey = new Map<string, number>();

  constructor(deps: AnalysisServiceDeps) {
    this.#deps = deps;
  }

  getActiveStrategyVersion(): StrategyVersionSpec {
    const strategies = this.#deps.storage.repos.analysis.listStrategies();
    const activeDefault =
      strategies.find((s) => s.isDefault && s.isEnabled && s.activeVersion !== null) ??
      strategies.find((s) => s.isEnabled && s.activeVersion !== null);

    if (!activeDefault?.activeVersion) {
      return DEFAULT_BASELINE_STRATEGY_VERSION;
    }

    return {
      strategyVersionId: activeDefault.activeVersion.id,
      slug: activeDefault.slug,
      versionNumber: activeDefault.activeVersion.versionNumber,
      engineSchemaVersion: activeDefault.activeVersion.engineSchemaVersion,
      params: activeDefault.activeVersion.params,
    };
  }

  /**
   * Resolves honest provenance for a historical persisted signal record against live feed state.
   */
  resolveSignalProvenance = (
    symbol: string,
    storedProvider: string,
    storedIsMock: boolean,
  ): DataProvenance => {
    const current = this.#deps.marketAdapter.getProvenance(symbol);
    if (current.source === storedProvider) {
      return current;
    }
    return {
      source: storedProvider,
      isMock: storedIsMock,
      feedState: current.feedState === 'STALE' ? 'STALE' : 'HEALTHY',
      asOfUtcMs: current.asOfUtcMs,
    };
  };

  /**
   * Handles a newly closed candle emitted by an active market adapter.
   * Preserves feed health boundaries: never upgrades `STALE` or `MARKET_CLOSED` feeds to healthy signals.
   */
  async onClosedCandle(
    rawSymbol: string,
    tf: Timeframe,
    candle: Candle,
    provenance: DataProvenance,
  ): Promise<AnalysisSnapshotPayload | null> {
    if (!candle.isClosed) {
      return null;
    }

    const symbol = rawSymbol.toUpperCase();
    const providerId = provenance.source;
    const dedupKey = `${providerId}:${symbol}:${tf}`;
    const lastClose = this.#lastProcessedCloseByKey.get(dedupKey);
    if (lastClose !== undefined && candle.closeTimeUtcMs <= lastClose) {
      return null;
    }
    this.#lastProcessedCloseByKey.set(dedupKey, candle.closeTimeUtcMs);

    const isHealthy = provenance.feedState === 'HEALTHY';
    return this.evaluateAndPersist({
      symbol,
      tf,
      evaluationNowUtc: candle.closeTimeUtcMs,
      provenance,
      persistSignals: isHealthy,
      emitEvents: true,
      allowNetworkHistory: false,
    });
  }

  /**
   * Fetches or computes the latest deterministic analysis snapshot for `(symbol, tf)`.
   */
  async getLatestSnapshot(
    rawSymbol: string,
    tf: Timeframe,
  ): Promise<AnalysisSnapshotPayload | null> {
    const symbol = rawSymbol.toUpperCase();
    const providerId = this.#deps.marketAdapter.resolveProviderId(symbol);
    const provenance = this.#deps.marketAdapter.getProvenance(symbol);

    const loaded = await this.#loadTimeframeCandles(
      providerId,
      symbol,
      tf,
      this.#deps.clock.nowUtcMs(),
      provenance.feedState === 'HEALTHY',
    );

    if (loaded.length === 0) {
      const cached = this.#deps.storage.repos.analysis.getLatestSnapshot({
        provider: providerId,
        symbol,
        tf,
      });
      if (!cached) {
        return null;
      }
      // Always reflect current degraded feedState honestly if feed is STALE or MARKET_CLOSED
      return AnalysisSnapshotPayloadSchema.parse({
        ...cached,
        provenance,
        ...(provenance.feedState !== 'HEALTHY' ? { activeSignal: null } : {}),
      });
    }

    const lastClosed = [...loaded].reverse().find((c) => c.isClosed);
    const evalNow = lastClosed?.closeTimeUtcMs ?? this.#deps.clock.nowUtcMs();

    return this.evaluateAndPersist({
      symbol,
      tf,
      evaluationNowUtc: evalNow,
      provenance,
      persistSignals: provenance.feedState === 'HEALTHY',
      emitEvents: false,
      allowNetworkHistory: provenance.feedState === 'HEALTHY',
    });
  }

  /**
   * Evaluates deterministic overlays & active signal from already-loaded candles (used by `/snapshots/market`).
   */
  async evaluateKnownWindow(
    rawSymbol: string,
    tf: Timeframe,
    candles: readonly Candle[],
    provenance: DataProvenance,
  ): Promise<AnalysisSnapshotPayload> {
    const symbol = rawSymbol.toUpperCase();
    const lastClosed = [...candles].reverse().find((c) => c.isClosed);
    const evalNow = lastClosed?.closeTimeUtcMs ?? this.#deps.clock.nowUtcMs();

    return this.evaluateAndPersist({
      symbol,
      tf,
      evaluationNowUtc: evalNow,
      provenance,
      explicitTargetCandles: candles,
      persistSignals: provenance.feedState === 'HEALTHY',
      emitEvents: false,
      allowNetworkHistory: false,
    });
  }

  async evaluateAndPersist(options: {
    readonly symbol: string;
    readonly tf: Timeframe;
    readonly evaluationNowUtc: number;
    readonly provenance: DataProvenance;
    readonly explicitTargetCandles?: readonly Candle[];
    readonly persistSignals: boolean;
    readonly emitEvents: boolean;
    readonly allowNetworkHistory: boolean;
  }): Promise<AnalysisSnapshotPayload> {
    const symbol = options.symbol.toUpperCase();
    const providerId = options.provenance.source;
    const strategy = this.getActiveStrategyVersion();

    const candlesByTf: Partial<Record<Timeframe, readonly Candle[]>> = {};

    const targetCandles =
      options.explicitTargetCandles ??
      (await this.#loadTimeframeCandles(
        providerId,
        symbol,
        options.tf,
        options.evaluationNowUtc,
        options.allowNetworkHistory,
      ));
    candlesByTf[options.tf] = targetCandles;

    for (const htf of HIGHER_TIMEFRAMES_FOR[options.tf]) {
      candlesByTf[htf] = await this.#loadTimeframeCandles(
        providerId,
        symbol,
        htf,
        options.evaluationNowUtc,
        options.allowNetworkHistory,
      );
    }

    const htfStructures = buildMtfHtfStructures(
      candlesByTf,
      options.tf,
      strategy,
      options.evaluationNowUtc,
    );

    const step = runAnalysisStep(targetCandles, htfStructures, strategy, options.evaluationNowUtc);

    let activeSignal: SignalRecord | null = null;
    const emittedSignals: Array<{
      signal: SignalRecord;
      eventType: 'SetupDetected' | 'SetupGraded';
    }> = [];

    if (options.persistSignals && options.provenance.feedState === 'HEALTHY') {
      for (const setup of step.setups) {
        const upserted = this.#persistSetup(
          setup,
          symbol,
          options.tf,
          strategy.strategyVersionId,
          step.inputHash,
          options.provenance,
        );
        if (upserted.created || upserted.lifecycleChanged) {
          emittedSignals.push({
            signal: upserted.signal,
            eventType: upserted.created ? 'SetupDetected' : 'SetupGraded',
          });
        }
        if (
          upserted.signal.grade !== 'SKIP' &&
          (upserted.signal.evidence.status === 'PENDING_ENTRY' ||
            upserted.signal.evidence.status === 'ACTIVE')
        ) {
          activeSignal = upserted.signal;
        }
      }
    }

    const snapshotPayload = AnalysisSnapshotPayloadSchema.parse({
      symbol,
      tf: options.tf,
      provenance: options.provenance,
      strategyVersionId: strategy.strategyVersionId,
      evaluationNowUtc: step.evaluationNowUtc,
      inputHash: step.inputHash,
      explanationMode: 'DETERMINISTIC_ONLY',
      atrLatest: step.atrLatest,
      ltfBias: step.ltfBias,
      mtfConfluence: step.mtfConfluence,
      overlays: step.overlays,
      activeSignal,
      grades: step.grades,
      referenceLevels: step.referenceLevels,
    });

    const persistedSnapshot = this.#deps.storage.repos.analysis.saveSnapshot({
      provider: providerId,
      isMock: options.provenance.isMock,
      feedState: options.provenance.feedState,
      symbol,
      tf: options.tf,
      strategyVersionId: strategy.strategyVersionId,
      evaluationNowUtcMs: step.evaluationNowUtc,
      inputHash: step.inputHash,
      snapshot: snapshotPayload,
    });

    if (options.emitEvents) {
      this.#deps.eventBus.emit({
        type: 'OverlaysComputed',
        source: 'analysis-engine',
        payload: {
          symbol,
          tf: options.tf,
          inputHash: step.inputHash,
          overlayCount: step.overlays.length,
          provenance: options.provenance,
        },
      });

      const wsOverlayData = WsOverlaysDeltaSchema.parse({
        symbol,
        tf: options.tf,
        provenance: options.provenance,
        evaluationNowUtc: step.evaluationNowUtc,
        inputHash: step.inputHash,
        explanationMode: 'DETERMINISTIC_ONLY',
        ltfBias: step.ltfBias,
        mtfConfluence: step.mtfConfluence,
        overlays: step.overlays,
        activeSignal,
      });
      this.#deps.wsHub.broadcastDelta(`overlays:${symbol}:${options.tf}`, wsOverlayData);

      for (const item of emittedSignals) {
        this.#deps.eventBus.emit({
          type: item.eventType,
          source: 'analysis-engine',
          payload: {
            signalId: item.signal.id,
            symbol,
            tf: options.tf,
            grade: item.signal.grade,
            direction: item.signal.direction,
            inputHash: item.signal.inputHash,
            provenance: options.provenance,
          },
        });

        const wsSignalData = WsSignalsDeltaSchema.parse({
          eventType: item.eventType,
          provenance: options.provenance,
          signal: item.signal,
        });
        this.#deps.wsHub.broadcastDelta('signals', wsSignalData);
      }
    }

    return persistedSnapshot;
  }

  #persistSetup(
    setup: GradedSetup,
    symbol: string,
    tf: Timeframe,
    strategyVersionId: string,
    inputHash: string,
    provenance: DataProvenance,
  ): { signal: SignalRecord; created: boolean; lifecycleChanged: boolean } {
    const res = this.#deps.storage.repos.analysis.upsertSignal({
      provider: provenance.source,
      isMock: provenance.isMock,
      symbol,
      tf,
      candleOpenUtcMs: setup.candleOpenUtcMs,
      strategyVersionId,
      poiId: setup.poiId,
      direction: setup.direction,
      grade: setup.grade,
      evidence: {
        poiId: setup.poiId,
        poiKind: setup.poiKind,
        poiHighPrice: setup.poiHighPrice,
        poiLowPrice: setup.poiLowPrice,
        checklist: [...setup.checklist],
        passedRulesCount: setup.passedRulesCount,
        mandatoryPassed: setup.mandatoryPassed,
        mtfConfluence: setup.mtfConfluence,
        invalidationRule: setup.invalidationRule,
        explanationMode: 'DETERMINISTIC_ONLY',
        status: setup.status,
        outcome: setup.outcome,
        anchorTimeUtc: setup.anchorTimeUtc,
        confirmedAtUtc: setup.confirmedAtUtc,
        activatedAtUtc: setup.activatedAtUtc,
        completedAtUtc: setup.completedAtUtc,
        invalidatedAtUtc: setup.invalidatedAtUtc,
        expiredAtUtc: setup.expiredAtUtc,
        activeKillzones: [...setup.activeKillzones],
      },
      invalidationPrice: setup.invalidationPrice,
      entryPrice: setup.entryPrice,
      slPrice: setup.slPrice,
      tp1Price: setup.tp1Price,
      tp2Price: setup.tp2Price,
      rrRatio: setup.rrRatio,
      inputHash,
      createdUtcMs: setup.confirmedAtUtc,
      provenance,
    });

    return {
      ...res,
      signal: SignalRecordSchema.parse(res.signal),
    };
  }

  async #loadTimeframeCandles(
    providerId: string,
    symbol: string,
    tf: Timeframe,
    nowUtcMs: number,
    allowNetworkHistory: boolean,
  ): Promise<readonly Candle[]> {
    const buffered = this.#deps.ringBuffer.get(providerId, symbol, tf);
    const closedBuffered = buffered.filter((c) => c.isClosed);
    if (closedBuffered.length >= 20) {
      return buffered;
    }

    const fromUtcMs = Math.max(0, nowUtcMs - defaultLookbackMs(tf));

    if (providerId !== 'mock-seeded') {
      const persisted = this.#deps.storage.repos.candles.queryCandles({
        provider: providerId,
        symbol,
        tf,
        fromUtcMs,
        toUtcMs: nowUtcMs,
        limit: 500,
      });
      if (persisted.length >= closedBuffered.length && persisted.length > 0) {
        this.#deps.ringBuffer.seed(providerId, symbol, tf, persisted);
        for (const c of buffered) {
          this.#deps.ringBuffer.upsertCandle(providerId, symbol, tf, c);
        }
        return this.#deps.ringBuffer.get(providerId, symbol, tf);
      }
    }

    if (providerId === 'mock-seeded' || allowNetworkHistory) {
      try {
        const history = await this.#deps.marketAdapter.getHistory(symbol, tf, {
          fromUtcMs,
          toUtcMs: nowUtcMs,
          limit: 500,
        });
        if (history.length > 0) {
          this.#deps.ringBuffer.seed(providerId, symbol, tf, history);
          for (const c of buffered) {
            this.#deps.ringBuffer.upsertCandle(providerId, symbol, tf, c);
          }
          return this.#deps.ringBuffer.get(providerId, symbol, tf);
        }
      } catch {
        // Fall through to whatever buffered candles exist
      }
    }

    return buffered;
  }
}

export const ANALYSIS_TIMEFRAMES = ALL_TIMEFRAMES;
