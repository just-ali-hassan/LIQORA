import { ulid } from 'ulid';
import {
  BacktestConfigSchema,
  ReplaySessionStateSchema,
  ReplayStepSnapshotSchema,
  type BacktestConfig,
  type BacktestRunDetail,
  type Candle,
  type Clock,
  type CreateBacktestRequest,
  type CreateReplaySessionRequest,
  type DataProvenance,
  type ReplaySessionState,
  type ReplayStepSnapshot,
  type Timeframe,
} from '@liqora/contracts';
import {
  SMC_ICT_BASELINE_RULE_AST,
  buildMtfHtfStructures,
  createReplaySession,
  getReplaySessionState,
  runBacktest,
  stepReplaySession,
  validateStrategyAst,
  type BacktestStrategySpec,
  type ReplaySessionEngine,
} from '@liqora/analysis-engine';
import type { HybridMarketDataRouter } from '@liqora/market-data';
import type { StorageRuntime } from '@liqora/storage';
import type { LiqoraEventBus } from './event-bus.js';

const HIGHER_TIMEFRAMES_FOR: Record<Timeframe, readonly Timeframe[]> = {
  '15m': ['1h', '4h', '1D'],
  '1h': ['4h', '1D'],
  '4h': ['1D'],
  '1D': [],
};

const MAX_CACHED_REPLAY_SESSIONS = 32;

function htfLookbackMs(tf: Timeframe): number {
  switch (tf) {
    case '1D':
      return 90 * 24 * 60 * 60 * 1000;
    case '4h':
      return 30 * 24 * 60 * 60 * 1000;
    case '1h':
      return 14 * 24 * 60 * 60 * 1000;
    case '15m':
      return 7 * 24 * 60 * 60 * 1000;
  }
}

export type BacktestServiceErrorCode = 'NOT_FOUND' | 'VALIDATION_ERROR' | 'FEED_STALE';

export class BacktestServiceError extends Error {
  readonly code: BacktestServiceErrorCode;

  constructor(code: BacktestServiceErrorCode, message: string) {
    super(message);
    this.name = 'BacktestServiceError';
    this.code = code;
  }
}

export interface BacktestServiceDeps {
  readonly clock: Clock;
  readonly storage: StorageRuntime;
  readonly marketAdapter: HybridMarketDataRouter;
  readonly eventBus: LiqoraEventBus;
  readonly getWatchlistSymbols: () => readonly string[];
}

interface ResolvedStrategyContext {
  readonly strategyId: string;
  readonly strategyVersion: number;
  readonly strategyHash: string;
  readonly spec: BacktestStrategySpec;
}

interface LoadedSimulationCandles {
  readonly provider: string;
  readonly isMock: boolean;
  readonly provenance: DataProvenance;
  readonly candles: Candle[];
  readonly candlesByTf: Partial<Record<Timeframe, readonly Candle[]>>;
  readonly priceScale: number;
  readonly qtyScale: number;
}

/**
 * Orchestrates deterministic historical backtests and Bar-by-Bar Replay sessions
 * against stored SQLite historical candles (with deterministic mock fallback when in mock mode).
 */
export class BacktestService {
  readonly #deps: BacktestServiceDeps;
  readonly #replayCache = new Map<
    string,
    { engine: ReplaySessionEngine; provenance: DataProvenance }
  >();

  constructor(deps: BacktestServiceDeps) {
    this.#deps = deps;
  }

