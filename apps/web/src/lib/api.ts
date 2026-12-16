import {
  AI_EXPLAIN_PROMPT_VERSION,
  AI_JOURNAL_REVIEW_PROMPT_VERSION,
  AiExplanationResultSchema,
  AlertEventSchema,
  AlertListResponseSchema,
  AlertRuleListResponseSchema,
  AlertRuleSchema,
  AnalysisSnapshotPayloadSchema,
  ApiErrorResponseSchema,
  ApprovalTicketSchema,
  AuthSessionResponseSchema,
  BacktestRunDetailSchema,
  BacktestRunsListResponseSchema,
  BacktestTradesListResponseSchema,
  DataProvenanceSchema,
  DeleteAlertRuleResponseSchema,
  DeleteAttachmentResponseSchema,
  DeleteJournalEntryResponseSchema,
  DismissAlertResponseSchema,
  ExecutionAccountSchema,
  ExecutionBrokerStatusSchema,
  ExecutionFillSchema,
  ExecutionOrderSchema,
  ExecutionPositionSchema,
  JournalAiReviewResultSchema,
  JournalAttachmentDescriptorSchema,
  JournalEntrySchema,
  JournalListResponseSchema,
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
  RiskEvaluationVerdictSchema,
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
  SystemBackupsListResponseSchema,
  SystemHealthSchema,
  SystemIntegrityResponseSchema,
  SystemStatusSchema,
  TelegramStatusResponseSchema,
  TestAlertResponseSchema,
  TranslateStrategyResultSchema,
  TriggerBackupResponseSchema,
  TurboEvaluationRecordSchema,
  TurboStatusResponseSchema,
  ValidateStrategyResponseSchema,
  WatchlistItemSchema,
  apiSuccessSchema,
  z,
  type AiExplanationResult,
  type AlertEvent,
  type AlertEventType,
  type AlertRule,
  type AlertSeverity,
  type AnalysisSnapshotPayload,
  type ApprovalTicket,
  type ApprovalTicketStatus,
  type ArmTurboRequest,
  type AuthSessionResponse,
  type BacktestRunDetail,
  type BacktestRunSummary,
  type BacktestTradeRecord,
  type ClientOrderId,
  type CloneStrategyRequest,
  type ClosePaperPositionRequest,
  type CreateAlertRuleRequest,
  type CreateApprovalRequest,
  type CreateBacktestRequest,
  type CreateJournalEntryRequest,
  type CreateReplaySessionRequest,
  type CreateStrategyRequest,
  type CreateStrategyVersionRequest,
  type DataProvenance,
  type DeleteAlertRuleResponse,
  type DeleteAttachmentResponse,
  type DeleteJournalEntryResponse,
  type DismissAlertResponse,
  type ExecutionAccount,
  type ExecutionBrokerStatus,
  type ExecutionFill,
  type ExecutionOrder,
  type ExecutionOrderStatus,
  type ExecutionPosition,
  type ExecutionPositionStatus,
  type ExecutionTarget,
  type JournalAiReviewResult,
  type JournalAttachmentDescriptor,
  type JournalEntry,
  type JournalEnvironment,
  type JournalOutcome,
  type MarketCandlesResponse,
  type MarketProviderInfo,
  type MarketSnapshot,
  type PaperAccountResetRequest,
  type PaperFill,
  type PaperOrder,
  type PaperOrderStatus,
  type PaperPosition,
  type PaperPositionStatus,
  type PatchTurboPolicyRequest,
  type PlacePaperOrderRequest,
  type ReplaySessionState,
  type RiskEvaluationVerdict,
  type RiskPreviewRequest,
  type RiskPreviewResponse,
  type RiskState,
  type SafetyStateResponse,
  type SettingRecord,
  type SettingsBundleResponse,
  type SetupGrade,
  type SignalRecord,
  type StrategyDetailResponse,
  type StrategySummary,
  type StrategyVersionRecord,
  type SystemBackupsListResponse,
  type SystemHealth,
  type SystemIntegrityResponse,
  type SystemStatus,
  type TelegramStatusResponse,
  type TestAlertRequest,
  type TestAlertResponse,
  type Timeframe,
  type TranslateStrategyRequest,
  type TranslateStrategyResult,
  type TriggerBackupRequest,
  type TriggerBackupResponse,
  type TurboEvaluationOutcome,
  type TurboEvaluationRecord,
  type TurboStatusResponse,
  type UiSettings,
  type UpdateAlertRuleRequest,
  type UpdateJournalEntryRequest,
  type UpdateStrategyRequest,
  type UpdateTurboPolicyRequest,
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
  const isFormData = typeof FormData !== 'undefined' && init?.body instanceof FormData;
  if (init?.body !== undefined && !isFormData && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      cache: 'no-store',
      credentials: 'same-origin',
      headers,
    });
  } catch (err) {
    const offlineMsg =
      typeof navigator !== 'undefined' && navigator.onLine === false
        ? 'Offline mode — network request unavailable.'
        : err instanceof Error && err.message.trim().length > 0
          ? err.message
          : 'Network error communicating with local LIQORA backend.';
    throw new ApiClientError('NETWORK_ERROR', offlineMsg, 0);
  }

  let payload: unknown;
  try {
    payload = (await response.json()) as unknown;
  } catch {
    payload = null;
  }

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

