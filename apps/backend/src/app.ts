import path from 'node:path';
import fastify, { type FastifyInstance } from 'fastify';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import websocket from '@fastify/websocket';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod';
import type { DestinationStream } from 'pino';
import type { Clock, DataProvenance, MockScenario, Timeframe } from '@liqora/contracts';
import {
  AiExplanationService,
  GeminiProvider,
  OllamaProvider,
  type AiFetchFn,
  type CircuitBreakerOptions,
} from '@liqora/ai-layer';
import {
  BinancePublicAdapter,
  HybridMarketDataRouter,
  MockMarketDataAdapter,
  STARTER_WATCHLIST_SYMBOLS,
  type BinancePublicAdapterOptions,
} from '@liqora/market-data';
import { bootStorage, resolveDataDir, type StorageRuntime } from '@liqora/storage';
import {
  isLoopbackHost,
  loadBackendConfig,
  resolveBackendGeminiApiKey,
  resolveBackendPinHash,
  resolveBackendTelegramConfig,
  type BackendConfig,
} from './config.js';
import { createBackendLogger } from './logger.js';
import { buildErrorEnvelope, registerSecurityHooks } from './plugins/security.js';
import { resolveDefaultWebDistDir, tryServeStaticWeb } from './plugins/static-web.js';
import { registerAlertRoutes } from './routes/alerts.js';
import { registerAnalysisRoutes } from './routes/analysis.js';
import { registerAuditRoutes } from './routes/audit.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerBacktestReplayRoutes } from './routes/backtest-replay.js';
import { registerExecutionRoutes } from './routes/execution.js';
import { registerJournalRoutes } from './routes/journal.js';
import { registerMarketRoutes } from './routes/market.js';
import { registerPaperRoutes } from './routes/paper.js';
import { registerSafetyRoutes } from './routes/safety.js';
import { registerSettingsRoutes } from './routes/settings.js';
import { registerStrategyRoutes } from './routes/strategies.js';
import { registerSystemRoutes } from './routes/system.js';
import { registerTurboRoutes } from './routes/turbo.js';
import { AlertDispatcher, type ChannelRateLimitConfig } from './services/alert-dispatcher.js';
import { AnalysisService } from './services/analysis-service.js';
import { AuthService } from './services/auth-service.js';
import { BacktestService } from './services/backtest-service.js';
import { LiqoraEventBus } from './services/event-bus.js';
import { ExecutionService, type ExecutionServiceOptions } from './services/execution-service.js';
import { PaperService } from './services/paper-service.js';
import { SlidingWindowRateLimiter } from './services/rate-limiter.js';
import { CandleRingBuffer } from './services/ring-buffer.js';
import {
  TelegramOutboundClient,
  type TelegramDelayFn,
  type TelegramFetchFn,
} from './services/telegram-client.js';
import { TurboService, type TurboServiceOptions } from './services/turbo-service.js';
import { WsHub } from './ws/hub.js';

export interface CreateBackendAiOptions {
  readonly geminiApiKey?: string;
  readonly geminiModel?: string;
  readonly geminiBaseUrl?: string;
  readonly ollamaBaseUrl?: string;
  readonly ollamaModel?: string;
  readonly requestTimeoutMs?: number;
  readonly dailyCallCap?: number;
  readonly fetchFn?: AiFetchFn;
  readonly circuitBreaker?: Omit<CircuitBreakerOptions, 'clock'>;
}

export interface CreateBackendTelegramOptions {
  readonly botToken?: string;
  readonly chatId?: string;
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
  readonly maxAttempts?: number;
  readonly retryDelayMs?: number;
  readonly fetchFn?: TelegramFetchFn;
  readonly delayFn?: TelegramDelayFn;
}

export interface CreateBackendAlertDispatcherOptions {
  readonly defaultCooldownMs?: number;
  readonly telegramRateLimit?: ChannelRateLimitConfig;
}

