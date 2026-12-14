import type Database from 'better-sqlite3';
import { ulid } from 'ulid';
import {
  CreateJournalEntryRequestSchema,
  JournalActualSnapshotSchema,
  JournalAiReviewResultSchema,
  JournalAttachmentDescriptorSchema,
  JournalEntrySchema,
  JournalPlannedSnapshotSchema,
  JournalRuleContextSchema,
  JournalTagSchema,
  UpdateJournalEntryRequestSchema,
  type Clock,
  type CreateJournalEntryRequest,
  type JournalAiReviewResult,
  type JournalAttachmentDescriptor,
  type JournalEntry,
  type JournalEnvironment,
  type JournalOutcome,
  type SetupGrade,
  type UpdateJournalEntryRequest,
} from '@liqora/contracts';
import { z } from '@liqora/contracts';
import type { AttachmentStore } from '../attachment-store.js';
import type { AuditRepo } from './audit-repo.js';

export type JournalRepoErrorCode =
  'NOT_FOUND' | 'VALIDATION_ERROR' | 'ATTACHMENT_STORE_UNCONFIGURED';

export class JournalRepoError extends Error {
  readonly code: JournalRepoErrorCode;

  constructor(code: JournalRepoErrorCode, message: string) {
    super(message);
    this.name = 'JournalRepoError';
    this.code = code;
  }
}

export interface JournalAuditMeta {
  readonly source: string;
  readonly correlationId?: string | null;
}