// ============================================================================
// Phase 7 — Trade Journal, Attachments & Alerts (`API.md §5.9–5.10`)
// ============================================================================

export interface FetchJournalParams {
  readonly cursor?: string;
  readonly limit?: number;
  readonly symbol?: string;
  readonly environment?: JournalEnvironment;
  readonly grade?: SetupGrade;
  readonly tag?: string;
  readonly strategyVersionId?: string;
  readonly outcome?: JournalOutcome;
  readonly fromUtcMs?: number;
  readonly toUtcMs?: number;
}

export interface JournalListPage {
  readonly items: JournalEntry[];
  readonly nextCursor: string | null;
}

export async function fetchJournalEntries(
  query: FetchJournalParams = {},
): Promise<JournalListPage> {
  const params = new URLSearchParams();
  if (query.cursor !== undefined) {
    params.set('cursor', query.cursor);
  }
  if (query.limit !== undefined) {
    params.set('limit', String(query.limit));
  }
  if (query.symbol !== undefined && query.symbol.trim().length > 0) {
    params.set('symbol', query.symbol.trim().toUpperCase());
  }
  if (query.environment !== undefined) {
    params.set('environment', query.environment);
  }
  if (query.grade !== undefined) {
    params.set('grade', query.grade);
  }
  if (query.tag !== undefined && query.tag.trim().length > 0) {
    params.set('tag', query.tag.trim());
  }
  if (query.strategyVersionId !== undefined) {
    params.set('strategyVersionId', query.strategyVersionId);
  }
  if (query.outcome !== undefined) {
    params.set('outcome', query.outcome);
  }
  if (query.fromUtcMs !== undefined) {
    params.set('fromUtcMs', String(query.fromUtcMs));
  }
  if (query.toUtcMs !== undefined) {
    params.set('toUtcMs', String(query.toUtcMs));
  }
  const qs = params.toString();
  const res = await requestJsonWithMeta(
    qs.length > 0 ? `/api/v1/journal?${qs}` : '/api/v1/journal',
    JournalListResponseSchema,
  );
  return {
    items: res.data.items,
    nextCursor: res.nextCursor,
  };
}

export function fetchJournalEntryById(id: string): Promise<JournalEntry> {
  return requestJson(`/api/v1/journal/${encodeURIComponent(id)}`, JournalEntrySchema);
}