export interface CreateBackendAppOptions {
  config?: BackendConfig;
  configOverrides?: Partial<BackendConfig>;
  pinHash?: string;
  clock?: Clock;
  dbPath?: string;
  migrationsDir?: string;
  backupDir?: string;
  attachmentsDir?: string;
  scenario?: MockScenario;
  loggerDestination?: DestinationStream;
  enableMockTicker?: boolean;
  mockTickIntervalMs?: number;
  binanceAdapterOptions?: BinancePublicAdapterOptions;
  aiOptions?: CreateBackendAiOptions;
  telegramOptions?: CreateBackendTelegramOptions;
  alertDispatcherOptions?: CreateBackendAlertDispatcherOptions;
  executionOptions?: ExecutionServiceOptions;
  turboOptions?: TurboServiceOptions;
  webDistDir?: string | false;
}

export interface BackendAppHandle {
  readonly app: FastifyInstance;
  readonly config: BackendConfig;
  readonly clock: Clock;
  readonly storage: StorageRuntime;
  readonly authService: AuthService;
  readonly marketAdapter: HybridMarketDataRouter;
  readonly ringBuffer: CandleRingBuffer;
  readonly eventBus: LiqoraEventBus;
  readonly wsHub: WsHub;
  readonly analysisService: AnalysisService;
  readonly aiService: AiExplanationService;
  readonly backtestService: BacktestService;
  readonly paperService: PaperService;
  readonly executionService: ExecutionService;
  readonly turboService: TurboService;
  readonly telegramClient: TelegramOutboundClient;
  readonly alertDispatcher: AlertDispatcher;
  emitMockTick(): Promise<void>;
  close(): Promise<void>;
}

const STREAM_TIMEFRAMES: readonly Timeframe[] = ['15m', '1h', '4h', '1D'];

