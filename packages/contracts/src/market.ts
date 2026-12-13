import { z } from 'zod';
import { SignalRecordSchema } from './analysis.js';
import {
  AssetClassSchema,
  ChartOverlayStatusSchema,
  DecimalStringSchema,
  TimeframeSchema,
  UtcMsSchema,
} from './common.js';
import { DataProvenanceSchema, FeedStateSchema, ProvenanceKindSchema } from './provenance.js';

/**
 * Persisted instrument metadata record (`instruments` table).
 */
export const InstrumentSchema = z.object({
  provider: z
    .string()
    .min(1)
    .refine((v) => v !== 'mock', {
      message: "Instruments table cannot persist 'mock' provider",
    }),
  symbol: z.string().min(1),
  assetClass: AssetClassSchema,
  priceScale: z.number().int().min(0).max(12),
  qtyScale: z.number().int().min(0).max(12),
  tickSize: DecimalStringSchema,
  stepSize: DecimalStringSchema,
  sessionProfile: z.string().min(1),
  isWatchlist: z.boolean(),
  isEnabled: z.boolean(),
  updatedUtcMs: UtcMsSchema,
});
export type Instrument = z.infer<typeof InstrumentSchema>;

/**
 * API / WS canonical decimal candle payload.
 */
export const CandleSchema = z.object({
  openTimeUtcMs: UtcMsSchema,
  closeTimeUtcMs: UtcMsSchema,
  open: DecimalStringSchema,
  high: DecimalStringSchema,
  low: DecimalStringSchema,
  close: DecimalStringSchema,
  volume: DecimalStringSchema,
  isClosed: z.boolean(),
});
export type Candle = z.infer<typeof CandleSchema>;

/**
 * Storage-scaled integer OHLC candle representation (`DATABASE.md §4`).
 */
export const ScaledCandleSchema = z.object({
  provider: z.string().min(1),
  symbol: z.string().min(1),
  tf: TimeframeSchema,
  openTimeUtcMs: UtcMsSchema,
  closeTimeUtcMs: UtcMsSchema,
  openScaled: z.number().int(),
  highScaled: z.number().int(),
  lowScaled: z.number().int(),
  closeScaled: z.number().int(),
  volume: DecimalStringSchema,
  ingestedUtcMs: UtcMsSchema,
});
export type ScaledCandle = z.infer<typeof ScaledCandleSchema>;

/**
 * Watchlist symbol entry with embedded provenance.
 */
export const WatchlistItemSchema = z.object({
  symbol: z.string().min(1),
  assetClass: AssetClassSchema,
  lastPrice: DecimalStringSchema,
  change24hPct: z.number(),
  provenance: DataProvenanceSchema,
  readyTimeframes: z.array(TimeframeSchema).optional(),
});
export type WatchlistItem = z.infer<typeof WatchlistItemSchema>;

/**
 * REST response payload for `GET /api/v1/market/candles`.
 */
export const MarketCandlesResponseSchema = z.object({
  symbol: z.string().min(1),
  tf: TimeframeSchema,
  provenance: DataProvenanceSchema,
  candles: z.array(CandleSchema),
});
export type MarketCandlesResponse = z.infer<typeof MarketCandlesResponseSchema>;

/**
 * Placeholder/deterministic overlay descriptor for chart rendering.
 */
export const ChartOverlaySchema = z.object({
  id: z.string().min(1),
  kind: z.enum(['OB', 'FVG', 'LIQUIDITY', 'BOS', 'CHOCH', 'POI', 'ENTRY_SL_TP', 'KILLZONE']),
  label: z.string().min(1),
  isPlaceholder: z.boolean(),
  status: ChartOverlayStatusSchema.optional(),
  startUtcMs: UtcMsSchema,
  endUtcMs: UtcMsSchema.optional(),
  highPrice: DecimalStringSchema.optional(),
  lowPrice: DecimalStringSchema.optional(),
  price: DecimalStringSchema.optional(),
});
export type ChartOverlay = z.infer<typeof ChartOverlaySchema>;

/**
 * REST snapshot payload for `/ws` snapshot-then-delta resync (`GET /api/v1/snapshots/market`).
 */
export const MarketSnapshotSchema = z.object({
  snapshotVersion: z.number().int().nonnegative(),
  seq: z.number().int().nonnegative(),
  symbol: z.string().min(1),
  tf: TimeframeSchema,
  provenance: DataProvenanceSchema,
  candles: z.array(CandleSchema),
  overlays: z.array(ChartOverlaySchema),
  activeSignal: SignalRecordSchema.nullable(),
});
export type MarketSnapshot = z.infer<typeof MarketSnapshotSchema>;

/**
 * Watchlist update request (`PUT /api/v1/watchlist`).
 */
export const UpdateWatchlistRequestSchema = z.object({
  symbols: z.array(z.string().trim().min(1).max(20)).min(1).max(50),
});
export type UpdateWatchlistRequest = z.infer<typeof UpdateWatchlistRequestSchema>;

/**
 * Query parameters for `GET /api/v1/market/candles` (`API.md §2.3, §5.2`).
 */
export const MarketCandlesQuerySchema = z.object({
  symbol: z.string().trim().min(1),
  tf: TimeframeSchema,
  fromUtcMs: z.coerce.number().int().nonnegative().optional(),
  toUtcMs: z.coerce.number().int().nonnegative().optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(500),
});
export type MarketCandlesQuery = z.infer<typeof MarketCandlesQuerySchema>;

/**
 * Query parameters for `GET /api/v1/snapshots/market` (`API.md §5.2`).
 */
export const MarketSnapshotQuerySchema = z.object({
  symbol: z.string().trim().min(1),
  tf: TimeframeSchema,
});
export type MarketSnapshotQuery = z.infer<typeof MarketSnapshotQuerySchema>;

/**
 * Adapter metadata returned by `GET /api/v1/market/providers` (`API.md §5.2`).
 * Never contains secrets or credentials.
 */
export const MarketProviderInfoSchema = z.object({
  id: z.string().min(1),
  provenance: ProvenanceKindSchema,
  feedState: FeedStateSchema,
  configured: z.boolean(),
  symbols: z.array(z.string().min(1)),
  lastBackfillUtcMs: UtcMsSchema.nullable().optional(),
  capabilities: z.object({
    supportedTimeframes: z.array(TimeframeSchema),
    supportsLiveStream: z.boolean(),
    hasScheduledClosures: z.boolean(),
  }),
});
export type MarketProviderInfo = z.infer<typeof MarketProviderInfoSchema>;