export function createJournalEntry(payload: CreateJournalEntryRequest): Promise<JournalEntry> {
  return requestJson('/api/v1/journal', JournalEntrySchema, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateJournalEntry(
  id: string,
  payload: UpdateJournalEntryRequest,
): Promise<JournalEntry> {
  return requestJson(`/api/v1/journal/${encodeURIComponent(id)}`, JournalEntrySchema, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function deleteJournalEntry(id: string): Promise<DeleteJournalEntryResponse> {
  return requestJson(
    `/api/v1/journal/${encodeURIComponent(id)}`,
    DeleteJournalEntryResponseSchema,
    {
      method: 'DELETE',
    },
  );
}

export function requestJournalAiReview(
  id: string,
  options: { readonly promptVersion?: string; readonly forceRefresh?: boolean } = {},
): Promise<JournalAiReviewResult> {
  return requestJson(
    `/api/v1/journal/${encodeURIComponent(id)}/review`,
    JournalAiReviewResultSchema,
    {
      method: 'POST',
      body: JSON.stringify({
        promptVersion: options.promptVersion ?? AI_JOURNAL_REVIEW_PROMPT_VERSION,
        forceRefresh: options.forceRefresh ?? false,
      }),
    },
  );
}

export function uploadJournalAttachment(
  entryId: string,
  file: File,
  caption = '',
): Promise<JournalAttachmentDescriptor> {
  const form = new FormData();
  if (caption.trim().length > 0) {
    form.append('caption', caption.trim().slice(0, 300));
  }
  form.append('file', file);
  return requestJson(
    `/api/v1/journal/${encodeURIComponent(entryId)}/attachments`,
    JournalAttachmentDescriptorSchema,
    {
      method: 'POST',
      body: form,
    },
  );
}

export function getJournalAttachmentUrl(attachmentId: string): string {
  return `/api/v1/attachments/${encodeURIComponent(attachmentId)}`;
}

export function deleteJournalAttachment(attachmentId: string): Promise<DeleteAttachmentResponse> {
  return requestJson(
    `/api/v1/attachments/${encodeURIComponent(attachmentId)}`,
    DeleteAttachmentResponseSchema,
    {
      method: 'DELETE',
    },
  );
}

export interface FetchAlertsParams {
  readonly cursor?: string;
  readonly limit?: number;
  readonly eventType?: AlertEventType;
  readonly severity?: AlertSeverity;
  readonly acknowledged?: boolean;
}

export interface AlertsListPage {
  readonly items: AlertEvent[];
  readonly nextCursor: string | null;
}

export async function fetchAlerts(query: FetchAlertsParams = {}): Promise<AlertsListPage> {
  const params = new URLSearchParams();
  if (query.cursor !== undefined) {
    params.set('cursor', query.cursor);
  }
  if (query.limit !== undefined) {
    params.set('limit', String(query.limit));
  }
  if (query.eventType !== undefined) {
    params.set('eventType', query.eventType);
  }
  if (query.severity !== undefined) {
    params.set('severity', query.severity);
  }
  if (query.acknowledged !== undefined) {
    params.set('acknowledged', query.acknowledged ? 'true' : 'false');
  }
  const qs = params.toString();
  const res = await requestJsonWithMeta(
    qs.length > 0 ? `/api/v1/alerts?${qs}` : '/api/v1/alerts',
    AlertListResponseSchema,
  );
  return {
    items: res.data.items,
    nextCursor: res.nextCursor,
  };
}

export function acknowledgeAlert(id: string): Promise<AlertEvent> {
  return requestJson(`/api/v1/alerts/${encodeURIComponent(id)}/acknowledge`, AlertEventSchema, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export function dismissAlert(id: string): Promise<DismissAlertResponse> {
  return requestJson(
    `/api/v1/alerts/${encodeURIComponent(id)}/dismiss`,
    DismissAlertResponseSchema,
    {
      method: 'POST',
      body: JSON.stringify({}),
    },
  );
}

export interface FetchAlertRulesParams {
  readonly enabledOnly?: boolean;
  readonly eventType?: AlertEventType;
}

export async function fetchAlertRules(query: FetchAlertRulesParams = {}): Promise<AlertRule[]> {
  const params = new URLSearchParams();
  if (query.enabledOnly !== undefined) {
    params.set('enabledOnly', query.enabledOnly ? 'true' : 'false');
  }
  if (query.eventType !== undefined) {
    params.set('eventType', query.eventType);
  }
  const qs = params.toString();
  const res = await requestJson(
    qs.length > 0 ? `/api/v1/alert-rules?${qs}` : '/api/v1/alert-rules',
    AlertRuleListResponseSchema,
  );
  return res.items;
}

export function createAlertRule(payload: CreateAlertRuleRequest): Promise<AlertRule> {
  return requestJson('/api/v1/alert-rules', AlertRuleSchema, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateAlertRule(id: string, payload: UpdateAlertRuleRequest): Promise<AlertRule> {
  return requestJson(`/api/v1/alert-rules/${encodeURIComponent(id)}`, AlertRuleSchema, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function deleteAlertRule(id: string): Promise<DeleteAlertRuleResponse> {
  return requestJson(
    `/api/v1/alert-rules/${encodeURIComponent(id)}`,
    DeleteAlertRuleResponseSchema,
    {
      method: 'DELETE',
    },
  );
}

export function fetchTelegramStatus(): Promise<TelegramStatusResponse> {
  return requestJson('/api/v1/alerts/telegram/status', TelegramStatusResponseSchema);
}

export function dispatchTestAlert(
  payload: TestAlertRequest = { severity: 'INFO' },
): Promise<TestAlertResponse> {
  return requestJson('/api/v1/alerts/test', TestAlertResponseSchema, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// ============================================================================
// Phase 8 — Approval-Mode Execution, Orders, Fills & E-Stop (`API.md §5.8`)
// ============================================================================

const ExecutionAccountResponseSchema = z.object({
  account: ExecutionAccountSchema,
  riskState: RiskStateSchema,
});
export interface ExecutionAccountWithRisk {
  readonly account: ExecutionAccount;
  readonly riskState: RiskState;
}

const ExecutionAccountSyncResponseSchema = z.object({
  account: ExecutionAccountSchema,
});

const ApprovalsListResponseSchema = z.object({
  items: z.array(ApprovalTicketSchema),
});

const ApprovalDetailResponseSchema = z.object({
  ticket: ApprovalTicketSchema,
  order: ExecutionOrderSchema.nullable(),
});

const CreateApprovalResponseSchema = z.object({
  idempotentReplay: z.boolean(),
  ticket: ApprovalTicketSchema,
  verdict: RiskEvaluationVerdictSchema,
});
export type CreateApprovalResponse = z.infer<typeof CreateApprovalResponseSchema>;

const ApproveTicketResponseSchema = z.object({
  idempotentReplay: z.boolean(),
  ticket: ApprovalTicketSchema,
  order: ExecutionOrderSchema,
  fills: z.array(ExecutionFillSchema),
});
export type ApproveTicketResponse = z.infer<typeof ApproveTicketResponseSchema>;

const RejectTicketResponseSchema = z.object({
  ticket: ApprovalTicketSchema,
});

const ExecutionOrdersListResponseSchema = z.object({
  items: z.array(ExecutionOrderSchema),
});

const ExecutionOrderDetailResponseSchema = z.object({
  order: ExecutionOrderSchema,
  fills: z.array(ExecutionFillSchema),
});

const ExecutionOrderActionResponseSchema = z.object({
  order: ExecutionOrderSchema,
  ticket: ApprovalTicketSchema.nullable(),
});
export type ExecutionOrderActionResponse = z.infer<typeof ExecutionOrderActionResponseSchema>;

const ExecutionFillsListResponseSchema = z.object({
  items: z.array(ExecutionFillSchema),
});

const ExecutionPositionsListResponseSchema = z.object({
  items: z.array(ExecutionPositionSchema),
});

const EmergencyCloseExecutionResponseSchema = z.object({
  cancelledApprovalsCount: z.number().int().nonnegative(),
  cancelledOrdersCount: z.number().int().nonnegative(),
});
export type EmergencyCloseExecutionResponse = z.infer<typeof EmergencyCloseExecutionResponseSchema>;

export function fetchExecutionStatus(): Promise<ExecutionBrokerStatus> {
  return requestJson('/api/v1/execution/status', ExecutionBrokerStatusSchema);
}

export function fetchExecutionAccount(
  executionTarget: ExecutionTarget = 'testnet',
): Promise<ExecutionAccountWithRisk> {
  const params = new URLSearchParams({ executionTarget });
  return requestJson(
    `/api/v1/execution/account?${params.toString()}`,
    ExecutionAccountResponseSchema,
  );
}

export async function syncExecutionAccount(
  executionTarget: ExecutionTarget = 'testnet',
): Promise<ExecutionAccount> {
  const res = await requestJson(
    '/api/v1/execution/account/sync',
    ExecutionAccountSyncResponseSchema,
    {
      method: 'POST',
      body: JSON.stringify({ executionTarget }),
    },
  );
  return res.account;
}

export function previewExecutionRisk(
  payload: CreateApprovalRequest,
): Promise<RiskEvaluationVerdict> {
  return requestJson('/api/v1/execution/preview', RiskEvaluationVerdictSchema, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchApprovalTickets(
  query: {
    readonly cursor?: string;
    readonly limit?: number;
    readonly status?: ApprovalTicketStatus;
    readonly executionTarget?: ExecutionTarget;
    readonly symbol?: string;
  } = {},
): Promise<{ readonly items: ApprovalTicket[]; readonly nextCursor: string | null }> {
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
  if (query.executionTarget !== undefined) {
    params.set('executionTarget', query.executionTarget);
  }
  if (query.symbol !== undefined && query.symbol.trim().length > 0) {
    params.set('symbol', query.symbol.trim().toUpperCase());
  }
  const qs = params.toString();
  const res = await requestJsonWithMeta(
    qs.length > 0 ? `/api/v1/approvals?${qs}` : '/api/v1/approvals',
    ApprovalsListResponseSchema,
  );
  return {
    items: res.data.items,
    nextCursor: res.nextCursor,
  };
}

export function fetchApprovalTicketById(
  id: string,
): Promise<{ readonly ticket: ApprovalTicket; readonly order: ExecutionOrder | null }> {
  return requestJson(`/api/v1/approvals/${encodeURIComponent(id)}`, ApprovalDetailResponseSchema);
}

export function createApprovalTicket(
  payload: CreateApprovalRequest,
  idempotencyKey: ClientOrderId = payload.idempotencyKey ?? createClientOrderId(),
): Promise<CreateApprovalResponse> {
  return requestJson('/api/v1/approvals', CreateApprovalResponseSchema, {
    method: 'POST',
    headers: {
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify({
      ...payload,
      idempotencyKey,
    }),
  });
}

export function approveApprovalTicket(
  id: string,
  approvalHash: string,
  idempotencyKey: ClientOrderId,
): Promise<ApproveTicketResponse> {
  return requestJson(
    `/api/v1/approvals/${encodeURIComponent(id)}/approve`,
    ApproveTicketResponseSchema,
    {
      method: 'POST',
      headers: {
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({ approvalHash }),
    },
  );
}

export async function rejectApprovalTicket(
  id: string,
  reason = 'Rejected by owner',
): Promise<ApprovalTicket> {
  const res = await requestJson(
    `/api/v1/approvals/${encodeURIComponent(id)}/reject`,
    RejectTicketResponseSchema,
    {
      method: 'POST',
      body: JSON.stringify({ reason }),
    },
  );
  return res.ticket;
}

export async function fetchExecutionOrders(
  query: {
    readonly cursor?: string;
    readonly limit?: number;
    readonly status?: ExecutionOrderStatus;
    readonly executionTarget?: ExecutionTarget;
    readonly symbol?: string;
  } = {},
): Promise<{ readonly items: ExecutionOrder[]; readonly nextCursor: string | null }> {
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
  if (query.executionTarget !== undefined) {
    params.set('executionTarget', query.executionTarget);
  }
  if (query.symbol !== undefined && query.symbol.trim().length > 0) {
    params.set('symbol', query.symbol.trim().toUpperCase());
  }
  const qs = params.toString();
  const res = await requestJsonWithMeta(
    qs.length > 0 ? `/api/v1/execution/orders?${qs}` : '/api/v1/execution/orders',
    ExecutionOrdersListResponseSchema,
  );
  return {
    items: res.data.items,
    nextCursor: res.nextCursor,
  };
}

export function fetchExecutionOrderById(
  id: string,
): Promise<{ readonly order: ExecutionOrder; readonly fills: ExecutionFill[] }> {
  return requestJson(
    `/api/v1/execution/orders/${encodeURIComponent(id)}`,
    ExecutionOrderDetailResponseSchema,
  );
}

export function cancelExecutionOrder(
  id: string,
  reason = 'Cancelled by owner',
): Promise<ExecutionOrderActionResponse> {
  return requestJson(
    `/api/v1/execution/orders/${encodeURIComponent(id)}/cancel`,
    ExecutionOrderActionResponseSchema,
    {
      method: 'POST',
      body: JSON.stringify({ reason }),
    },
  );
}

export function reconcileExecutionOrder(id: string): Promise<ExecutionOrderActionResponse> {
  return requestJson(
    `/api/v1/execution/orders/${encodeURIComponent(id)}/reconcile`,
    ExecutionOrderActionResponseSchema,
    {
      method: 'POST',
      body: JSON.stringify({}),
    },
  );
}

export async function fetchExecutionFills(
  query: {
    readonly cursor?: string;
    readonly limit?: number;
    readonly orderId?: string;
    readonly executionTarget?: ExecutionTarget;
    readonly symbol?: string;
  } = {},
): Promise<{ readonly items: ExecutionFill[]; readonly nextCursor: string | null }> {
  const params = new URLSearchParams();
  if (query.cursor !== undefined) {
    params.set('cursor', query.cursor);
  }
  if (query.limit !== undefined) {
    params.set('limit', String(query.limit));
  }
  if (query.orderId !== undefined) {
    params.set('orderId', query.orderId);
  }
  if (query.executionTarget !== undefined) {
    params.set('executionTarget', query.executionTarget);
  }
  if (query.symbol !== undefined && query.symbol.trim().length > 0) {
    params.set('symbol', query.symbol.trim().toUpperCase());
  }
  const qs = params.toString();
  const res = await requestJsonWithMeta(
    qs.length > 0 ? `/api/v1/execution/fills?${qs}` : '/api/v1/execution/fills',
    ExecutionFillsListResponseSchema,
  );
  return {
    items: res.data.items,
    nextCursor: res.nextCursor,
  };
}

export async function fetchExecutionPositions(
  query: {
    readonly status?: ExecutionPositionStatus;
    readonly executionTarget?: ExecutionTarget;
    readonly symbol?: string;
  } = {},
): Promise<ExecutionPosition[]> {
  const params = new URLSearchParams();
  if (query.status !== undefined) {
    params.set('status', query.status);
  }
  if (query.executionTarget !== undefined) {
    params.set('executionTarget', query.executionTarget);
  }
  if (query.symbol !== undefined && query.symbol.trim().length > 0) {
    params.set('symbol', query.symbol.trim().toUpperCase());
  }
  const qs = params.toString();
  const res = await requestJson(
    qs.length > 0 ? `/api/v1/execution/positions?${qs}` : '/api/v1/execution/positions',
    ExecutionPositionsListResponseSchema,
  );
  return res.items;
}

export function emergencyCloseExecution(
  confirmationPhrase: string,
  reason: string,
  executionTarget: ExecutionTarget = 'testnet',
  idempotencyKey: ClientOrderId = createClientOrderId(),
): Promise<EmergencyCloseExecutionResponse> {
  return requestJson('/api/v1/execution/emergency-close', EmergencyCloseExecutionResponseSchema, {
    method: 'POST',
    headers: {
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify({
      confirmationPhrase,
      reason,
      executionTarget,
    }),
  });
}

// ============================================================================
// Phase 9 — Turbo Execution Controls (`API.md §5.8`)
// ============================================================================

const TurboEvaluationsListResponseSchema = z.object({
  items: z.array(TurboEvaluationRecordSchema),
});

const TurboPolicyUpdateResponseSchema = z.object({
  status: TurboStatusResponseSchema,
  disarmedOnEdit: z.boolean(),
});
export type UpdateTurboPolicyResponse = z.infer<typeof TurboPolicyUpdateResponseSchema>;

export function fetchTurboStatus(): Promise<TurboStatusResponse> {
  return requestJson('/api/v1/turbo/status', TurboStatusResponseSchema);
}

export async function fetchTurboEvaluations(
  query: {
    readonly cursor?: string;
    readonly limit?: number;
    readonly outcome?: TurboEvaluationOutcome;
    readonly symbol?: string;
  } = {},
): Promise<{ readonly items: TurboEvaluationRecord[]; readonly nextCursor: string | null }> {
  const params = new URLSearchParams();
  if (query.cursor !== undefined) {
    params.set('cursor', query.cursor);
  }
  if (query.limit !== undefined) {
    params.set('limit', String(query.limit));
  }
  if (query.outcome !== undefined) {
    params.set('outcome', query.outcome);
  }
  if (query.symbol !== undefined && query.symbol.trim().length > 0) {
    params.set('symbol', query.symbol.trim().toUpperCase());
  }
  const qs = params.toString();
  const res = await requestJsonWithMeta(
    qs.length > 0 ? `/api/v1/turbo/evaluations?${qs}` : '/api/v1/turbo/evaluations',
    TurboEvaluationsListResponseSchema,
  );
  return {
    items: res.data.items,
    nextCursor: res.nextCursor,
  };
}

export function updateTurboPolicy(
  payload: UpdateTurboPolicyRequest,
): Promise<UpdateTurboPolicyResponse> {
  return requestJson('/api/v1/turbo/policy', TurboPolicyUpdateResponseSchema, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function patchTurboPolicy(
  payload: PatchTurboPolicyRequest,
): Promise<UpdateTurboPolicyResponse> {
  return requestJson('/api/v1/turbo/policy', TurboPolicyUpdateResponseSchema, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function armTurboMode(payload: ArmTurboRequest): Promise<TurboStatusResponse> {
  return requestJson('/api/v1/turbo/arm', TurboStatusResponseSchema, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function disarmTurboMode(reason = 'Owner manual disarm'): Promise<TurboStatusResponse> {
  return requestJson('/api/v1/turbo/disarm', TurboStatusResponseSchema, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

// ============================================================================
// Phase 10 — System Ops, Backup/Integrity & Remote Owner Auth (`API.md §5.1`)
// ============================================================================

const AuthPinResponseSchema = z.object({
  authenticated: z.boolean(),
  sessionId: z.string().min(1),
  expiresUtcMs: z.number().int().nonnegative(),
});
export type AuthPinResponse = z.infer<typeof AuthPinResponseSchema>;

const AuthLogoutResponseSchema = z.object({
  revoked: z.boolean(),
});
export type AuthLogoutResponse = z.infer<typeof AuthLogoutResponseSchema>;

const AuthRevokeAllResponseSchema = z.object({
  revokedCount: z.number().int().nonnegative(),
});
export type AuthRevokeAllResponse = z.infer<typeof AuthRevokeAllResponseSchema>;

export function fetchSystemIntegrity(): Promise<SystemIntegrityResponse> {
  return requestJson('/api/v1/system/integrity', SystemIntegrityResponseSchema);
}

export function fetchSystemBackups(): Promise<SystemBackupsListResponse> {
  return requestJson('/api/v1/system/backups', SystemBackupsListResponseSchema);
}

export function triggerSystemBackup(
  payload: TriggerBackupRequest = { kind: 'manual' },
): Promise<TriggerBackupResponse> {
  return requestJson('/api/v1/system/backups', TriggerBackupResponseSchema, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function fetchAuthSession(): Promise<AuthSessionResponse> {
  return requestJson('/api/v1/auth/session', AuthSessionResponseSchema);
}

export function authenticateOwnerPin(passphraseOrPin: string): Promise<AuthPinResponse> {
  return requestJson('/api/v1/auth/pin', AuthPinResponseSchema, {
    method: 'POST',
    body: JSON.stringify({ passphrase: passphraseOrPin }),
  });
}

export function logoutOwnerSession(): Promise<AuthLogoutResponse> {
  return requestJson('/api/v1/auth/logout', AuthLogoutResponseSchema, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export function revokeAllOwnerSessions(): Promise<AuthRevokeAllResponse> {
  return requestJson('/api/v1/auth/revoke-all', AuthRevokeAllResponseSchema, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}