  #assertKnownSymbol(rawSymbol: string): string {
    const symbol = rawSymbol.trim().toUpperCase();
    const known = new Set([
      ...this.#deps.getWatchlistSymbols().map((s) => s.toUpperCase()),
      ...this.#deps.storage.repos.instruments.list().map((i) => i.symbol.toUpperCase()),
    ]);
    if (!known.has(symbol)) {
      throw new BacktestServiceError('NOT_FOUND', `Unknown symbol: ${symbol}`);
    }
    return symbol;
  }

  #resolveStrategy(strategyVersionId: string): ResolvedStrategyContext {
    const version = this.#deps.storage.repos.strategies.getVersionById(strategyVersionId);
    if (!version) {
      throw new BacktestServiceError(
        'NOT_FOUND',
        `Strategy version '${strategyVersionId}' not found.`,
      );
    }

    const parent = this.#deps.storage.repos.strategies.getStrategyById(version.strategyId);
    if (!parent) {
      throw new BacktestServiceError(
        'NOT_FOUND',
        `Parent strategy '${version.strategyId}' not found.`,
      );
    }

    const rawAst =
      parent.isDefault && version.ruleAst['kind'] !== 'strategy_rule_ast'
        ? (SMC_ICT_BASELINE_RULE_AST as unknown as Record<string, unknown>)
        : version.ruleAst;

    const validation = validateStrategyAst(rawAst, version.params);
    if (!validation.valid || !validation.document || !validation.strategyHash) {
      throw new BacktestServiceError(
        'VALIDATION_ERROR',
        `Strategy version '${strategyVersionId}' has invalid Rule AST.`,
      );
    }

    return {
      strategyId: parent.id,
      strategyVersion: version.versionNumber,
      strategyHash: validation.strategyHash,
      spec: {
        strategyVersionId: version.id,
        slug: parent.slug,
        versionNumber: version.versionNumber,
        engineSchemaVersion: version.engineSchemaVersion,
        params: version.params,
        ruleAst: validation.document,
      },
    };
  }

  async #loadSimulationCandles(
    symbol: string,
    tf: Timeframe,
    startUtcMs: number,
    endUtcMs: number,
  ): Promise<LoadedSimulationCandles> {
    const providerId = this.#deps.marketAdapter.resolveProviderId(symbol);
    const liveProvenance = this.#deps.marketAdapter.getProvenance(symbol);
    const instrument =
      providerId !== 'mock-seeded'
        ? this.#deps.storage.repos.instruments.get(providerId, symbol)
        : (this.#deps.storage.repos.instruments.list().find((i) => i.symbol === symbol) ?? null);

    const priceScale = instrument?.priceScale ?? 2;
    const qtyScale = instrument?.qtyScale ?? 4;

    const candlesByTf: Partial<Record<Timeframe, readonly Candle[]>> = {};
    let targetCandles: Candle[];
    let isMock: boolean;

    if (providerId !== 'mock-seeded') {
      isMock = false;
      targetCandles = this.#deps.storage.repos.candles.queryCandles({
        provider: providerId,
        symbol,
        tf,
        fromUtcMs: startUtcMs,
        toUtcMs: endUtcMs,
      });

      if (targetCandles.length === 0) {
        throw new BacktestServiceError(
          'FEED_STALE',
          `No stored historical SQLite candles available for ${symbol} ${tf} in requested window.`,
        );
      }

      candlesByTf[tf] = targetCandles;
      for (const htf of HIGHER_TIMEFRAMES_FOR[tf]) {
        candlesByTf[htf] = this.#deps.storage.repos.candles.queryCandles({
          provider: providerId,
          symbol,
          tf: htf,
          fromUtcMs: Math.max(0, startUtcMs - htfLookbackMs(htf)),
          toUtcMs: endUtcMs,
        });
      }
    } else {
      isMock = true;
      targetCandles = await this.#deps.marketAdapter.mockAdapter.getHistory(symbol, tf, {
        fromUtcMs: startUtcMs,
        toUtcMs: endUtcMs,
        limit: 1000,
      });
      candlesByTf[tf] = targetCandles;
      for (const htf of HIGHER_TIMEFRAMES_FOR[tf]) {
        candlesByTf[htf] = await this.#deps.marketAdapter.mockAdapter.getHistory(symbol, htf, {
          fromUtcMs: Math.max(0, startUtcMs - htfLookbackMs(htf)),
          toUtcMs: endUtcMs,
          limit: 1000,
        });
      }
    }

    const asOfUtcMs = targetCandles.at(-1)?.closeTimeUtcMs ?? liveProvenance.asOfUtcMs;

    return {
      provider: providerId,
      isMock,
      provenance: {
        source: providerId,
        isMock,
        feedState: liveProvenance.feedState,
        asOfUtcMs,
      },
      candles: targetCandles,
      candlesByTf,
      priceScale,
      qtyScale,
    };
  }

  async runAndPersistBacktest(
    request: CreateBacktestRequest,
    audit: { readonly source: string; readonly correlationId?: string },
  ): Promise<BacktestRunDetail> {
    const symbol = this.#assertKnownSymbol(request.symbol);
    const strategy = this.#resolveStrategy(request.strategyVersionId);
    const loaded = await this.#loadSimulationCandles(
      symbol,
      request.tf,
      request.startUtcMs,
      request.endUtcMs,
    );

    const htfStructures = buildMtfHtfStructures(
      loaded.candlesByTf,
      request.tf,
      strategy.spec,
      request.endUtcMs,
    );

    const config: BacktestConfig = BacktestConfigSchema.parse({
      strategyVersionId: request.strategyVersionId,
      symbol,
      tf: request.tf,
      startUtcMs: request.startUtcMs,
      endUtcMs: request.endUtcMs,
      initialBalance: request.initialBalance,
      riskPerTradePct: request.riskPerTradePct,
      maxConcurrentPositions: request.maxConcurrentPositions,
      minGrade: request.minGrade,
      priceScale: loaded.priceScale,
      qtyScale: loaded.qtyScale,
      costModel: request.costModel,
    });

    const result = runBacktest({
      candles: loaded.candles,
      htfStructures,
      strategyVersion: strategy.spec,
      config,
    });

    const saved = this.#deps.storage.repos.backtests.saveBacktestRun({
      strategyId: strategy.strategyId,
      strategyVersionId: request.strategyVersionId,
      strategyVersion: strategy.strategyVersion,
      strategyHash: strategy.strategyHash,
      provider: loaded.provider,
      isMock: loaded.isMock,
      feedState: loaded.provenance.feedState,
      config,
      result,
      audit,
    });

    this.#deps.eventBus.emit({
      type: 'BacktestRunCompleted',
      source: audit.source,
      correlationId: audit.correlationId ?? saved.id,
      payload: {
        mode: 'PAPER_SIMULATED',
        backtestRunId: saved.id,
        strategyVersionId: saved.strategyVersionId,
        symbol: saved.symbol,
        tf: saved.tf,
        isMock: saved.isMock,
        provider: saved.provider,
        runHash: saved.runHash,
        tradeCount: saved.tradeCount,
        netPnl: saved.netPnl,
      },
    });

    return saved;
  }

  async createReplaySession(
    request: CreateReplaySessionRequest,
    audit: { readonly source: string; readonly correlationId?: string },
  ): Promise<ReplaySessionState> {
    const symbol = this.#assertKnownSymbol(request.symbol);
    const strategy = this.#resolveStrategy(request.strategyVersionId);
    const loaded = await this.#loadSimulationCandles(
      symbol,
      request.tf,
      request.startUtcMs,
      request.endUtcMs,
    );

    const htfStructures = buildMtfHtfStructures(
      loaded.candlesByTf,
      request.tf,
      strategy.spec,
      request.endUtcMs,
    );

    const config: BacktestConfig = BacktestConfigSchema.parse({
      strategyVersionId: request.strategyVersionId,
      symbol,
      tf: request.tf,
      startUtcMs: request.startUtcMs,
      endUtcMs: request.endUtcMs,
      initialBalance: request.initialBalance,
      riskPerTradePct: request.riskPerTradePct,
      maxConcurrentPositions: request.maxConcurrentPositions,
      minGrade: request.minGrade,
      priceScale: loaded.priceScale,
      qtyScale: loaded.qtyScale,
      costModel: request.costModel,
    });

    const nowUtcMs = this.#deps.clock.nowUtcMs();
    const sessionId = ulid(nowUtcMs);
    const paperAccountId = ulid(nowUtcMs);

    const engine = createReplaySession({
      sessionId,
      paperAccountId,
      candles: loaded.candles,
      htfStructures,
      strategyVersion: strategy.spec,
      config,
    });

    const state = getReplaySessionState(engine);
    const persisted = this.#deps.storage.repos.paper.createReplaySessionRecord({
      sessionId: engine.sessionId,
      paperAccount: {
        id: engine.paperAccountId,
        name: engine.ledger.name,
        mode: 'PAPER_SIMULATED',
        baseCurrency: engine.ledger.baseCurrency,
        initialBalance: config.initialBalance,
        currentBalance: config.initialBalance,
        equity: config.initialBalance,
        unrealizedPnl: '0.00',
        realizedPnl: '0.00',
        usedMargin: '0.00',
        freeMargin: config.initialBalance,
        openRiskAmount: '0.00',
        openRiskPct: 0,
        consecutiveLosses: 0,
        dailyRealizedPnl: '0.00',
        dailyLossPct: 0,
        dailyTradeCount: 0,
        dailyWindowDateUtc: engine.ledger.dailyWindowDateUtc,
        tiltLocked: false,
        tiltLockReason: null,
        isReplay: true,
        createdUtcMs: engine.ledger.createdUtcMs,
        updatedUtcMs: engine.ledger.updatedUtcMs,
      },
      strategyVersionId: request.strategyVersionId,
      provider: loaded.provider,
      isMock: loaded.isMock,
      config: engine.config,
      totalBars: state.totalBars,
      runHash: engine.runHash,
      audit,
    });

    this.#cacheReplayEngine(sessionId, engine, loaded.provenance);

    this.#deps.eventBus.emit({
      type: 'ReplaySessionCreated',
      source: audit.source,
      correlationId: audit.correlationId ?? sessionId,
      payload: {
        mode: 'PAPER_SIMULATED',
        sessionId,
        paperAccountId,
        symbol,
        tf: request.tf,
        isMock: loaded.isMock,
        provider: loaded.provider,
        totalBars: state.totalBars,
      },
    });

    return ReplaySessionStateSchema.parse({
      ...persisted.state,
      mode: 'PAPER_SIMULATED',
      provenance: loaded.provenance,
    });
  }

  async getReplaySession(sessionId: string): Promise<ReplaySessionState | null> {
    const cached = this.#replayCache.get(sessionId);
    if (cached) {
      const state = getReplaySessionState(cached.engine);
      return ReplaySessionStateSchema.parse({
        ...state,
        mode: 'PAPER_SIMULATED',
        provenance: cached.provenance,
        ...(state.lastSnapshot
          ? {
              lastSnapshot: {
                ...state.lastSnapshot,
                mode: 'PAPER_SIMULATED',
                provenance: cached.provenance,
              },
            }
          : {}),
      });
    }

    const persisted = this.#deps.storage.repos.paper.getReplaySessionRecord(sessionId);
    return persisted ? persisted.state : null;
  }

  async stepReplaySession(
    sessionId: string,
    steps: number,
    audit: { readonly source: string; readonly correlationId?: string },
  ): Promise<{
    readonly mode: 'PAPER_SIMULATED';
    readonly provenance: DataProvenance;
    readonly session: ReplaySessionState;
    readonly snapshots: readonly ReplayStepSnapshot[];
    readonly latestSnapshot: ReplayStepSnapshot;
  }> {
    let cached = this.#replayCache.get(sessionId);

    if (!cached) {
      const persisted = this.#deps.storage.repos.paper.getReplaySessionRecord(sessionId);
      if (!persisted) {
        throw new BacktestServiceError('NOT_FOUND', `Replay session '${sessionId}' not found.`);
      }
      const strategy = this.#resolveStrategy(persisted.config.strategyVersionId);
      const loaded = await this.#loadSimulationCandles(
        persisted.config.symbol,
        persisted.config.tf,
        persisted.config.startUtcMs,
        persisted.config.endUtcMs,
      );
      const htfStructures = buildMtfHtfStructures(
        loaded.candlesByTf,
        persisted.config.tf,
        strategy.spec,
        persisted.config.endUtcMs,
      );
      let engine = createReplaySession({
        sessionId: persisted.state.id,
        paperAccountId: persisted.state.paperAccountId,
        candles: loaded.candles,
        htfStructures,
        strategyVersion: strategy.spec,
        config: persisted.config,
      });
      if (persisted.state.currentBarIndex >= 0) {
        const caughtUp = stepReplaySession(engine, persisted.state.currentBarIndex + 1);
        engine = caughtUp.session;
      }
      cached = { engine, provenance: loaded.provenance };
      this.#cacheReplayEngine(sessionId, engine, loaded.provenance);
    }

    if (cached.engine.candles.length === 0) {
      throw new BacktestServiceError(
        'VALIDATION_ERROR',
        'Replay session contains zero closed candles in the configured time window.',
      );
    }

    const stepped = stepReplaySession(cached.engine, steps);
    this.#cacheReplayEngine(sessionId, stepped.session, cached.provenance);

    const stampedSnapshots = stepped.snapshots.map((snap) =>
      ReplayStepSnapshotSchema.parse({
        ...snap,
        mode: 'PAPER_SIMULATED',
        provenance: {
          ...cached.provenance,
          asOfUtcMs: snap.evaluationNowUtc,
        },
      }),
    );

    const stampedLatest = ReplayStepSnapshotSchema.parse({
      ...stepped.latestSnapshot,
      mode: 'PAPER_SIMULATED',
      provenance: {
        ...cached.provenance,
        asOfUtcMs: stepped.latestSnapshot.evaluationNowUtc,
      },
    });

    const nextState = getReplaySessionState(stepped.session);
    this.#deps.storage.repos.paper.updateReplaySessionStep({
      sessionId,
      paperAccount: stampedLatest.paperAccount,
      currentBarIndex: nextState.currentBarIndex,
      status: nextState.status,
      runHash: nextState.runHash,
      lastSnapshot: stampedLatest,
      audit,
    });

    const sessionResponse = ReplaySessionStateSchema.parse({
      ...nextState,
      mode: 'PAPER_SIMULATED',
      provenance: {
        ...cached.provenance,
        asOfUtcMs: stampedLatest.evaluationNowUtc,
      },
      lastSnapshot: stampedLatest,
    });

    this.#deps.eventBus.emit({
      type: 'ReplaySessionStepped',
      source: audit.source,
      correlationId: audit.correlationId ?? sessionId,
      payload: {
        mode: 'PAPER_SIMULATED',
        sessionId,
        barIndex: nextState.currentBarIndex,
        totalBars: nextState.totalBars,
        status: nextState.status,
        runHash: nextState.runHash,
      },
    });

    return {
      mode: 'PAPER_SIMULATED',
      provenance: {
        ...cached.provenance,
        asOfUtcMs: stampedLatest.evaluationNowUtc,
      },
      session: sessionResponse,
      snapshots: stampedSnapshots,
      latestSnapshot: stampedLatest,
    };
  }

  #cacheReplayEngine(
    sessionId: string,
    engine: ReplaySessionEngine,
    provenance: DataProvenance,
  ): void {
    if (this.#replayCache.has(sessionId)) {
      this.#replayCache.delete(sessionId);
    } else if (this.#replayCache.size >= MAX_CACHED_REPLAY_SESSIONS) {
      const oldestKey = this.#replayCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.#replayCache.delete(oldestKey);
      }
    }
    this.#replayCache.set(sessionId, { engine, provenance });
  }
}
