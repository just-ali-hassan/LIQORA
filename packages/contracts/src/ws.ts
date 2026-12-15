import { z } from 'zod';
import { UtcMsSchema } from './common.js';

/**
 * Always-subscribed global WebSocket topics (`API.md §7.2`).
 */
export const WsGlobalTopicSchema = z.enum([
  'signals',
  'risk_state',
  'paper_ledger',
  'execution',
  'alerts',
  'system_health',
  'mode_state',
  'turbo',
]);
export type WsGlobalTopic = z.infer<typeof WsGlobalTopicSchema>;

/**
 * Valid multiplexed `/ws` topic name (global topics or `market:<sym>:<tf>` / `overlays:<sym>:<tf>`).
 */
export const WsTopicSchema = z.union([
  WsGlobalTopicSchema,
  z.string().regex(/^(market|overlays):[A-Z0-9_-]+:(15m|1h|4h|1D)$/),
]);
export type WsTopic = z.infer<typeof WsTopicSchema>;

/**
 * Client -> Server WebSocket frames (`API.md §7.3`).
 */
export const WsClientFrameSchema = z.discriminatedUnion('op', [
  z.object({
    v: z.literal(1),
    op: z.literal('subscribe'),
    topics: z.array(WsTopicSchema).min(1).max(32),
  }),
  z.object({
    v: z.literal(1),
    op: z.literal('unsubscribe'),
    topics: z.array(WsTopicSchema).min(1).max(32),
  }),
  z.object({
    v: z.literal(1),
    op: z.literal('pong'),
    sentAtUtcMs: UtcMsSchema,
  }),
]);
export type WsClientFrame = z.infer<typeof WsClientFrameSchema>;

/**
 * Server -> Client WebSocket frames (`API.md §7.3`, `ARCHITECTURE.md §6`).
 */
export const WsServerFrameSchema = z.discriminatedUnion('kind', [
  z.object({
    v: z.literal(1),
    kind: z.literal('delta'),
    topic: WsTopicSchema,
    seq: z.number().int().positive(),
    snapshotVersion: z.number().int().nonnegative(),
    sentAtUtcMs: UtcMsSchema,
    data: z.unknown(),
  }),
  z.object({
    v: z.literal(1),
    kind: z.literal('snapshot_ref'),
    topic: WsTopicSchema,
    seq: z.number().int().nonnegative(),
    snapshotVersion: z.number().int().nonnegative(),
    sentAtUtcMs: UtcMsSchema,
    data: z.unknown(),
  }),
  z.object({
    v: z.literal(1),
    kind: z.literal('ping'),
    sentAtUtcMs: UtcMsSchema,
  }),
  z.object({
    v: z.literal(1),
    kind: z.literal('error'),
    topic: WsTopicSchema.optional(),
    code: z.enum(['RESYNC_REQUIRED', 'INVALID_FRAME', 'UNAUTHORIZED']),
    message: z.string().min(1),
    expectedSeq: z.number().int().nonnegative().optional(),
  }),
]);
export type WsServerFrame = z.infer<typeof WsServerFrameSchema>;