export async function createBackendApp(
  options: CreateBackendAppOptions = {},
): Promise<BackendAppHandle> {
  const clock: Clock = options.clock ?? { nowUtcMs: () => Date.now() };
  const startedAtUtcMs = clock.nowUtcMs();
  const effectiveOverrides: Partial<BackendConfig> | undefined =
    options.pinHash !== undefined
      ? {
          pinConfigured: true,
          ...options.configOverrides,
        }
      : options.configOverrides;
  const config =
    options.config ??
    loadBackendConfig({
      checkGitHygiene: false,
      ...(effectiveOverrides ? { overrides: effectiveOverrides } : {}),
    });

  const resolvedPinHash =
    options.pinHash ?? (config.pinConfigured ? resolveBackendPinHash() : undefined);
  const authRequired =
    config.lanModeEnabled || !isLoopbackHost(config.host) || config.liveTradingEnabled;

  if (config.allowInsecureLanHttp && config.liveTradingEnabled) {
    throw new Error(
      'Fail-closed boot error: LIVE_TRADING_ENABLED=true is forbidden when ALLOW_INSECURE_LAN_HTTP=true.',
    );
  }
  if (authRequired && (!resolvedPinHash || resolvedPinHash.trim().length === 0)) {
    throw new Error(
      'Fail-closed boot error: Remote/LAN/Live auth requires LIQORA_PIN_HASH to be configured.',
    );
  }

  const logger = createBackendLogger({
    nodeEnv: config.nodeEnv,
    ...(options.loggerDestination ? { destination: options.loggerDestination } : {}),
  });

  const resolvedDataDir = config.dataDir ?? resolveDataDir();
  const resolvedDbPath = options.dbPath ?? path.join(resolvedDataDir, 'liqora.db');

  // Step 1: Boot SQLite storage with PRAGMA quick_check + audit hash-chain verification (fail-closed)
  const storage = await bootStorage({
    dbPath: resolvedDbPath,
    ...(options.migrationsDir ? { migrationsDir: options.migrationsDir } : {}),
    ...(options.backupDir ? { backupDir: options.backupDir } : {}),
    ...(options.attachmentsDir ? { attachmentsDir: options.attachmentsDir } : {}),
    clock,
    seedPhase1: true,
  });

  const mockAdapter = new MockMarketDataAdapter({
    scenario: options.scenario ?? config.mockScenario,
    clock,
  });

  const userOnClosedCandle = options.binanceAdapterOptions?.onClosedCandle;
  const userOnFeedHealthChange = options.binanceAdapterOptions?.onFeedHealthChange;

  const binanceAdapter = new BinancePublicAdapter({
    restBaseUrl: config.binanceRestBaseUrl,
    wsBaseUrl: config.binanceWsBaseUrl,
    clock,
    autoConnect: false,
    ...options.binanceAdapterOptions,
    onClosedCandle: (symbol, tf, candle) => {
      storage.repos.candles.upsertClosedCandles('binance-public', symbol, tf, [candle]);
      userOnClosedCandle?.(symbol, tf, candle);
    },
    onFeedHealthChange: (symbol, provenance) => {
      userOnFeedHealthChange?.(symbol, provenance);
      eventBus.emit({
        type: 'FeedHealthChanged',
        source: provenance.source,
        payload: { symbol, provenance },
      });
      const feeds: Record<string, DataProvenance> = {};
      for (const sym of watchlistSymbols) {
        feeds[sym] = marketAdapter.getProvenance(sym);
      }
      wsHub.broadcastDelta('system_health', {
        status: Object.values(feeds).some((f) => f.feedState === 'STALE') ? 'DEGRADED' : 'OK',
        feeds,
      });
    },
  });

  const marketAdapter = new HybridMarketDataRouter({
    mockAdapter,
    binanceAdapter,
    binanceEnabled: config.binancePublicEnabled,
  });

  const ringBuffer = new CandleRingBuffer({ maxCandles: 1000, maxKeys: 24 });
  const eventBus = new LiqoraEventBus(clock);
  const wsHub = new WsHub({ clock });
  const analysisService = new AnalysisService({
    clock,
    storage,
    marketAdapter,
    ringBuffer,
    eventBus,
    wsHub,
  });

  const resolvedGeminiApiKey =
    options.aiOptions?.geminiApiKey !== undefined
      ? options.aiOptions.geminiApiKey
      : config.providersConfigured.gemini
        ? resolveBackendGeminiApiKey()
        : undefined;

  const geminiProvider = new GeminiProvider({
    ...(resolvedGeminiApiKey ? { apiKey: resolvedGeminiApiKey } : {}),
    model: options.aiOptions?.geminiModel ?? config.ai.geminiModel,
    ...(options.aiOptions?.geminiBaseUrl ? { baseUrl: options.aiOptions.geminiBaseUrl } : {}),
    clock,
    ...(options.aiOptions?.fetchFn ? { fetchFn: options.aiOptions.fetchFn } : {}),
  });

  const ollamaProvider = new OllamaProvider({
    baseUrl: options.aiOptions?.ollamaBaseUrl ?? config.ai.ollamaBaseUrl,
    model: options.aiOptions?.ollamaModel ?? config.ai.ollamaModel,
    clock,
    ...(options.aiOptions?.fetchFn ? { fetchFn: options.aiOptions.fetchFn } : {}),
  });

  const aiService = new AiExplanationService({
    clock,
    geminiProvider,
    ollamaProvider,
    requestTimeoutMs: options.aiOptions?.requestTimeoutMs ?? config.ai.requestTimeoutMs,
    dailyCallCap: options.aiOptions?.dailyCallCap ?? config.ai.dailyCallCap,
    ...(options.aiOptions?.circuitBreaker
      ? { circuitBreaker: options.aiOptions.circuitBreaker }
      : {}),
    onTelemetry: (event) => {
      if (event.type === 'ai.failure' || event.type === 'ai.circuit_opened') {
        logger.warn(
          {
            eventType: event.type,
            provider: event.provider,
            signalId: event.signalId,
            promptVersion: event.promptVersion,
            latencyMs: event.latencyMs,
            reason: event.reason,
          },
          'AI provider telemetry warning',
        );
      } else {
        logger.info(
          {
            eventType: event.type,
            provider: event.provider,
            signalId: event.signalId,
            promptVersion: event.promptVersion,
            latencyMs: event.latencyMs,
          },
          'AI provider telemetry',
        );
      }
    },
  });

  const aiExplainRateLimiter = new SlidingWindowRateLimiter({
    clock,
    maxRequests: 10,
    windowMs: 60_000,
  });

  const aiTranslateRateLimiter = new SlidingWindowRateLimiter({
    clock,
    maxRequests: 10,
    windowMs: 60_000,
  });

  const aiReviewRateLimiter = new SlidingWindowRateLimiter({
    clock,
    maxRequests: 10,
    windowMs: 60_000,
  });

  const alertTestRateLimiter = new SlidingWindowRateLimiter({
    clock,
    maxRequests: 10,
    windowMs: 60_000,
  });

  const backtestRateLimiter = new SlidingWindowRateLimiter({
    clock,
    maxRequests: 10,
    windowMs: 60_000,
  });

  const paperMutationRateLimiter = new SlidingWindowRateLimiter({
    clock,
    maxRequests: 20,
    windowMs: 60_000,
  });

  const executionMutationRateLimiter = new SlidingWindowRateLimiter({
    clock,
    maxRequests: 20,
    windowMs: 60_000,
  });

  const turboMutationRateLimiter = new SlidingWindowRateLimiter({
    clock,
    maxRequests: 20,
    windowMs: 60_000,
  });

  const authPinRateLimiter = new SlidingWindowRateLimiter({
    clock,
    maxRequests: 5,
    windowMs: 5 * 60_000,
  });

  const backupRateLimiter = new SlidingWindowRateLimiter({
    clock,
    maxRequests: 10,
    windowMs: 60_000,
  });

  const authService = new AuthService({
    clock,
    authRequired,
    pinHash: resolvedPinHash,
    auditRepo: storage.repos.audit,
    trustProxyTls: config.trustProxyTls,
    allowInsecureLanHttp: config.allowInsecureLanHttp,
  });

  let watchlistSymbols: readonly string[] = [...STARTER_WATCHLIST_SYMBOLS];

  const backtestService = new BacktestService({
    clock,
    storage,
    marketAdapter,
    eventBus,
    getWatchlistSymbols: () => watchlistSymbols,
  });

  const paperService = new PaperService({
    config,
    clock,
    storage,
    marketAdapter,
    eventBus,
    wsHub,
    getWatchlistSymbols: () => watchlistSymbols,
  });

  const executionService = new ExecutionService({
    config,
    clock,
    storage,
    marketAdapter,
    ringBuffer,
    eventBus,
    wsHub,
    ...(options.executionOptions ? { options: options.executionOptions } : {}),
  });

  const turboService = new TurboService({
    config,
    clock,
    storage,
    marketAdapter,
    eventBus,
    wsHub,
    executionService,
    ...(options.turboOptions ? { options: options.turboOptions } : {}),
  });

  const resolvedTelegramEnv =
    options.telegramOptions?.botToken !== undefined || options.telegramOptions?.chatId !== undefined
      ? {}
      : config.providersConfigured.telegram
        ? resolveBackendTelegramConfig()
        : {};

  const telegramClient = new TelegramOutboundClient({
    botToken: options.telegramOptions?.botToken ?? resolvedTelegramEnv.botToken,
    chatId: options.telegramOptions?.chatId ?? resolvedTelegramEnv.chatId,
    ...(options.telegramOptions?.baseUrl !== undefined
      ? { baseUrl: options.telegramOptions.baseUrl }
      : {}),
    ...(options.telegramOptions?.timeoutMs !== undefined
      ? { timeoutMs: options.telegramOptions.timeoutMs }
      : {}),
    ...(options.telegramOptions?.maxAttempts !== undefined
      ? { maxAttempts: options.telegramOptions.maxAttempts }
      : {}),
    ...(options.telegramOptions?.retryDelayMs !== undefined
      ? { retryDelayMs: options.telegramOptions.retryDelayMs }
      : {}),
    clock,
    ...(options.telegramOptions?.fetchFn !== undefined
      ? { fetchFn: options.telegramOptions.fetchFn }
      : {}),
    ...(options.telegramOptions?.delayFn !== undefined
      ? { delayFn: options.telegramOptions.delayFn }
      : {}),
  });

  const alertDispatcher = new AlertDispatcher({
    alertsRepo: storage.repos.alerts,
    settingsRepo: storage.repos.settings,
    clock,
    telegramClient,
    eventBus,
    wsHub,
    logger,
    ...(options.alertDispatcherOptions?.defaultCooldownMs !== undefined
      ? { defaultCooldownMs: options.alertDispatcherOptions.defaultCooldownMs }
      : {}),
    ...(options.alertDispatcherOptions?.telegramRateLimit !== undefined
      ? { telegramRateLimit: options.alertDispatcherOptions.telegramRateLimit }
      : {}),
  });

  const app = fastify({
    loggerInstance: logger,
    bodyLimit: 262_144, // 256 KB global cap (`API.md §3.1`)
    trustProxy: config.trustProxyTls ? ['127.0.0.1', '::1', 'loopback'] : false,
    logController: new fastify.LogController({ disableRequestLogging: true }),
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(websocket, {
    options: {
      maxPayload: 64 * 1024,
    },
  });

  // Security headers, X-Request-Id (req_<ULID>), Host/Origin DNS-rebinding guard, Owner Auth, Cache-Control: no-store
  registerSecurityHooks(app, config, clock, authService);

  // Sanitized global error handler (`API.md §2.5`)
  app.setErrorHandler((err, request, reply) => {
    const reqId = String(request.id);
    const statusCode =
      typeof (err as { statusCode?: unknown }).statusCode === 'number'
        ? (err as { statusCode: number }).statusCode
        : 500;
    const errCode = (err as { code?: unknown }).code;

    if (errCode === 'FST_ERR_VALIDATION' || statusCode === 400) {
      const urlPath = request.url.split('?')[0] ?? request.url;
      if (urlPath === '/api/v1/safety/emergency-stop/disarm') {
        return reply
          .code(400)
          .send(
            buildErrorEnvelope(
              'CONFIRMATION_REQUIRED',
              "Disarming Emergency Stop requires exact confirmationPhrase 'DISARM'.",
              reqId,
            ),
          );
      }
      return reply
        .code(400)
        .send(buildErrorEnvelope('VALIDATION_ERROR', 'Request failed schema validation.', reqId));
    }

    if (statusCode === 413) {
      return reply
        .code(413)
        .send(
          buildErrorEnvelope('VALIDATION_ERROR', 'Request payload exceeds 256 KB limit.', reqId),
        );
    }

    request.log.error(
      { errCode: typeof errCode === 'string' ? errCode : 'INTERNAL_ERROR' },
      'Request error',
    );

    return reply
      .code(statusCode >= 400 && statusCode < 600 ? statusCode : 500)
      .send(buildErrorEnvelope('STORAGE_CRITICAL', 'Internal server error.', reqId));
  });

  const resolvedWebDistDir =
    options.webDistDir === false ? undefined : (options.webDistDir ?? resolveDefaultWebDistDir());

  app.setNotFoundHandler((request, reply) => {
    if (tryServeStaticWeb(resolvedWebDistDir, request, reply)) {
      return reply;
    }
    return reply
      .code(404)
      .send(buildErrorEnvelope('NOT_FOUND', 'Route not found.', String(request.id)));
  });

  // Mount OpenAPI / Swagger UI strictly when NODE_ENV !== 'production' && !LAN_MODE_ENABLED (`API.md §8`)
  if (config.nodeEnv !== 'production' && !config.lanModeEnabled) {
    await app.register(swagger, {
      openapi: {
        openapi: '3.1.0',
        info: {
          title: 'LIQORA Local API',
          version: '0.1.0',
          description: 'Local-first deterministic SMC trading & safety API (Phase 1)',
        },
      },
      transform: jsonSchemaTransform,
    });

    await app.register(swaggerUi, {
      routePrefix: '/api/docs',
    });
  }

  wsHub.registerRoutes(app);

  // Subscribe active market adapters -> RingBuffer + /ws deltas
  const streamUnsubscribes: Array<() => void> = [];
  for (const symbol of STARTER_WATCHLIST_SYMBOLS) {
    for (const tf of STREAM_TIMEFRAMES) {
      const providerId = marketAdapter.resolveProviderId(symbol);
      const unsub = await marketAdapter.subscribeCandles(symbol, tf, (candle, provenance) => {
        ringBuffer.upsertCandle(providerId, symbol, tf, candle);
        wsHub.broadcastDelta(`market:${symbol}:${tf}`, {
          provenance,
          candle,
        });
        if (candle.isClosed) {
          try {
            paperService.onClosedCandle(symbol, candle);
          } catch (err) {
            logger.warn(
              { symbol, tf, error: err instanceof Error ? err.message : String(err) },
              'Paper ledger tick evaluation failed on closed candle',
            );
          }
          void analysisService
            .onClosedCandle(symbol, tf, candle, provenance)
            .then((snapshot) => {
              if (!snapshot) {
                return undefined;
              }
              return turboService.onClosedCandle({
                symbol,
                tf,
                candle,
                provenance,
                activeSignal: snapshot.activeSignal,
              });
            })
            .catch((err) => {
              logger.warn(
                { symbol, tf, error: err instanceof Error ? err.message : String(err) },
                'Deterministic analysis / Turbo evaluation failed on closed candle',
              );
            });
        }
      });
      streamUnsubscribes.push(unsub);
    }
  }

  if (config.binancePublicEnabled) {
    try {
      await binanceAdapter.connect();
    } catch (err) {
      logger.warn(
        { error: err instanceof Error ? err.message : String(err) },
        'BinancePublicAdapter initial connect failed; crypto feeds remain STALE',
      );
    }
  }

  registerAuthRoutes(app, {
    config,
    clock,
    authService,
    authPinRateLimiter,
  });

  registerSystemRoutes(app, {
    config,
    clock,
    storage,
    marketAdapter,
    ringBuffer,
    aiService,
    backupRateLimiter,
    getWatchlistSymbols: () => watchlistSymbols,
    startedAtUtcMs,
  });

  registerMarketRoutes(app, {
    clock,
    storage,
    marketAdapter,
    ringBuffer,
    wsHub,
    analysisService,
    getWatchlistSymbols: () => watchlistSymbols,
    setWatchlistSymbols: (symbols) => {
      watchlistSymbols = symbols;
    },
  });

  registerAnalysisRoutes(app, {
    clock,
    storage,
    marketAdapter,
    analysisService,
    aiService,
    aiExplainRateLimiter,
    eventBus,
    wsHub,
    getWatchlistSymbols: () => watchlistSymbols,
  });

  registerStrategyRoutes(app, {
    clock,
    storage,
    aiService,
    aiTranslateRateLimiter,
    eventBus,
    wsHub,
  });

  registerSafetyRoutes(app, {
    config,
    clock,
    storage,
    eventBus,
    wsHub,
    paperService,
    executionService,
  });

  registerBacktestReplayRoutes(app, {
    clock,
    storage,
    backtestService,
    backtestRateLimiter,
  });

  registerPaperRoutes(app, {
    config,
    clock,
    storage,
    paperService,
    paperMutationRateLimiter,
  });

  registerSettingsRoutes(app, {
    config,
    clock,
    storage,
    aiService,
    telegramClient,
  });

  registerJournalRoutes(app, {
    clock,
    storage,
    aiService,
    aiReviewRateLimiter,
    eventBus,
    wsHub,
  });

  registerAlertRoutes(app, {
    clock,
    storage,
    alertDispatcher,
    telegramClient,
    alertTestRateLimiter,
  });

  registerAuditRoutes(app, {
    clock,
    storage,
  });

  registerExecutionRoutes(app, {
    config,
    clock,
    storage,
    executionService,
    executionMutationRateLimiter,
  });

  registerTurboRoutes(app, {
    clock,
    storage,
    turboService,
    turboMutationRateLimiter,
  });

  const emitMockTick = async (): Promise<void> => {
    mockAdapter.emitMockTick();
    const feeds: Record<string, DataProvenance> = {};
    for (const symbol of watchlistSymbols) {
      feeds[symbol] = marketAdapter.getProvenance(symbol);
    }
    turboService.onFeedsUpdated(feeds);
    wsHub.broadcastDelta('system_health', {
      status: Object.values(feeds).some((f) => f.feedState === 'STALE') ? 'DEGRADED' : 'OK',
      feeds,
    });
  };

  let mockTickerTimer: ReturnType<typeof setInterval> | null = null;
  if (options.enableMockTicker) {
    wsHub.startHeartbeat();
    mockTickerTimer = setInterval(() => {
      void emitMockTick();
    }, options.mockTickIntervalMs ?? 2_000);
    mockTickerTimer.unref?.();
  }

  let closed = false;
  const unsubAlerts = eventBus.onAsync(async (event) => {
    if (closed) {
      return;
    }

    if (event.type === 'SetupDetected') {
      const symbol = typeof event.payload['symbol'] === 'string' ? event.payload['symbol'] : null;
      const tf =
        event.payload['tf'] === '15m' ||
        event.payload['tf'] === '1h' ||
        event.payload['tf'] === '4h' ||
        event.payload['tf'] === '1D'
          ? event.payload['tf']
          : null;
      const grade =
        event.payload['grade'] === 'A+' ||
        event.payload['grade'] === 'A' ||
        event.payload['grade'] === 'B' ||
        event.payload['grade'] === 'SKIP'
          ? event.payload['grade']
          : null;
      const direction =
        event.payload['direction'] === 'LONG' || event.payload['direction'] === 'SHORT'
          ? event.payload['direction']
          : null;
      const signalId =
        typeof event.payload['signalId'] === 'string' ? event.payload['signalId'] : event.eventId;
      if (grade && grade !== 'SKIP') {
        await alertDispatcher.dispatch({
          eventType: 'SETUP_DETECTED',
          severity: 'INFO',
          symbol,
          tf,
          dedupKey: `signal:${signalId}`,
          grade,
          direction,
          title: `${symbol ?? 'Market'} ${tf ?? ''} ${grade} Setup Detected`.trim(),
          message: `Deterministic ${direction ?? 'setup'} setup graded ${grade}.`,
          screenRef: `/signals`,
          payload: { signalId },
        });
      }
      return;
    }

    if (event.type === 'FeedHealthChanged') {
      const symbol = typeof event.payload['symbol'] === 'string' ? event.payload['symbol'] : null;
      const prov = event.payload['provenance'] as { feedState?: unknown } | undefined;
      if (prov?.feedState === 'STALE') {
        await alertDispatcher.dispatch({
          eventType: 'FEED_STALE',
          severity: 'WARNING',
          symbol,
          tf: null,
          dedupKey: null,
          grade: null,
          direction: null,
          title: `${symbol ?? 'Feed'} Marked STALE`,
          message: `Market data feed transitioned to STALE; new entries blocked.`,
          screenRef: `/chart`,
          payload: { symbol },
        });
      }
      return;
    }

    if (event.type === 'EmergencyStopEngaged') {
      await alertDispatcher.dispatch({
        eventType: 'EMERGENCY_STOP_ENGAGED',
        severity: 'CRITICAL',
        symbol: null,
        tf: null,
        dedupKey: `estop:${event.eventId}`,
        grade: null,
        direction: null,
        title: 'Emergency Stop Engaged',
        message: 'All new trade entries are locked by Emergency Stop.',
        screenRef: `/execution`,
        payload: {},
      });
      return;
    }

    if (event.type === 'TiltLockEngaged') {
      await alertDispatcher.dispatch({
        eventType: 'TILT_LOCK_ENGAGED',
        severity: 'WARNING',
        symbol: null,
        tf: null,
        dedupKey: `tilt:${event.eventId}`,
        grade: null,
        direction: null,
        title: 'Paper Tilt Lock Engaged',
        message: 'Consecutive loss / daily loss threshold engaged Paper Tilt lock.',
        screenRef: `/paper`,
        payload: {},
      });
    }
  });

  const close = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;
    unsubAlerts();
    turboService.dispose();
    authService.dispose();
    if (mockTickerTimer !== null) {
      clearInterval(mockTickerTimer);
      mockTickerTimer = null;
    }
    for (const unsub of streamUnsubscribes) {
      unsub();
    }
    wsHub.closeAll();
    await marketAdapter.close();
    await app.close();
    storage.close();
  };

  return {
    app,
    config,
    clock,
    storage,
    authService,
    marketAdapter,
    ringBuffer,
    eventBus,
    wsHub,
    analysisService,
    aiService,
    backtestService,
    paperService,
    executionService,
    turboService,
    telegramClient,
    alertDispatcher,
    emitMockTick,
    close,
  };
}
