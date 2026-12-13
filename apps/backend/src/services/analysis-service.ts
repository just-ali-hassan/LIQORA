import {
  SMC_ICT_BASELINE_RULE_AST,
  SMC_ICT_BASELINE_STRATEGY_DSL_SPEC,
  buildChartOverlays,
  buildMtfHtfStructures,
  evaluateStrategyAstOnAnalysis,
  onCandleClosed as runAnalysisStep,
  resolveSmcParams,
  trackSetupLifecycle,
  toScaledCandles,
  parseDecimalToScaledBigInt,
  INTERNAL_PRICE_SCALE,
  validateStrategyAst,
  type GradedSetup,
  type StrategyVersionSpec,
} from '@liqora/analysis-engine';
import {
  AnalysisSnapshotPayloadSchema,
  SignalRecordSchema,
  WsOverlaysDeltaSchema,
  WsSignalsDeltaSchema,
  type AnalysisSnapshotPayload,
  type AstSetupEvaluation,
  type Candle,
  type ChecklistItem,
  type Clock,
  type DataProvenance,
  type SignalEvidence,
  type SignalRecord,
  type StrategyDslDocument,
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

export interface ActiveStrategyVersion extends StrategyVersionSpec {
  readonly isDefault: boolean;
  readonly ruleAst: StrategyDslDocument;
}

function buildAstChecklist(
  astSetup: AstSetupEvaluation,
  baselineSetup: GradedSetup | undefined,
): readonly ChecklistItem[] {
  if (baselineSetup) {
    return baselineSetup.checklist.map((item) => {
      if (item.ruleKey === 'MIN_RR_SATISFIED') {
        return {
          ...item,
          passed: astSetup.rootPassed && astSetup.rrRatio > 0,
          reason: astSetup.rootTrace.reason,
        };
      }
      return item;
    });
  }

  return [
    {
      ruleKey: 'HTF_BIAS_ALIGNED',
      gateType: 'MANDATORY',
      passed: astSetup.rootPassed,
      reason: astSetup.rootTrace.reason,
      evidenceRefIds:
        astSetup.rootTrace.evidenceRefIds.length > 0
          ? [...astSetup.rootTrace.evidenceRefIds]
          : [astSetup.poiId],
    },
    {
      ruleKey: 'LIQUIDITY_SWEEP',
      gateType: 'CONFLUENCE',
      passed: astSetup.passedConfluenceCount > 0,
      reason: `${astSetup.passedConfluenceCount}/${astSetup.totalConfluenceCount} AST confluence rule(s) confirmed`,
      evidenceRefIds: [astSetup.poiId],
    },
    {
      ruleKey: 'DISPLACEMENT_STRUCTURE',
      gateType: 'CONFLUENCE',
      passed: astSetup.rootPassed,
      reason: astSetup.rootPassed ? 'Custom AST root gate passed' : 'Custom AST root gate not met',
      evidenceRefIds: [astSetup.poiId],
    },
    {
      ruleKey: 'UNMITIGATED_POI',
      gateType: 'MANDATORY',
      passed: astSetup.poiKind !== 'NONE',
      reason: `POI ${astSetup.poiId} (${astSetup.poiKind})`,
      evidenceRefIds: [astSetup.poiId],
    },
    {
      ruleKey: 'ACTIVE_KILLZONE',
      gateType: 'CONFLUENCE',
      passed: astSetup.confluenceResults.some((c) => c.passed),
      reason: 'Evaluated by custom strategy AST rules',
      evidenceRefIds: [astSetup.poiId],
    },
    {
      ruleKey: 'MIN_RR_SATISFIED',
      gateType: 'MANDATORY',
      passed: astSetup.rrRatio > 0 && astSetup.rootPassed,
      reason: `R:R ${astSetup.rrRatio.toFixed(2)}`,
      evidenceRefIds: [astSetup.poiId],
    },
  ];
}

/**
 * Deterministic analysis orchestrator bridging `MarketDataAdapter`, `CandleRingBuffer`,
 * `@liqora/analysis-engine`, `AnalysisRepo`, `StrategyRepo`, `LiqoraEventBus`, and `/ws` (`API.md §5.2–5.3, §7.2`).
 */
export class AnalysisService {
  readonly #deps: AnalysisServiceDeps;
  readonly #lastProcessedCloseByKey = new Map<string, number>();

  constructor(deps: AnalysisServiceDeps) {
    this.#deps = deps;
  }

  getActiveStrategyVersion(): ActiveStrategyVersion {
    const active = this.#deps.storage.repos.strategies.getActiveStrategy();
    if (!active || !active.activeVersion) {
      return {
        ...SMC_ICT_BASELINE_STRATEGY_DSL_SPEC,
        isDefault: true,
      };
    }

    if (active.isDefault) {
      return {
        strategyVersionId: active.activeVersion.id,
        slug: active.slug,
        versionNumber: active.activeVersion.versionNumber,
        engineSchemaVersion: active.activeVersion.engineSchemaVersion,
        params: active.activeVersion.params,
        isDefault: true,
        ruleAst: SMC_ICT_BASELINE_RULE_AST,
      };
    }

    const validation = validateStrategyAst(
      active.activeVersion.ruleAst,
      active.activeVersion.params,
    );
    if (!validation.valid || !validation.document) {
      return {
        ...SMC_ICT_BASELINE_STRATEGY_DSL_SPEC,
        isDefault: true,
      };
    }

    return {
      strategyVersionId: active.activeVersion.id,
      slug: active.slug,
      versionNumber: active.activeVersion.versionNumber,
      engineSchemaVersion: active.activeVersion.engineSchemaVersion,
      params: active.activeVersion.params,
      isDefault: false,
      ruleAst: validation.document,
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
      const activeStrategy = this.getActiveStrategyVersion();
      const cached = this.#deps.storage.repos.analysis.getLatestSnapshot({
        provider: providerId,
        symbol,
        tf,
        strategyVersionId: activeStrategy.strategyVersionId,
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

    let effectiveSetups: readonly GradedSetup[] = step.setups;
    let effectiveOverlays = step.overlays;
    let effectiveGrades = step.grades;
    let effectiveInputHash = step.inputHash;
    const astTraceByKey = new Map<string, NonNullable<SignalEvidence['strategyAstTrace']>>();

    if (!strategy.isDefault) {
      const astEval = evaluateStrategyAstOnAnalysis({
        candles: targetCandles,
        htfStructures,
        analysis: step,
        strategyVersion: strategy,
        ruleAst: strategy.ruleAst,
        tf: options.tf,
      });

      const resolvedParams = resolveSmcParams(strategy.params);
      const causalCandles = targetCandles
        .filter((c) => c.isClosed && c.closeTimeUtcMs <= step.evaluationNowUtc)
        .slice()
        .sort((a, b) => a.openTimeUtcMs - b.openTimeUtcMs || a.closeTimeUtcMs - b.closeTimeUtcMs);
      const scaledBars = toScaledCandles(causalCandles, resolvedParams.priceScale);
      const barIdxByCloseUtc = new Map<number, number>();
      for (const b of scaledBars) {
        barIdxByCloseUtc.set(b.closeTimeUtcMs, b.index);
      }
      const baselineByKey = new Map<string, GradedSetup>();
      for (const bs of step.setups) {
        baselineByKey.set(`${bs.poiId}:${bs.direction}`, bs);
      }

      effectiveSetups = astEval.evaluatedSetups.map((astSetup) => {
        const key = `${astSetup.poiId}:${astSetup.direction}`;
        const baselineSetup = baselineByKey.get(key);
        const confirmBarIdx =
          barIdxByCloseUtc.get(astSetup.confirmedAtUtc) ?? Math.max(0, scaledBars.length - 1);
        const lifecycle =
          scaledBars.length > 0
            ? trackSetupLifecycle({
                direction: astSetup.direction,
                entryScaled: parseDecimalToScaledBigInt(astSetup.entryPrice, INTERNAL_PRICE_SCALE),
                slScaled: parseDecimalToScaledBigInt(astSetup.slPrice, INTERNAL_PRICE_SCALE),
                tp1Scaled: parseDecimalToScaledBigInt(astSetup.tp1Price, INTERNAL_PRICE_SCALE),
                tp2Scaled:
                  astSetup.tp2Price !== null
                    ? parseDecimalToScaledBigInt(astSetup.tp2Price, INTERNAL_PRICE_SCALE)
                    : null,
                invalidationScaled: parseDecimalToScaledBigInt(
                  astSetup.invalidationPrice,
                  INTERNAL_PRICE_SCALE,
                ),
                confirmBarIndex: confirmBarIdx,
                maxSetupAgeBars: resolvedParams.maxSetupAgeBars,
                bars: scaledBars,
              })
            : {
                status: 'PENDING_ENTRY' as const,
                outcome: null,
                activatedAtUtc: null,
                completedAtUtc: null,
                invalidatedAtUtc: null,
                expiredAtUtc: null,
              };

        const checklist = buildAstChecklist(astSetup, baselineSetup);
        astTraceByKey.set(key, {
          strategyHash: astEval.strategyHash,
          rootPassed: astSetup.rootPassed,
          passedConfluenceCount: astSetup.passedConfluenceCount,
          totalConfluenceCount: astSetup.totalConfluenceCount,
          rootReason: astSetup.rootTrace.reason,
          confluenceResults: astSetup.confluenceResults.map((c) => ({
            key: c.key,
            label: c.label,
            passed: c.passed,
            reason: c.trace.reason,
          })),
        });

        return {
          id: astSetup.setupId,
          poiId: astSetup.poiId,
          poiKind: astSetup.poiKind,
          poiHighPrice: baselineSetup?.poiHighPrice ?? null,
          poiLowPrice: baselineSetup?.poiLowPrice ?? null,
          direction: astSetup.direction,
          grade: astSetup.grade,
          checklist,
          passedRulesCount: checklist.filter((c) => c.passed).length,
          mandatoryPassed: astSetup.rootPassed,
          entryPrice: astSetup.entryPrice,
          slPrice: astSetup.slPrice,
          tp1Price: astSetup.tp1Price,
          tp2Price: astSetup.tp2Price,
          invalidationPrice: astSetup.invalidationPrice,
          invalidationRule: astSetup.invalidationRule,
          rrRatio: astSetup.rrRatio,
          mtfConfluence: baselineSetup?.mtfConfluence ?? step.mtfConfluence,
          explanationMode: 'DETERMINISTIC_ONLY',
          status: lifecycle.status,
          outcome: lifecycle.outcome,
          candleOpenUtcMs:
            baselineSetup?.candleOpenUtcMs ??
            scaledBars[confirmBarIdx]?.openTimeUtcMs ??
            astSetup.anchorTimeUtc,
          anchorTimeUtc: astSetup.anchorTimeUtc,
          confirmedAtUtc: astSetup.confirmedAtUtc,
          activatedAtUtc: lifecycle.activatedAtUtc,
          completedAtUtc: lifecycle.completedAtUtc,
          invalidatedAtUtc: lifecycle.invalidatedAtUtc,
          expiredAtUtc: lifecycle.expiredAtUtc,
          activeKillzones: baselineSetup?.activeKillzones ?? [],
        };
      });

      effectiveGrades = effectiveSetups.map((s) => s.grade);
      effectiveInputHash = astEval.inputHash;
      effectiveOverlays = buildChartOverlays({
        orderBlocks: step.orderBlocks,
        fairValueGaps: step.fairValueGaps,
        liquidityPools: step.liquidityPools,
        structureBreaks: step.structureBreaks,
        killzoneWindows: step.killzoneWindows,
        activeKillzoneSpans: step.killzoneWindows.filter(
          (kz) => kz.startUtcMs <= step.evaluationNowUtc && kz.endUtcMs >= step.evaluationNowUtc,
        ),
        liquiditySweeps: step.liquiditySweeps,
        setups: effectiveSetups,
        params: resolvedParams,
        lastBarCloseUtcMs: step.evaluationNowUtc,
      });
    }

    let activeSignal: SignalRecord | null = null;
    const emittedSignals: Array<{
      signal: SignalRecord;
      eventType: 'SetupDetected' | 'SetupGraded';
    }> = [];

    if (options.persistSignals && options.provenance.feedState === 'HEALTHY') {
      for (const setup of effectiveSetups) {
        const astTrace = astTraceByKey.get(`${setup.poiId}:${setup.direction}`);
        const upserted = this.#persistSetup(
          setup,
          symbol,
          options.tf,
          strategy.strategyVersionId,
          effectiveInputHash,
          options.provenance,
          astTrace,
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
      inputHash: effectiveInputHash,
      explanationMode: 'DETERMINISTIC_ONLY',
      atrLatest: step.atrLatest,
      ltfBias: step.ltfBias,
      mtfConfluence: step.mtfConfluence,
      overlays: effectiveOverlays,
      activeSignal,
      grades: effectiveGrades,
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
      inputHash: effectiveInputHash,
      snapshot: snapshotPayload,
    });

    if (options.emitEvents) {
      this.#deps.eventBus.emit({
        type: 'OverlaysComputed',
        source: 'analysis-engine',
        payload: {
          symbol,
          tf: options.tf,
          inputHash: effectiveInputHash,
          overlayCount: effectiveOverlays.length,
          provenance: options.provenance,
        },
      });

      const wsOverlayData = WsOverlaysDeltaSchema.parse({
        symbol,
        tf: options.tf,
        provenance: options.provenance,
        evaluationNowUtc: step.evaluationNowUtc,
        inputHash: effectiveInputHash,
        explanationMode: 'DETERMINISTIC_ONLY',
        ltfBias: step.ltfBias,
        mtfConfluence: step.mtfConfluence,
        overlays: effectiveOverlays,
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
    strategyAstTrace?: SignalEvidence['strategyAstTrace'],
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
        ...(strategyAstTrace ? { strategyAstTrace } : {}),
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
