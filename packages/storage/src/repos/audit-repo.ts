import type Database from 'better-sqlite3';
import { ulid } from 'ulid';
import {
  AuditEventRecordSchema,
  AuditEventTypeSchema,
  type AuditEventRecord,
  type AuditEventType,
  type AuditVerifyResult,
} from '@liqora/contracts';
import { GENESIS_HASH, computeAuditEventHash } from '../audit-hash.js';
import { canonicalJsonStringify } from '../audit-redactor.js';

export interface AppendAuditEventInput {
  eventId?: string;
  eventType: AuditEventType;
  occurredUtcMs: number;
  source: string;
  correlationId?: string | null;
  payload: unknown;
}

export interface ListAuditEventsOptions {
  cursorSeq?: number;
  limit?: number;
  eventType?: AuditEventType;
  correlationId?: string;
}

export interface ListAuditEventsResult {
  items: AuditEventRecord[];
  nextCursor: string | null;
}

interface RawAuditRow {
  seq: number;
  event_id: string;
  event_type: string;
  occurred_utc_ms: number;
  source: string;
  correlation_id: string | null;
  payload_json: string;
  prev_hash: string;
  event_hash: string;
}

function mapAuditRow(row: RawAuditRow): AuditEventRecord {
  return AuditEventRecordSchema.parse({
    seq: row.seq,
    eventId: row.event_id,
    eventType: row.event_type,
    occurredUtcMs: row.occurred_utc_ms,
    source: row.source,
    correlationId: row.correlation_id,
    payloadJson: row.payload_json,
    prevHash: row.prev_hash,
    eventHash: row.event_hash,
  });
}

/**
 * Append-only, hash-chained audit event repository (`DATABASE.md §6.7, §7, §8`).
 * Exposes insert and read-only query/verify operations only.
 */
export class AuditRepo {
  readonly #sqlite: Database.Database;

  constructor(sqlite: Database.Database) {
    this.#sqlite = sqlite;
  }

  /**
   * Appends an audit event inside an active `BEGIN IMMEDIATE` transaction.
   * Callers outside an existing transaction should use `append()`.
   */
  appendInCurrentTransaction(input: AppendAuditEventInput): AuditEventRecord {
    const eventType = AuditEventTypeSchema.parse(input.eventType);
    const eventId = input.eventId ?? ulid(input.occurredUtcMs);
    const payloadJson = canonicalJsonStringify(input.payload);
    const correlationId = input.correlationId ?? null;

    const lastRow = this.#sqlite
      .prepare('SELECT seq, event_hash FROM audit_events ORDER BY seq DESC LIMIT 1')
      .get() as { seq: number; event_hash: string } | undefined;

    const seqRow = this.#sqlite
      .prepare("SELECT seq FROM sqlite_sequence WHERE name = 'audit_events'")
      .get() as { seq: number } | undefined;

    const lastTableSeq = lastRow?.seq ?? 0;
    const sqliteSeq = seqRow?.seq ?? 0;
    const nextSeq = Math.max(lastTableSeq, sqliteSeq) + 1;
    const prevHash = lastRow ? lastRow.event_hash : GENESIS_HASH;

    const eventHash = computeAuditEventHash({
      prevHash,
      seq: nextSeq,
      eventId,
      eventType,
      occurredUtcMs: input.occurredUtcMs,
      payloadJson,
    });

    this.#sqlite
      .prepare(
        `INSERT INTO audit_events (
          seq, event_id, event_type, occurred_utc_ms, source, correlation_id, payload_json, prev_hash, event_hash
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        nextSeq,
        eventId,
        eventType,
        input.occurredUtcMs,
        input.source,
        correlationId,
        payloadJson,
        prevHash,
        eventHash,
      );

    return {
      seq: nextSeq,
      eventId,
      eventType,
      occurredUtcMs: input.occurredUtcMs,
      source: input.source,
      correlationId,
      payloadJson,
      prevHash,
      eventHash,
    };
  }

  /**
   * Atomically appends an audit event inside a `BEGIN IMMEDIATE` SQLite transaction.
   */
  append(input: AppendAuditEventInput): AuditEventRecord {
    const txn = this.#sqlite.transaction((arg: AppendAuditEventInput) =>
      this.appendInCurrentTransaction(arg),
    );
    return txn.immediate(input);
  }

  /**
   * Read-only cursor-paginated query ordered newest-first (`seq DESC`).
   */
  list(options: ListAuditEventsOptions = {}): ListAuditEventsResult {
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (options.cursorSeq !== undefined) {
      conditions.push('seq < ?');
      params.push(options.cursorSeq);
    }
    if (options.eventType !== undefined) {
      conditions.push('event_type = ?');
      params.push(options.eventType);
    }
    if (options.correlationId !== undefined) {
      conditions.push('correlation_id = ?');
      params.push(options.correlationId);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const sqlQuery = `
      SELECT seq, event_id, event_type, occurred_utc_ms, source, correlation_id, payload_json, prev_hash, event_hash
      FROM audit_events
      ${whereClause}
      ORDER BY seq DESC
      LIMIT ?
    `;

    const rows = this.#sqlite.prepare(sqlQuery).all(...params, limit + 1) as RawAuditRow[];
    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const items = pageRows.map(mapAuditRow);
    const lastItem = items.at(-1);
    const nextCursor = hasMore && lastItem ? String(lastItem.seq) : null;

    return { items, nextCursor };
  }

  /**
   * Walks all `audit_events` ordered by `seq ASC`, verifying contiguous `seq`, `prev_hash` linkage,
   * and recomputed SHA-256 `event_hash` (`DATABASE.md §10`).
   */
  verifyHashChain(): AuditVerifyResult {
    const rows = this.#sqlite
      .prepare(
        `SELECT seq, event_id, event_type, occurred_utc_ms, source, correlation_id, payload_json, prev_hash, event_hash
         FROM audit_events
         ORDER BY seq ASC`,
      )
      .all() as RawAuditRow[];

    let expectedSeq = 1;
    let expectedPrevHash = GENESIS_HASH;
    let checkedRows = 0;
    let lastSeq = 0;

    for (const row of rows) {
      if (row.seq !== expectedSeq) {
        return {
          valid: false,
          checkedRows,
          lastSeq,
          brokenAtSeq: row.seq,
          brokenAtEventId: row.event_id,
          reason: `Non-contiguous seq: expected ${expectedSeq}, got ${row.seq}`,
        };
      }
      if (row.prev_hash !== expectedPrevHash) {
        return {
          valid: false,
          checkedRows,
          lastSeq,
          brokenAtSeq: row.seq,
          brokenAtEventId: row.event_id,
          reason: `prev_hash mismatch at seq ${row.seq}`,
        };
      }

      const recomputedHash = computeAuditEventHash({
        prevHash: row.prev_hash,
        seq: row.seq,
        eventId: row.event_id,
        eventType: row.event_type,
        occurredUtcMs: row.occurred_utc_ms,
        payloadJson: row.payload_json,
      });

      if (recomputedHash !== row.event_hash) {
        return {
          valid: false,
          checkedRows,
          lastSeq,
          brokenAtSeq: row.seq,
          brokenAtEventId: row.event_id,
          reason: `event_hash tamper detected at seq ${row.seq}`,
        };
      }

      checkedRows += 1;
      lastSeq = row.seq;
      expectedSeq += 1;
      expectedPrevHash = row.event_hash;
    }

    return {
      valid: true,
      checkedRows,
      lastSeq,
      brokenAtSeq: null,
      reason: null,
    };
  }
}
