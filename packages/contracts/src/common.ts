import { z } from 'zod';

/**
 * 26-character Crockford Base32 ULID identifier.
 */
export const UlidSchema = z
  .string()
  .regex(/^[0-9A-HJKMNP-TV-Z]{26}$/, 'Expected 26-character Crockford Base32 ULID');
export type Ulid = z.infer<typeof UlidSchema>;

/**
 * UTC epoch milliseconds integer timestamp.
 */
export const UtcMsSchema = z.number().int().nonnegative();
export type UtcMs = z.infer<typeof UtcMsSchema>;

/**
 * Canonical fixed-precision decimal string (zero IEEE-754 float drift).
 */
export const DecimalStringSchema = z
  .string()
  .regex(/^-?\d+(\.\d+)?$/, 'Expected canonical decimal string');
export type DecimalString = z.infer<typeof DecimalStringSchema>;

/**
 * Idempotent order correlation identifier (`lq-<ULID>`).
 */
export const ClientOrderIdSchema = z
  .string()
  .regex(/^lq-[0-9A-HJKMNP-TV-Z]{26}$/, 'Expected lq-<ULID> clientOrderId');
export type ClientOrderId = z.infer<typeof ClientOrderIdSchema>;

/**
 * Supported candlestick timeframes across v1.
 */
export const TimeframeSchema = z.enum(['15m', '1h', '4h', '1D']);
export type Timeframe = z.infer<typeof TimeframeSchema>;

/**
 * Supported market asset classes.
 */
export const AssetClassSchema = z.enum(['CRYPTO', 'FOREX', 'METAL', 'INDEX', 'COMMODITY']);
export type AssetClass = z.infer<typeof AssetClassSchema>;

/**
 * Supported display timezones (internal storage remains strict UTC).
 */
export const DisplayTimezoneSchema = z.enum(['America/New_York', 'Asia/Karachi', 'UTC']);
export type DisplayTimezone = z.infer<typeof DisplayTimezoneSchema>;

/**
 * Overlay lifecycle status for chart rendering (`DESIGN.md §3.4`).
 */
export const ChartOverlayStatusSchema = z.enum(['ACTIVE', 'MITIGATED', 'INVALIDATED']);
export type ChartOverlayStatus = z.infer<typeof ChartOverlayStatusSchema>;

/**
 * Deterministic Virtual Clock contract injected into time-sensitive subsystems.
 */
export interface Clock {
  nowUtcMs(): number;
}
