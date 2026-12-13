import {
  ApiErrorResponseSchema,
  MarketCandlesResponseSchema,
  MarketProviderInfoSchema,
  MarketSnapshotSchema,
  SafetyStateResponseSchema,
  SettingRecordSchema,
  SettingsBundleResponseSchema,
  SystemHealthSchema,
  SystemStatusSchema,
  WatchlistItemSchema,
  apiSuccessSchema,
  z,
  type MarketCandlesResponse,
  type MarketProviderInfo,
  type MarketSnapshot,
  type SafetyStateResponse,
  type SettingRecord,
  type SettingsBundleResponse,
  type SystemHealth,
  type SystemStatus,
  type Timeframe,
  type UiSettings,
  type WatchlistItem,
} from '@liqora/contracts';

export class ApiClientError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'ApiClientError';
    this.code = code;
    this.status = status;
  }
}

async function requestJson<TData>(
  path: string,
  schema: z.ZodType<TData>,
  init?: RequestInit,
): Promise<TData> {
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
    const parsedErr = ApiErrorResponseSchema.safeParse(payload);
    if (parsedErr.success) {
      throw new ApiClientError(
        parsedErr.data.error.code,
        parsedErr.data.error.message,
        response.status,
      );
    }
    throw new ApiClientError(
      'HTTP_ERROR',
      `Request failed with status ${response.status}`,
      response.status,
    );
  }

  const parsedOk = apiSuccessSchema(schema).parse(payload);
  return parsedOk.data;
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
