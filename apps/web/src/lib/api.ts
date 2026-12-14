import {
  AI_EXPLAIN_PROMPT_VERSION,
  AiExplanationResultSchema,
  AnalysisSnapshotPayloadSchema,
  ApiErrorResponseSchema,
  BacktestRunDetailSchema,
  BacktestRunsListResponseSchema,
  BacktestTradesListResponseSchema,
  DataProvenanceSchema,
  MarketCandlesResponseSchema,
  MarketProviderInfoSchema,
  MarketSnapshotSchema,
  PaperAccountDetailSchema,
  PaperAccountSchema,
  PaperFillSchema,
  PaperOrderSchema,
  PaperPositionSchema,
  PaperTradingModeSchema,
  ReplaySessionStateSchema,
  ReplayStepSnapshotSchema,
  RiskPreviewResponseSchema,
  RiskStateSchema,
  SafetyStateResponseSchema,
  SettingRecordSchema,
  SettingsBundleResponseSchema,
  SignalRecordSchema,
  SignalsListResponseSchema,
  StrategyDetailResponseSchema,
  StrategySummarySchema,
  StrategyVersionRecordSchema,
  SystemHealthSchema,
  SystemStatusSchema,
  TranslateStrategyResultSchema,
  ValidateStrategyResponseSchema,
  WatchlistItemSchema,
  apiSuccessSchema,
  z,
  type AiExplanationResult,
  type AnalysisSnapshotPayload,
  type BacktestRunDetail,
  type BacktestRunSummary,
  type BacktestTradeRecord,
  type ClientOrderId,
  type CloneStrategyRequest,
  type ClosePaperPositionRequest,
  type CreateBacktestRequest,
  type CreateReplaySessionRequest,
  type CreateStrategyRequest,
  type CreateStrategyVersionRequest,
  type DataProvenance,
  type MarketCandlesResponse,
  type MarketProviderInfo,
  type MarketSnapshot,
  type PaperAccountResetRequest,
  type PaperFill,
  type PaperOrder,
  type PaperOrderStatus,
  type PaperPosition,
  type PaperPositionStatus,
  type PlacePaperOrderRequest,
  type ReplaySessionState,
  type RiskPreviewRequest,
  type RiskPreviewResponse,
  type SafetyStateResponse,
  type SettingRecord,
  type SettingsBundleResponse,
  type SetupGrade,
  type SignalRecord,
  type StrategyDetailResponse,
  type StrategySummary,
  type StrategyVersionRecord,
  type SystemHealth,
  type SystemStatus,
  type Timeframe,
  type TranslateStrategyRequest,
  type TranslateStrategyResult,
  type UiSettings,
  type UpdateStrategyRequest,
  type ValidateStrategyRequest,
  type ValidateStrategyResponse,
  type WatchlistItem,
} from '@liqora/contracts';
import { createClientOrderId } from './ulid.js';

export class ApiClientError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details: Readonly<Record<string, unknown>> | undefined;
  readonly retryAfterSec: number | undefined;

  constructor(
    code: string,
    message: string,
    status: number,
    details?: Readonly<Record<string, unknown>>,
    retryAfterSec?: number,
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.code = code;
    this.status = status;
    this.details = details;
    this.retryAfterSec = retryAfterSec;
  }
}

