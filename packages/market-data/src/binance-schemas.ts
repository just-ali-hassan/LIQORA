import {
  CandleSchema,
  DecimalStringSchema,
  TimeframeSchema,
  UtcMsSchema,
  z,
  type Candle,
  type Timeframe,
} from '@liqora/contracts';
import { timeframeDurationMs } from './rollup.js';

export const BINANCE_SUPPORTED_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'] as const;
export type BinanceSupportedSymbol = (typeof BINANCE_SUPPORTED_SYMBOLS)[number];

export const BinanceIntervalSchema = z.enum(['15m', '1h', '4h', '1d']);
export type BinanceInterval = z.infer<typeof BinanceIntervalSchema>;

export function toBinanceInterval(tf: Timeframe): BinanceInterval {
  switch (tf) {
    case '15m':
      return '15m';
    case '1h':
      return '1h';
    case '4h':
      return '4h';
    case '1D':
      return '1d';
  }
}

export function fromBinanceInterval(interval: BinanceInterval): Timeframe {
  switch (interval) {
    case '15m':
      return '15m';
    case '1h':
      return '1h';
    case '4h':
      return '4h';
    case '1d':
      return '1D';
  }
}

/**
 * Binance Spot `/api/v3/klines` tuple schema.
 * Format: [openTime, open, high, low, close, volume, closeTime, quoteVolume, trades, takerBuyBase, takerBuyQuote, ignore]
 */
export const BinanceRestKlineTupleSchema = z
  .tuple([
    UtcMsSchema,
    DecimalStringSchema,
    DecimalStringSchema,
    DecimalStringSchema,
    DecimalStringSchema,
    DecimalStringSchema,
    UtcMsSchema,
    z.unknown(),
    z.unknown(),
    z.unknown(),
    z.unknown(),
    z.unknown(),
  ])
  .superRefine((tuple, ctx) => {
    const [openTime, , high, low, , , closeTime] = tuple;
    if (closeTime < openTime) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Binance REST kline closeTime must be >= openTime',
      });
    }
    if (Number(high) < Number(low)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Binance REST kline high must be >= low',
      });
    }
  });

export const BinanceRestKlinesResponseSchema = z.array(BinanceRestKlineTupleSchema);
export type BinanceRestKlineTuple = z.infer<typeof BinanceRestKlineTupleSchema>;

export const BinanceWsKlinePayloadSchema = z
  .object({
    t: UtcMsSchema,
    T: UtcMsSchema,
    s: z.string().min(1),
    i: BinanceIntervalSchema,
    o: DecimalStringSchema,
    c: DecimalStringSchema,
    h: DecimalStringSchema,
    l: DecimalStringSchema,
    v: DecimalStringSchema,
    x: z.boolean(),
  })
  .superRefine((k, ctx) => {
    if (k.T < k.t) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Binance WS kline T (closeTime) must be >= t (openTime)',
      });
    }
    if (Number(k.h) < Number(k.l)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Binance WS kline high must be >= low',
      });
    }
  });

export const BinanceWsKlineEventSchema = z.object({
  e: z.literal('kline'),
  E: UtcMsSchema,
  s: z.string().min(1),
  k: BinanceWsKlinePayloadSchema,
});
export type BinanceWsKlineEvent = z.infer<typeof BinanceWsKlineEventSchema>;

export const BinanceWsCombinedStreamSchema = z.object({
  stream: z.string().min(1),
  data: BinanceWsKlineEventSchema,
});

export const BinanceWsInboundMessageSchema = z.union([
  BinanceWsCombinedStreamSchema,
  BinanceWsKlineEventSchema,
]);

export const BinanceServerTimeResponseSchema = z.object({
  serverTime: UtcMsSchema,
});

export const BinanceExchangeInfoSymbolFilterSchema = z.object({
  filterType: z.string().min(1),
  tickSize: DecimalStringSchema.optional(),
  stepSize: DecimalStringSchema.optional(),
});

export const BinanceExchangeInfoResponseSchema = z.object({
  serverTime: UtcMsSchema.optional(),
  symbols: z.array(
    z.object({
      symbol: z.string().min(1),
      status: z.string().min(1).optional(),
      filters: z.array(BinanceExchangeInfoSymbolFilterSchema),
    }),
  ),
});

export function parseBinanceRestKline(
  rawTuple: BinanceRestKlineTuple,
  tf: Timeframe,
  nowUtcMs: number,
): Candle {
  const validTf = TimeframeSchema.parse(tf);
  const [openTimeUtcMs, open, high, low, close, volume] = rawTuple;
  const closeTimeUtcMs = openTimeUtcMs + timeframeDurationMs(validTf);
  const isClosed = nowUtcMs >= closeTimeUtcMs;

  return CandleSchema.parse({
    openTimeUtcMs,
    closeTimeUtcMs,
    open,
    high,
    low,
    close,
    volume,
    isClosed,
  });
}

export function parseBinanceWsKlineEvent(rawJson: unknown): {
  symbol: string;
  tf: Timeframe;
  eventTimeUtcMs: number;
  candle: Candle;
} {
  const parsed = BinanceWsInboundMessageSchema.parse(rawJson);
  const event = 'data' in parsed ? parsed.data : parsed;
  const tf = fromBinanceInterval(event.k.i);
  const openTimeUtcMs = event.k.t;
  const closeTimeUtcMs = openTimeUtcMs + timeframeDurationMs(tf);

  const candle = CandleSchema.parse({
    openTimeUtcMs,
    closeTimeUtcMs,
    open: event.k.o,
    high: event.k.h,
    low: event.k.l,
    close: event.k.c,
    volume: event.k.v,
    isClosed: event.k.x,
  });

  return {
    symbol: event.k.s.toUpperCase(),
    tf,
    eventTimeUtcMs: event.E,
    candle,
  };
}
