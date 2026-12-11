import { z } from 'zod';
import { UtcMsSchema } from './common.js';

/**
 * 3-state per-symbol feed health model (ARCHITECTURE.md §7).
 */
export const FeedStateSchema = z.enum(['HEALTHY', 'MARKET_CLOSED', 'STALE']);
export type FeedState = z.infer<typeof FeedStateSchema>;

/**
 * Explicit data provenance classification.
 */
export const ProvenanceKindSchema = z.enum(['MOCK', 'VERIFIED']);
export type ProvenanceKind = z.infer<typeof ProvenanceKindSchema>;

/**
 * Mandatory provenance block embedded in all market-data, watchlist, overlay, and signal payloads.
 */
export const DataProvenanceSchema = z.object({
  source: z.string().min(1),
  isMock: z.boolean(),
  feedState: FeedStateSchema,
  asOfUtcMs: UtcMsSchema,
});
export type DataProvenance = z.infer<typeof DataProvenanceSchema>;

/**
 * Deterministic Mock QA scenario modes (SETUP.md §4, MCP_CONNECTION.md §3).
 */
export const MockScenarioSchema = z.enum([
  'normal',
  'liquidity_sweep',
  'stale_dropout',
  'market_closed',
]);
export type MockScenario = z.infer<typeof MockScenarioSchema>;