async function requestJsonWithMeta<TData>(
  path: string,
  schema: z.ZodType<TData>,
  init?: RequestInit,
): Promise<{ data: TData; nextCursor: string | null }> {
  const headers = new Headers(init?.headers);
  if (init?.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(path, {
    ...init,
    cache: 'no-store',
    headers,
  });

  const payload = (await response.json()) as unknown;

  if (!response.ok) {
    const retryHeader = response.headers.get('Retry-After');
    const parsedRetryHeader =
      retryHeader !== null && /^\d+$/.test(retryHeader.trim())
        ? Number.parseInt(retryHeader.trim(), 10)
        : undefined;
    const parsedErr = ApiErrorResponseSchema.safeParse(payload);
    if (parsedErr.success) {
      const detailsRetry =
        typeof parsedErr.data.error.details?.['retryAfterSec'] === 'number'
          ? parsedErr.data.error.details['retryAfterSec']
          : undefined;
      throw new ApiClientError(
        parsedErr.data.error.code,
        parsedErr.data.error.message,
        response.status,
        parsedErr.data.error.details,
        parsedRetryHeader ?? detailsRetry,
      );
    }
    throw new ApiClientError(
      'HTTP_ERROR',
      `Request failed with status ${response.status}`,
      response.status,
      undefined,
      parsedRetryHeader,
    );
  }

  const parsedOk = apiSuccessSchema(schema).parse(payload);
  return {
    data: parsedOk.data,
    nextCursor: parsedOk.meta.nextCursor ?? null,
  };
}

async function requestJson<TData>(
  path: string,
  schema: z.ZodType<TData>,
  init?: RequestInit,
): Promise<TData> {
  const res = await requestJsonWithMeta(path, schema, init);
  return res.data;
}

export function fetchSystemStatus(): Promise<SystemStatus> {
  return requestJson('/api/v1/system/status', SystemStatusSchema);
}

export function fetchSystemHealth(): Promise<SystemHealth> {
  return requestJson('/api/v1/system/health', SystemHealthSchema);
}

export function fetchMarketProviders(): Promise<MarketProviderInfo[]> {
  return requestJson('/api/v1/market/providers', z.array(MarketProviderInfoSchema));
}

export function fetchSafetyState(): Promise<SafetyStateResponse> {
  return requestJson('/api/v1/safety/state', SafetyStateResponseSchema);
}

export function engageEmergencyStop(reason?: string): Promise<SafetyStateResponse> {
  return requestJson('/api/v1/safety/emergency-stop', SafetyStateResponseSchema, {
    method: 'POST',
    body: JSON.stringify({
      scope: 'ALL',
      ...(reason ? { reason } : {}),
    }),
  });
}

export function disarmEmergencyStop(
  confirmationPhrase: string,
  reason: string,
): Promise<SafetyStateResponse> {
  return requestJson('/api/v1/safety/emergency-stop/disarm', SafetyStateResponseSchema, {
    method: 'POST',
    body: JSON.stringify({
      confirmationPhrase,
      reason,
    }),
  });
}

export function fetchSettings(): Promise<SettingsBundleResponse> {
  return requestJson('/api/v1/settings', SettingsBundleResponseSchema);
}

export function updateUiSettings(ui: UiSettings): Promise<SettingRecord> {
  return requestJson('/api/v1/settings/ui', SettingRecordSchema, {
    method: 'PUT',
    body: JSON.stringify(ui),
  });
}

export function fetchWatchlist(): Promise<WatchlistItem[]> {
  return requestJson('/api/v1/watchlist', z.array(WatchlistItemSchema));
}

export function fetchMarketCandles(
  symbol: string,
  tf: Timeframe,
  limit = 500,
): Promise<MarketCandlesResponse> {
  const params = new URLSearchParams({
    symbol: symbol.toUpperCase(),
    tf,
    limit: String(limit),
  });
  return requestJson(`/api/v1/market/candles?${params.toString()}`, MarketCandlesResponseSchema);
}

export function fetchMarketSnapshot(symbol: string, tf: Timeframe): Promise<MarketSnapshot> {
  const params = new URLSearchParams({
    symbol: symbol.toUpperCase(),
    tf,
  });
  return requestJson(`/api/v1/snapshots/market?${params.toString()}`, MarketSnapshotSchema);
}

export function fetchAnalysisLatest(
  symbol: string,
  tf: Timeframe,
): Promise<AnalysisSnapshotPayload> {
  const params = new URLSearchParams({
    symbol: symbol.toUpperCase(),
    tf,
  });
  return requestJson(`/api/v1/analysis/latest?${params.toString()}`, AnalysisSnapshotPayloadSchema);
}

export interface FetchSignalsParams {
  readonly cursor?: string;
  readonly limit?: number;
  readonly symbol?: string;
  readonly tf?: Timeframe;
  readonly grade?: SetupGrade;
  readonly includeSkip?: boolean;
}

export interface SignalsListPage {
  readonly items: SignalRecord[];
  readonly provenance: DataProvenance | null;
  readonly nextCursor: string | null;
}

export async function fetchSignalsList(query: FetchSignalsParams = {}): Promise<SignalsListPage> {
  const params = new URLSearchParams();
  if (query.cursor !== undefined) {
    params.set('cursor', query.cursor);
  }
  if (query.limit !== undefined) {
    params.set('limit', String(query.limit));
  }
  if (query.symbol !== undefined) {
    params.set('symbol', query.symbol.toUpperCase());
  }
  if (query.tf !== undefined) {
    params.set('tf', query.tf);
  }
  if (query.grade !== undefined) {
    params.set('grade', query.grade);
  }
  if (query.includeSkip !== undefined) {
    params.set('includeSkip', query.includeSkip ? 'true' : 'false');
  }
  const qs = params.toString();
  const res = await requestJsonWithMeta(
    qs.length > 0 ? `/api/v1/signals?${qs}` : '/api/v1/signals',
    SignalsListResponseSchema,
  );
  return {
    items: res.data.items,
    provenance: res.data.provenance,
    nextCursor: res.nextCursor,
  };
}

export function fetchSignalById(id: string): Promise<SignalRecord> {
  return requestJson(`/api/v1/signals/${encodeURIComponent(id)}`, SignalRecordSchema);
}

export function fetchStrategies(includeArchived = false): Promise<StrategySummary[]> {
  const qs = includeArchived ? '?includeArchived=true' : '';
  return requestJson(`/api/v1/strategies${qs}`, z.array(StrategySummarySchema));
}

export function fetchStrategyDetail(id: string): Promise<StrategyDetailResponse> {
  return requestJson(`/api/v1/strategies/${encodeURIComponent(id)}`, StrategyDetailResponseSchema);
}

export function fetchStrategyVersions(id: string): Promise<StrategyVersionRecord[]> {
  return requestJson(
    `/api/v1/strategies/${encodeURIComponent(id)}/versions`,
    z.array(StrategyVersionRecordSchema),
  );
}

export function validateStrategyDraft(
  payload: ValidateStrategyRequest,
): Promise<ValidateStrategyResponse> {
  return requestJson('/api/v1/strategies/validate', ValidateStrategyResponseSchema, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function createStrategy(payload: CreateStrategyRequest): Promise<StrategySummary> {
  return requestJson('/api/v1/strategies', StrategySummarySchema, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function createStrategyVersion(
  id: string,
  payload: CreateStrategyVersionRequest,
): Promise<StrategySummary> {
  return requestJson(
    `/api/v1/strategies/${encodeURIComponent(id)}/versions`,
    StrategySummarySchema,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export function cloneStrategy(
  id: string,
  payload: CloneStrategyRequest = {},
): Promise<StrategySummary> {
  return requestJson(`/api/v1/strategies/${encodeURIComponent(id)}/clone`, StrategySummarySchema, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateStrategy(
  id: string,
  payload: UpdateStrategyRequest,
): Promise<StrategySummary> {
  return requestJson(`/api/v1/strategies/${encodeURIComponent(id)}`, StrategySummarySchema, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function activateStrategy(id: string): Promise<StrategySummary> {
  return requestJson(
    `/api/v1/strategies/${encodeURIComponent(id)}/activate`,
    StrategySummarySchema,
    {
      method: 'POST',
      body: JSON.stringify({}),
    },
  );
}

export function deactivateStrategy(id: string): Promise<StrategySummary> {
  return requestJson(
    `/api/v1/strategies/${encodeURIComponent(id)}/deactivate`,
    StrategySummarySchema,
    {
      method: 'POST',
      body: JSON.stringify({}),
    },
  );
}

export function archiveStrategy(id: string): Promise<StrategySummary> {
  return requestJson(`/api/v1/strategies/${encodeURIComponent(id)}`, StrategySummarySchema, {
    method: 'DELETE',
  });
}

export function translateStrategyNl(
  payload: TranslateStrategyRequest,
): Promise<TranslateStrategyResult> {
  return requestJson('/api/v1/strategies/translate', TranslateStrategyResultSchema, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function explainSignal(
  signalId: string,
  options: { readonly promptVersion?: string; readonly forceRefresh?: boolean } = {},
): Promise<AiExplanationResult> {
  return requestJson(
    `/api/v1/signals/${encodeURIComponent(signalId)}/explain`,
    AiExplanationResultSchema,
    {
      method: 'POST',
      body: JSON.stringify({
        promptVersion: options.promptVersion ?? AI_EXPLAIN_PROMPT_VERSION,
        forceRefresh: options.forceRefresh ?? false,
      }),
    },
  );
}

// ============================================================================
// Phase 6 — Backtesting, Bar-by-Bar Replay & Isolated Paper Trading
// ============================================================================

export const ReplayStepResponseSchema = z.object({
  mode: PaperTradingModeSchema,
  provenance: DataProvenanceSchema,
  session: ReplaySessionStateSchema,
  snapshots: z.array(ReplayStepSnapshotSchema),
  latestSnapshot: ReplayStepSnapshotSchema,
});
export type ReplayStepResponse = z.infer<typeof ReplayStepResponseSchema>;

export const PaperAccountWithRiskSchema = PaperAccountDetailSchema.extend({
  riskState: RiskStateSchema,
});
export type PaperAccountWithRisk = z.infer<typeof PaperAccountWithRiskSchema>;

export const PaperOrdersListResponseSchema = z.object({
  mode: PaperTradingModeSchema,
  items: z.array(PaperOrderSchema),
});

export const PaperPositionsListResponseSchema = z.object({
  mode: PaperTradingModeSchema,
  items: z.array(PaperPositionSchema),
});

export const PaperFillsListResponseSchema = z.object({
  mode: PaperTradingModeSchema,
  items: z.array(PaperFillSchema),
});

export const PlacePaperOrderResponseSchema = z.object({
  mode: PaperTradingModeSchema,
  idempotentReplay: z.boolean(),
  order: PaperOrderSchema,
  position: PaperPositionSchema.nullable(),
  fill: PaperFillSchema.nullable(),
  account: PaperAccountSchema,
  provenance: DataProvenanceSchema,
});
export type PlacePaperOrderResponse = z.infer<typeof PlacePaperOrderResponseSchema>;

export const CancelPaperOrderResponseSchema = z.object({
  mode: PaperTradingModeSchema,
  order: PaperOrderSchema,
  account: PaperAccountSchema,
});
export type CancelPaperOrderResponse = z.infer<typeof CancelPaperOrderResponseSchema>;

export const ClosePaperPositionResponseSchema = z.object({
  mode: PaperTradingModeSchema,
  position: PaperPositionSchema,
  fill: PaperFillSchema,
  account: PaperAccountSchema,
});
export type ClosePaperPositionResponse = z.infer<typeof ClosePaperPositionResponseSchema>;

export function createBacktestRun(payload: CreateBacktestRequest): Promise<BacktestRunDetail> {
  return requestJson('/api/v1/backtests', BacktestRunDetailSchema, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchBacktestRuns(
  query: {
    readonly cursor?: string;
    readonly limit?: number;
    readonly symbol?: string;
    readonly tf?: Timeframe;
    readonly strategyVersionId?: string;
  } = {},
): Promise<{ readonly items: BacktestRunSummary[]; readonly nextCursor: string | null }> {
  const params = new URLSearchParams();
  if (query.cursor !== undefined) {
    params.set('cursor', query.cursor);
  }
  if (query.limit !== undefined) {
    params.set('limit', String(query.limit));
  }
  if (query.symbol !== undefined) {
    params.set('symbol', query.symbol.toUpperCase());
  }
  if (query.tf !== undefined) {
    params.set('tf', query.tf);
  }
  if (query.strategyVersionId !== undefined) {
    params.set('strategyVersionId', query.strategyVersionId);
  }
  const qs = params.toString();
  const res = await requestJsonWithMeta(
    qs.length > 0 ? `/api/v1/backtests?${qs}` : '/api/v1/backtests',
    BacktestRunsListResponseSchema,
  );
  return {
    items: res.data.items,
    nextCursor: res.nextCursor,
  };
}

export function fetchBacktestRunDetail(id: string): Promise<BacktestRunDetail> {
  return requestJson(`/api/v1/backtests/${encodeURIComponent(id)}`, BacktestRunDetailSchema);
}

export async function fetchBacktestTrades(
  id: string,
  query: {
    readonly cursor?: string;
    readonly limit?: number;
    readonly grade?: SetupGrade;
  } = {},
): Promise<{ readonly items: BacktestTradeRecord[]; readonly nextCursor: string | null }> {
  const params = new URLSearchParams();
  if (query.cursor !== undefined) {
    params.set('cursor', query.cursor);
  }
  if (query.limit !== undefined) {
    params.set('limit', String(query.limit));
  }
  if (query.grade !== undefined) {
    params.set('grade', query.grade);
  }
  const qs = params.toString();
  const res = await requestJsonWithMeta(
    qs.length > 0
      ? `/api/v1/backtests/${encodeURIComponent(id)}/trades?${qs}`
      : `/api/v1/backtests/${encodeURIComponent(id)}/trades`,
    BacktestTradesListResponseSchema,
  );
  return {
    items: res.data.items,
    nextCursor: res.nextCursor,
  };
}

export function createReplaySession(
  payload: CreateReplaySessionRequest,
): Promise<ReplaySessionState> {
  return requestJson('/api/v1/replay/sessions', ReplaySessionStateSchema, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function fetchReplaySession(id: string): Promise<ReplaySessionState> {
  return requestJson(`/api/v1/replay/sessions/${encodeURIComponent(id)}`, ReplaySessionStateSchema);
}

export function stepReplaySession(id: string, steps = 1): Promise<ReplayStepResponse> {
  return requestJson(
    `/api/v1/replay/sessions/${encodeURIComponent(id)}/step`,
    ReplayStepResponseSchema,
    {
      method: 'POST',
      body: JSON.stringify({ steps }),
    },
  );
}

export function fetchPaperAccount(): Promise<PaperAccountWithRisk> {
  return requestJson('/api/v1/paper/account', PaperAccountWithRiskSchema);
}

export function resetPaperAccount(
  payload: PaperAccountResetRequest = { initialBalance: '10000.00' },
): Promise<PaperAccountWithRisk> {
  return requestJson('/api/v1/paper/account/reset', PaperAccountWithRiskSchema, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchPaperOrders(
  query: {
    readonly cursor?: string;
    readonly limit?: number;
    readonly status?: PaperOrderStatus;
    readonly symbol?: string;
  } = {},
): Promise<{ readonly items: PaperOrder[]; readonly nextCursor: string | null }> {
  const params = new URLSearchParams();
  if (query.cursor !== undefined) {
    params.set('cursor', query.cursor);
  }
  if (query.limit !== undefined) {
    params.set('limit', String(query.limit));
  }
  if (query.status !== undefined) {
    params.set('status', query.status);
  }
  if (query.symbol !== undefined) {
    params.set('symbol', query.symbol.toUpperCase());
  }
  const qs = params.toString();
  const res = await requestJsonWithMeta(
    qs.length > 0 ? `/api/v1/paper/orders?${qs}` : '/api/v1/paper/orders',
    PaperOrdersListResponseSchema,
  );
  return {
    items: res.data.items,
    nextCursor: res.nextCursor,
  };
}

export function placePaperOrder(
  payload: PlacePaperOrderRequest,
  idempotencyKey: ClientOrderId = createClientOrderId(),
): Promise<PlacePaperOrderResponse> {
  return requestJson('/api/v1/paper/orders', PlacePaperOrderResponseSchema, {
    method: 'POST',
    headers: {
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify(payload),
  });
}

export function cancelPaperOrder(id: string): Promise<CancelPaperOrderResponse> {
  return requestJson(
    `/api/v1/paper/orders/${encodeURIComponent(id)}`,
    CancelPaperOrderResponseSchema,
    {
      method: 'DELETE',
    },
  );
}

export async function fetchPaperPositions(
  query: {
    readonly status?: PaperPositionStatus;
    readonly symbol?: string;
  } = {},
): Promise<PaperPosition[]> {
  const params = new URLSearchParams();
  if (query.status !== undefined) {
    params.set('status', query.status);
  }
  if (query.symbol !== undefined) {
    params.set('symbol', query.symbol.toUpperCase());
  }
  const qs = params.toString();
  const res = await requestJson(
    qs.length > 0 ? `/api/v1/paper/positions?${qs}` : '/api/v1/paper/positions',
    PaperPositionsListResponseSchema,
  );
  return res.items;
}

export function closePaperPosition(
  id: string,
  payload: ClosePaperPositionRequest = { reason: 'MANUAL' },
): Promise<ClosePaperPositionResponse> {
  return requestJson(
    `/api/v1/paper/positions/${encodeURIComponent(id)}/close`,
    ClosePaperPositionResponseSchema,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export async function fetchPaperFills(
  query: {
    readonly cursor?: string;
    readonly limit?: number;
    readonly symbol?: string;
    readonly orderId?: string;
  } = {},
): Promise<{ readonly items: PaperFill[]; readonly nextCursor: string | null }> {
  const params = new URLSearchParams();
  if (query.cursor !== undefined) {
    params.set('cursor', query.cursor);
  }
  if (query.limit !== undefined) {
    params.set('limit', String(query.limit));
  }
  if (query.symbol !== undefined) {
    params.set('symbol', query.symbol.toUpperCase());
  }
  if (query.orderId !== undefined) {
    params.set('orderId', query.orderId);
  }
  const qs = params.toString();
  const res = await requestJsonWithMeta(
    qs.length > 0 ? `/api/v1/paper/fills?${qs}` : '/api/v1/paper/fills',
    PaperFillsListResponseSchema,
  );
  return {
    items: res.data.items,
    nextCursor: res.nextCursor,
  };
}

export function previewRisk(payload: RiskPreviewRequest): Promise<RiskPreviewResponse> {
  return requestJson('/api/v1/risk/preview', RiskPreviewResponseSchema, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function overridePaperTilt(reason: string): Promise<SafetyStateResponse> {
  return requestJson('/api/v1/safety/tilt/override', SafetyStateResponseSchema, {
    method: 'POST',
    body: JSON.stringify({
      scope: 'PAPER',
      confirmationPhrase: 'OVERRIDE_TILT',
      reason,
    }),
  });
}