export interface ListJournalEntriesOptions {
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

export interface ListJournalEntriesResult {
  readonly items: JournalEntry[];
  readonly nextCursor: string | null;
}

export interface AddJournalAttachmentInput {
  readonly journalEntryId: string;
  readonly buffer: Buffer;
  readonly claimedMimeType?: string;
  readonly caption?: string;
  readonly audit: JournalAuditMeta;
}

export interface SaveJournalAiReviewInput {
  readonly result: JournalAiReviewResult;
  readonly source: string;
  readonly correlationId?: string | null;
}

interface RawJournalEntryRow {
  id: string;
  environment: string;
  signal_id: string | null;
  paper_position_id: string | null;
  backtest_trade_id: string | null;
  live_position_id: string | null;
  strategy_version_id: string | null;
  symbol: string;
  tf: string;
  side: string | null;
  setup_grade: string | null;
  planned_json: string;
  actual_json: string;
  rule_context_json: string;
  tags_json: string;
  emotion_notes: string;
  owner_notes: string;
  ai_review_json: string | null;
  opened_utc_ms: number;
  closed_utc_ms: number | null;
  created_utc_ms: number;
  updated_utc_ms: number;
}

interface RawJournalAttachmentRow {
  id: string;
  journal_entry_id: string;
  rel_path: string;
  mime_type: string;
  byte_size: number;
  sha256: string;
  caption: string;
  created_utc_ms: number;
}

interface RawJournalAiReviewRow {
  id: string;
  journal_entry_id: string;
  prompt_version: string;
  input_hash: string;
  review_mode: string;
  provider: string;
  model: string;
  latency_ms: number;
  degraded_reason: string | null;
  review_json: string;
  token_usage_json: string | null;
  generated_utc_ms: number;
  created_utc_ms: number;
  updated_utc_ms: number;
}

function encodeCursor(openedUtcMs: number, id: string): string {
  return Buffer.from(`${openedUtcMs}|${id}`, 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): { openedUtcMs: number; id: string } {
  let decoded: string;
  try {
    decoded = Buffer.from(cursor, 'base64url').toString('utf8');
  } catch {
    throw new JournalRepoError('VALIDATION_ERROR', 'Invalid journal pagination cursor.');
  }
  const parts = decoded.split('|');
  if (parts.length !== 2) {
    throw new JournalRepoError('VALIDATION_ERROR', 'Invalid journal pagination cursor.');
  }
  const openedUtcMs = Number(parts[0]);
  const id = parts[1];
  if (!Number.isInteger(openedUtcMs) || openedUtcMs < 0 || !id) {
    throw new JournalRepoError('VALIDATION_ERROR', 'Invalid journal pagination cursor.');
  }
  return { openedUtcMs, id };
}

function mapAttachmentRow(row: RawJournalAttachmentRow): JournalAttachmentDescriptor {
  return JournalAttachmentDescriptorSchema.parse({
    id: row.id,
    journalEntryId: row.journal_entry_id,
    relPath: row.rel_path,
    mimeType: row.mime_type,
    byteSize: row.byte_size,
    sha256: row.sha256,
    caption: row.caption,
    createdUtcMs: row.created_utc_ms,
  });
}

function mapAiReviewRow(row: RawJournalAiReviewRow, cached: boolean): JournalAiReviewResult {
  const review = JSON.parse(row.review_json) as unknown;
  const tokenUsage =
    row.token_usage_json !== null ? (JSON.parse(row.token_usage_json) as unknown) : undefined;

  return JournalAiReviewResultSchema.parse({
    journalEntryId: row.journal_entry_id,
    promptVersion: row.prompt_version,
    inputHash: row.input_hash,
    reviewMode: row.review_mode,
    provider: row.provider,
    model: row.model,
    cached,
    generatedUtcMs: row.generated_utc_ms,
    latencyMs: row.latency_ms,
    degradedReason: row.degraded_reason,
    review,
    ...(tokenUsage !== undefined ? { tokenUsage } : {}),
  });
}

function mapEntryRow(
  row: RawJournalEntryRow,
  attachments: JournalAttachmentDescriptor[],
): JournalEntry {
  const planned = JournalPlannedSnapshotSchema.parse(JSON.parse(row.planned_json) as unknown);
  const actual = JournalActualSnapshotSchema.parse(JSON.parse(row.actual_json) as unknown);
  const ruleContext = JournalRuleContextSchema.parse(JSON.parse(row.rule_context_json) as unknown);
  const tags = z.array(JournalTagSchema).parse(JSON.parse(row.tags_json) as unknown);
  const aiReview =
    row.ai_review_json !== null
      ? JournalAiReviewResultSchema.parse(JSON.parse(row.ai_review_json) as unknown)
      : null;

  return JournalEntrySchema.parse({
    id: row.id,
    environment: row.environment,
    signalId: row.signal_id,
    paperPositionId: row.paper_position_id,
    backtestTradeId: row.backtest_trade_id,
    livePositionId: row.live_position_id,
    strategyVersionId: row.strategy_version_id,
    symbol: row.symbol,
    tf: row.tf,
    side: row.side,
    setupGrade: row.setup_grade,
    planned,
    actual,
    ruleContext,
    tags,
    emotionNotes: row.emotion_notes,
    ownerNotes: row.owner_notes,
    aiReview,
    attachments,
    openedUtcMs: row.opened_utc_ms,
    closedUtcMs: row.closed_utc_ms,
    createdUtcMs: row.created_utc_ms,
    updatedUtcMs: row.updated_utc_ms,
  });
}

/**
 * Persists Trade Journal entries, disk-backed PNG/WebP attachment descriptors, and cached
 * `(journalEntryId, promptVersion)` AI post-trade reviews with hash-chained `audit_events`
 * (`DATABASE.md §6.6, §8`).
 */
export class JournalRepo {
  readonly #sqlite: Database.Database;
  readonly #auditRepo: AuditRepo;
  readonly #clock: Clock;
  readonly #attachmentStore: AttachmentStore | undefined;

  constructor(
    sqlite: Database.Database,
    auditRepo: AuditRepo,
    clock: Clock,
    attachmentStore?: AttachmentStore,
  ) {
    this.#sqlite = sqlite;
    this.#auditRepo = auditRepo;
    this.#clock = clock;
    this.#attachmentStore = attachmentStore;
  }

  #requireAttachmentStore(): AttachmentStore {
    if (!this.#attachmentStore) {
      throw new JournalRepoError(
        'ATTACHMENT_STORE_UNCONFIGURED',
        'AttachmentStore is not configured for this storage runtime.',
      );
    }
    return this.#attachmentStore;
  }

  #listAttachmentsForEntryIds(
    entryIds: readonly string[],
  ): Map<string, JournalAttachmentDescriptor[]> {
    const grouped = new Map<string, JournalAttachmentDescriptor[]>();
    if (entryIds.length === 0) {
      return grouped;
    }
    const placeholders = entryIds.map(() => '?').join(',');
    const rows = this.#sqlite
      .prepare(
        `SELECT * FROM journal_attachments
         WHERE journal_entry_id IN (${placeholders})
         ORDER BY created_utc_ms ASC, id ASC`,
      )
      .all(...entryIds) as RawJournalAttachmentRow[];

    for (const row of rows) {
      const descriptor = mapAttachmentRow(row);
      const list = grouped.get(descriptor.journalEntryId);
      if (list) {
        list.push(descriptor);
      } else {
        grouped.set(descriptor.journalEntryId, [descriptor]);
      }
    }
    return grouped;
  }

  createEntry(rawInput: CreateJournalEntryRequest, audit: JournalAuditMeta): JournalEntry {
    const input = CreateJournalEntryRequestSchema.parse(rawInput);
    const nowUtcMs = this.#clock.nowUtcMs();
    const id = ulid(nowUtcMs);
    const openedUtcMs = input.openedUtcMs ?? nowUtcMs;

    const plannedJson = JSON.stringify(input.planned);
    const actualJson = JSON.stringify(input.actual);
    const ruleContextJson = JSON.stringify(input.ruleContext);
    const tagsJson = JSON.stringify(input.tags);

    const txn = this.#sqlite.transaction(() => {
      this.#sqlite
        .prepare(
          `INSERT INTO journal_entries (
            id, environment, signal_id, paper_position_id, backtest_trade_id, live_position_id,
            strategy_version_id, symbol, tf, side, setup_grade,
            planned_json, actual_json, rule_context_json, tags_json,
            emotion_notes, owner_notes, ai_review_json,
            opened_utc_ms, closed_utc_ms, created_utc_ms, updated_utc_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.environment,
          input.signalId,
          input.paperPositionId,
          input.backtestTradeId,
          input.livePositionId,
          input.strategyVersionId,
          input.symbol,
          input.tf,
          input.side,
          input.setupGrade,
          plannedJson,
          actualJson,
          ruleContextJson,
          tagsJson,
          input.emotionNotes,
          input.ownerNotes,
          null,
          openedUtcMs,
          input.closedUtcMs,
          nowUtcMs,
          nowUtcMs,
        );

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'JournalEntryCreated',
        occurredUtcMs: nowUtcMs,
        source: audit.source,
        correlationId: audit.correlationId ?? null,
        payload: {
          journalEntryId: id,
          environment: input.environment,
          symbol: input.symbol,
          tf: input.tf,
          setupGrade: input.setupGrade,
          signalId: input.signalId,
          paperPositionId: input.paperPositionId,
          backtestTradeId: input.backtestTradeId,
        },
      });
    });

    try {
      txn.immediate();
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      if (code === 'SQLITE_CONSTRAINT_FOREIGNKEY') {
        throw new JournalRepoError(
          'VALIDATION_ERROR',
          'Referenced signal, trade, or strategy version does not exist.',
        );
      }
      throw error;
    }

    return JournalEntrySchema.parse({
      id,
      environment: input.environment,
      signalId: input.signalId,
      paperPositionId: input.paperPositionId,
      backtestTradeId: input.backtestTradeId,
      livePositionId: input.livePositionId,
      strategyVersionId: input.strategyVersionId,
      symbol: input.symbol,
      tf: input.tf,
      side: input.side,
      setupGrade: input.setupGrade,
      planned: input.planned,
      actual: input.actual,
      ruleContext: input.ruleContext,
      tags: input.tags,
      emotionNotes: input.emotionNotes,
      ownerNotes: input.ownerNotes,
      aiReview: null,
      attachments: [],
      openedUtcMs,
      closedUtcMs: input.closedUtcMs,
      createdUtcMs: nowUtcMs,
      updatedUtcMs: nowUtcMs,
    });
  }

  getEntryById(id: string): JournalEntry | null {
    const row = this.#sqlite
      .prepare('SELECT * FROM journal_entries WHERE id = ? LIMIT 1')
      .get(id) as RawJournalEntryRow | undefined;

    if (!row) {
      return null;
    }

    const attachments = this.#listAttachmentsForEntryIds([row.id]).get(row.id) ?? [];
    return mapEntryRow(row, attachments);
  }

  listEntries(options: ListJournalEntriesOptions = {}): ListJournalEntriesResult {
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (options.cursor) {
      const decoded = decodeCursor(options.cursor);
      conditions.push('(opened_utc_ms < ? OR (opened_utc_ms = ? AND id < ?))');
      params.push(decoded.openedUtcMs, decoded.openedUtcMs, decoded.id);
    }
    if (options.symbol !== undefined) {
      conditions.push('symbol = ?');
      params.push(options.symbol);
    }
    if (options.environment !== undefined) {
      conditions.push('environment = ?');
      params.push(options.environment);
    }
    if (options.grade !== undefined) {
      conditions.push('setup_grade = ?');
      params.push(options.grade);
    }
    if (options.tag !== undefined) {
      conditions.push('EXISTS (SELECT 1 FROM json_each(tags_json) WHERE value = ?)');
      params.push(options.tag);
    }
    if (options.strategyVersionId !== undefined) {
      conditions.push('strategy_version_id = ?');
      params.push(options.strategyVersionId);
    }
    if (options.fromUtcMs !== undefined) {
      conditions.push('opened_utc_ms >= ?');
      params.push(options.fromUtcMs);
    }
    if (options.toUtcMs !== undefined) {
      conditions.push('opened_utc_ms <= ?');
      params.push(options.toUtcMs);
    }
    if (options.outcome !== undefined) {
      if (options.outcome === 'OPEN') {
        conditions.push("closed_utc_ms IS NULL AND json_extract(actual_json, '$.pnl') IS NULL");
      } else if (options.outcome === 'WIN') {
        conditions.push(
          "json_extract(actual_json, '$.pnl') IS NOT NULL AND CAST(json_extract(actual_json, '$.pnl') AS REAL) > 0",
        );
      } else if (options.outcome === 'LOSS') {
        conditions.push(
          "json_extract(actual_json, '$.pnl') IS NOT NULL AND CAST(json_extract(actual_json, '$.pnl') AS REAL) < 0",
        );
      } else if (options.outcome === 'BREAKEVEN') {
        conditions.push(
          "json_extract(actual_json, '$.pnl') IS NOT NULL AND CAST(json_extract(actual_json, '$.pnl') AS REAL) = 0",
        );
      }
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.#sqlite
      .prepare(
        `SELECT * FROM journal_entries
         ${whereClause}
         ORDER BY opened_utc_ms DESC, id DESC
         LIMIT ?`,
      )
      .all(...params, limit + 1) as RawJournalEntryRow[];

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const attachmentsByEntry = this.#listAttachmentsForEntryIds(pageRows.map((r) => r.id));
    const items = pageRows.map((row) => mapEntryRow(row, attachmentsByEntry.get(row.id) ?? []));

    const last = items.at(-1);
    const nextCursor = hasMore && last ? encodeCursor(last.openedUtcMs, last.id) : null;

    return { items, nextCursor };
  }

  updateEntry(
    id: string,
    rawPatch: UpdateJournalEntryRequest,
    audit: JournalAuditMeta,
  ): JournalEntry {
    const patch = UpdateJournalEntryRequestSchema.parse(rawPatch);
    const existing = this.getEntryById(id);
    if (!existing) {
      throw new JournalRepoError('NOT_FOUND', `Journal entry not found: ${id}`);
    }

    const nowUtcMs = this.#clock.nowUtcMs();
    const nextSetupGrade = patch.setupGrade !== undefined ? patch.setupGrade : existing.setupGrade;
    const nextSide = patch.side !== undefined ? patch.side : existing.side;
    const nextActual = patch.actual !== undefined ? patch.actual : existing.actual;
    const nextTags = patch.tags !== undefined ? patch.tags : existing.tags;
    const nextEmotionNotes =
      patch.emotionNotes !== undefined ? patch.emotionNotes : existing.emotionNotes;
    const nextOwnerNotes = patch.ownerNotes !== undefined ? patch.ownerNotes : existing.ownerNotes;
    const nextClosedUtcMs =
      patch.closedUtcMs !== undefined ? patch.closedUtcMs : existing.closedUtcMs;

    const txn = this.#sqlite.transaction(() => {
      this.#sqlite
        .prepare(
          `UPDATE journal_entries
           SET setup_grade = ?, side = ?, actual_json = ?, tags_json = ?,
               emotion_notes = ?, owner_notes = ?, closed_utc_ms = ?, updated_utc_ms = ?
           WHERE id = ?`,
        )
        .run(
          nextSetupGrade,
          nextSide,
          JSON.stringify(nextActual),
          JSON.stringify(nextTags),
          nextEmotionNotes,
          nextOwnerNotes,
          nextClosedUtcMs,
          nowUtcMs,
          id,
        );

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'JournalEntryUpdated',
        occurredUtcMs: nowUtcMs,
        source: audit.source,
        correlationId: audit.correlationId ?? null,
        payload: {
          journalEntryId: id,
          updatedFields: Object.keys(patch).sort(),
        },
      });
    });

    txn.immediate();

    return {
      ...existing,
      setupGrade: nextSetupGrade,
      side: nextSide,
      actual: nextActual,
      tags: nextTags,
      emotionNotes: nextEmotionNotes,
      ownerNotes: nextOwnerNotes,
      closedUtcMs: nextClosedUtcMs,
      updatedUtcMs: nowUtcMs,
    };
  }

  deleteEntry(
    id: string,
    audit: JournalAuditMeta,
  ): { deleted: boolean; removedAttachments: number } {
    const existing = this.getEntryById(id);
    if (!existing) {
      throw new JournalRepoError('NOT_FOUND', `Journal entry not found: ${id}`);
    }

    const nowUtcMs = this.#clock.nowUtcMs();
    const attachmentRelPaths = existing.attachments.map((att) => att.relPath);
    if (attachmentRelPaths.length > 0) {
      const store = this.#requireAttachmentStore();
      for (const relPath of attachmentRelPaths) {
        store.resolveSafePath(relPath);
      }
    }

    const txn = this.#sqlite.transaction(() => {
      this.#sqlite.prepare('DELETE FROM journal_entries WHERE id = ?').run(id);
      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'JournalEntryDeleted',
        occurredUtcMs: nowUtcMs,
        source: audit.source,
        correlationId: audit.correlationId ?? null,
        payload: {
          journalEntryId: id,
          symbol: existing.symbol,
          removedAttachmentCount: attachmentRelPaths.length,
        },
      });
    });

    txn.immediate();

    if (attachmentRelPaths.length > 0) {
      const store = this.#requireAttachmentStore();
      for (const relPath of attachmentRelPaths) {
        store.deleteFile(relPath);
      }
    }

    return { deleted: true, removedAttachments: attachmentRelPaths.length };
  }

  addAttachment(input: AddJournalAttachmentInput): JournalAttachmentDescriptor {
    const store = this.#requireAttachmentStore();
    const existingEntry = this.#sqlite
      .prepare('SELECT id FROM journal_entries WHERE id = ? LIMIT 1')
      .get(input.journalEntryId) as { id: string } | undefined;

    if (!existingEntry) {
      throw new JournalRepoError('NOT_FOUND', `Journal entry not found: ${input.journalEntryId}`);
    }

    const nowUtcMs = this.#clock.nowUtcMs();
    const caption = (input.caption ?? '').slice(0, 300);
    const stored = store.writeValidatedImage(input.buffer, {
      ...(input.claimedMimeType !== undefined ? { claimedMimeType: input.claimedMimeType } : {}),
      createdUtcMs: nowUtcMs,
    });

    try {
      const txn = this.#sqlite.transaction(() => {
        this.#sqlite
          .prepare(
            `INSERT INTO journal_attachments (
              id, journal_entry_id, rel_path, mime_type, byte_size, sha256, caption, created_utc_ms
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            stored.id,
            input.journalEntryId,
            stored.relPath,
            stored.mimeType,
            stored.byteSize,
            stored.sha256,
            caption,
            nowUtcMs,
          );

        this.#auditRepo.appendInCurrentTransaction({
          eventType: 'JournalAttachmentUploaded',
          occurredUtcMs: nowUtcMs,
          source: input.audit.source,
          correlationId: input.audit.correlationId ?? null,
          payload: {
            attachmentId: stored.id,
            journalEntryId: input.journalEntryId,
            relPath: stored.relPath,
            mimeType: stored.mimeType,
            byteSize: stored.byteSize,
            sha256: stored.sha256,
          },
        });
      });

      txn.immediate();
    } catch (error) {
      store.deleteFile(stored.relPath);
      throw error;
    }

    return JournalAttachmentDescriptorSchema.parse({
      id: stored.id,
      journalEntryId: input.journalEntryId,
      relPath: stored.relPath,
      mimeType: stored.mimeType,
      byteSize: stored.byteSize,
      sha256: stored.sha256,
      caption,
      createdUtcMs: nowUtcMs,
    });
  }

  getAttachmentById(
    attachmentId: string,
  ): { descriptor: JournalAttachmentDescriptor; absolutePath: string } | null {
    const row = this.#sqlite
      .prepare('SELECT * FROM journal_attachments WHERE id = ? LIMIT 1')
      .get(attachmentId) as RawJournalAttachmentRow | undefined;

    if (!row) {
      return null;
    }

    const descriptor = mapAttachmentRow(row);
    const store = this.#requireAttachmentStore();
    const absolutePath = store.resolveSafePath(descriptor.relPath);
    return { descriptor, absolutePath };
  }

  readAttachmentBytes(attachmentId: string): {
    descriptor: JournalAttachmentDescriptor;
    buffer: Buffer;
  } {
    const found = this.getAttachmentById(attachmentId);
    if (!found) {
      throw new JournalRepoError('NOT_FOUND', `Journal attachment not found: ${attachmentId}`);
    }
    const store = this.#requireAttachmentStore();
    const buffer = store.readFile(found.descriptor.relPath);
    return { descriptor: found.descriptor, buffer };
  }

  deleteAttachment(attachmentId: string, audit: JournalAuditMeta): JournalAttachmentDescriptor {
    const store = this.#requireAttachmentStore();
    const row = this.#sqlite
      .prepare('SELECT * FROM journal_attachments WHERE id = ? LIMIT 1')
      .get(attachmentId) as RawJournalAttachmentRow | undefined;

    if (!row) {
      throw new JournalRepoError('NOT_FOUND', `Journal attachment not found: ${attachmentId}`);
    }

    const descriptor = mapAttachmentRow(row);
    store.resolveSafePath(descriptor.relPath);
    const nowUtcMs = this.#clock.nowUtcMs();

    const txn = this.#sqlite.transaction(() => {
      this.#sqlite.prepare('DELETE FROM journal_attachments WHERE id = ?').run(attachmentId);
      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'JournalAttachmentDeleted',
        occurredUtcMs: nowUtcMs,
        source: audit.source,
        correlationId: audit.correlationId ?? null,
        payload: {
          attachmentId: descriptor.id,
          journalEntryId: descriptor.journalEntryId,
          relPath: descriptor.relPath,
          sha256: descriptor.sha256,
        },
      });
    });

    txn.immediate();
    store.deleteFile(descriptor.relPath);

    return descriptor;
  }

  /**
   * Returns a cached AI post-trade review keyed by `(journalEntryId, promptVersion)` when `inputHash` matches.
   */
  getCachedAiReview(
    journalEntryId: string,
    promptVersion: string,
    expectedInputHash?: string,
  ): JournalAiReviewResult | null {
    const row = this.#sqlite
      .prepare(
        `SELECT * FROM journal_ai_reviews
         WHERE journal_entry_id = ? AND prompt_version = ?
         LIMIT 1`,
      )
      .get(journalEntryId, promptVersion) as RawJournalAiReviewRow | undefined;

    if (!row) {
      return null;
    }

    if (expectedInputHash !== undefined && row.input_hash !== expectedInputHash) {
      return null;
    }

    return mapAiReviewRow(row, true);
  }

  /**
   * Atomically upserts `(journalEntryId, promptVersion)` in `journal_ai_reviews`,
   * syncs `journal_entries.ai_review_json`, and appends `JournalAiReviewReady` or `JournalAiReviewDegraded`.
   */
  saveAiReviewAndAudit(input: SaveJournalAiReviewInput): JournalAiReviewResult {
    const validated = JournalAiReviewResultSchema.parse(input.result);
    const reviewJson = JSON.stringify(validated.review);
    const fullReviewEnvelopeJson = JSON.stringify(validated);
    const tokenUsageJson = validated.tokenUsage ? JSON.stringify(validated.tokenUsage) : null;
    const nowUtcMs = this.#clock.nowUtcMs();
    const id = ulid(nowUtcMs);

    const existingEntry = this.#sqlite
      .prepare('SELECT id FROM journal_entries WHERE id = ? LIMIT 1')
      .get(validated.journalEntryId) as { id: string } | undefined;

    if (!existingEntry) {
      throw new JournalRepoError(
        'NOT_FOUND',
        `Journal entry not found: ${validated.journalEntryId}`,
      );
    }

    const txn = this.#sqlite.transaction(() => {
      this.#sqlite
        .prepare(
          `INSERT INTO journal_ai_reviews (
            id, journal_entry_id, prompt_version, input_hash, review_mode, provider, model,
            latency_ms, degraded_reason, review_json, token_usage_json,
            generated_utc_ms, created_utc_ms, updated_utc_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(journal_entry_id, prompt_version) DO UPDATE SET
            input_hash = excluded.input_hash,
            review_mode = excluded.review_mode,
            provider = excluded.provider,
            model = excluded.model,
            latency_ms = excluded.latency_ms,
            degraded_reason = excluded.degraded_reason,
            review_json = excluded.review_json,
            token_usage_json = excluded.token_usage_json,
            generated_utc_ms = excluded.generated_utc_ms,
            updated_utc_ms = excluded.updated_utc_ms`,
        )
        .run(
          id,
          validated.journalEntryId,
          validated.promptVersion,
          validated.inputHash,
          validated.reviewMode,
          validated.provider,
          validated.model,
          validated.latencyMs,
          validated.degradedReason,
          reviewJson,
          tokenUsageJson,
          validated.generatedUtcMs,
          nowUtcMs,
          nowUtcMs,
        );

      this.#sqlite
        .prepare(
          `UPDATE journal_entries
           SET ai_review_json = ?, updated_utc_ms = ?
           WHERE id = ?`,
        )
        .run(fullReviewEnvelopeJson, nowUtcMs, validated.journalEntryId);

      const eventType =
        validated.reviewMode === 'AI_ENRICHED' ? 'JournalAiReviewReady' : 'JournalAiReviewDegraded';

      this.#auditRepo.appendInCurrentTransaction({
        eventType,
        occurredUtcMs: nowUtcMs,
        source: input.source,
        correlationId: input.correlationId ?? null,
        payload: {
          journalEntryId: validated.journalEntryId,
          promptVersion: validated.promptVersion,
          inputHash: validated.inputHash,
          reviewMode: validated.reviewMode,
          provider: validated.provider,
          model: validated.model,
          latencyMs: validated.latencyMs,
          degradedReason: validated.degradedReason,
          generatedUtcMs: validated.generatedUtcMs,
          ...(validated.tokenUsage ? { tokenUsage: validated.tokenUsage } : {}),
        },
      });
    });

    txn.immediate();
    return validated;
  }
}
