import type Database from 'better-sqlite3';
import { ulid } from 'ulid';
import {
  AlertChannelConfigSchema,
  AlertDeliveryRecordSchema,
  AlertEventSchema,
  AlertRuleSchema,
  CreateAlertRuleRequestSchema,
  UpdateAlertRuleRequestSchema,
  type AlertChannel,
  type AlertDeliveryRecord,
  type AlertDeliveryStatus,
  type AlertEvent,
  type AlertEventType,
  type AlertRule,
  type AlertSeverity,
  type Clock,
  type CreateAlertRuleRequest,
  type Timeframe,
  type UpdateAlertRuleRequest,
} from '@liqora/contracts';
import type { AuditRepo } from './audit-repo.js';

export type AlertsRepoErrorCode = 'NOT_FOUND' | 'VALIDATION_ERROR';

export class AlertsRepoError extends Error {
  readonly code: AlertsRepoErrorCode;

  constructor(code: AlertsRepoErrorCode, message: string) {
    super(message);
    this.name = 'AlertsRepoError';
    this.code = code;
  }
}

export interface AlertsAuditMeta {
  readonly source: string;
  readonly correlationId?: string | null;
}

export interface RecordAlertEventInput {
  readonly ruleId: string | null;
  readonly eventType: AlertEventType;
  readonly severity: AlertSeverity;
  readonly symbol: string | null;
  readonly tf: Timeframe | null;
  readonly dedupKey: string | null;
  readonly title: string;
  readonly message: string;
  readonly screenRef: string | null;
  readonly payload: Record<string, unknown>;
  readonly occurredUtcMs: number;
  readonly deliveries?: ReadonlyArray<AppendAlertDeliveryInput>;
}

export interface AppendAlertDeliveryInput {
  readonly channel: AlertChannel;
  readonly status: AlertDeliveryStatus;
  readonly attemptCount: number;
  readonly providerMessageId: string | null;
  readonly errorMessage: string | null;
  readonly suppressedReason: string | null;
  readonly dispatchedUtcMs: number;
}

export interface ListAlertRulesOptions {
  readonly enabledOnly?: boolean;
  readonly eventType?: AlertEventType;
}

export interface ListAlertsOptions {
  readonly cursor?: string;
  readonly limit?: number;
  readonly eventType?: AlertEventType;
  readonly severity?: AlertSeverity;
  readonly acknowledged?: boolean;
}

export interface ListAlertsResult {
  readonly items: AlertEvent[];
  readonly nextCursor: string | null;
}

interface RawAlertRuleRow {
  id: string;
  name: string;
  event_type: string;
  is_enabled: number;
  min_grade: string | null;
  symbols_json: string;
  channels_json: string;
  cooldown_ms: number;
  created_utc_ms: number;
  updated_utc_ms: number;
}

interface RawAlertEventRow {
  id: string;
  rule_id: string | null;
  event_type: string;
  severity: string;
  symbol: string | null;
  tf: string | null;
  dedup_key: string | null;
  title: string;
  message: string;
  screen_ref: string | null;
  payload_json: string;
  acknowledged: number;
  acknowledged_utc_ms: number | null;
  occurred_utc_ms: number;
  created_utc_ms: number;
}

interface RawAlertDeliveryRow {
  id: string;
  alert_event_id: string;
  channel: string;
  status: string;
  attempt_count: number;
  provider_message_id: string | null;
  error_message: string | null;
  suppressed_reason: string | null;
  dispatched_utc_ms: number;
  created_utc_ms: number;
}

function encodeCursor(occurredUtcMs: number, id: string): string {
  return Buffer.from(`${occurredUtcMs}|${id}`, 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): { occurredUtcMs: number; id: string } {
  let decoded: string;
  try {
    decoded = Buffer.from(cursor, 'base64url').toString('utf8');
  } catch {
    throw new AlertsRepoError('VALIDATION_ERROR', 'Invalid alert pagination cursor.');
  }
  const parts = decoded.split('|');
  if (parts.length !== 2) {
    throw new AlertsRepoError('VALIDATION_ERROR', 'Invalid alert pagination cursor.');
  }
  const occurredUtcMs = Number(parts[0]);
  const id = parts[1];
  if (!Number.isInteger(occurredUtcMs) || occurredUtcMs < 0 || !id) {
    throw new AlertsRepoError('VALIDATION_ERROR', 'Invalid alert pagination cursor.');
  }
  return { occurredUtcMs, id };
}

function mapRuleRow(row: RawAlertRuleRow): AlertRule {
  return AlertRuleSchema.parse({
    id: row.id,
    name: row.name,
    eventType: row.event_type,
    isEnabled: row.is_enabled === 1,
    minGrade: row.min_grade,
    symbols: JSON.parse(row.symbols_json) as string[],
    channels: AlertChannelConfigSchema.parse(JSON.parse(row.channels_json) as unknown),
    cooldownMs: row.cooldown_ms,
    createdUtcMs: row.created_utc_ms,
    updatedUtcMs: row.updated_utc_ms,
  });
}

function mapDeliveryRow(row: RawAlertDeliveryRow): AlertDeliveryRecord {
  return AlertDeliveryRecordSchema.parse({
    id: row.id,
    alertEventId: row.alert_event_id,
    channel: row.channel,
    status: row.status,
    attemptCount: row.attempt_count,
    providerMessageId: row.provider_message_id,
    errorMessage: row.error_message,
    suppressedReason: row.suppressed_reason,
    dispatchedUtcMs: row.dispatched_utc_ms,
    createdUtcMs: row.created_utc_ms,
  });
}

function mapEventRow(row: RawAlertEventRow, deliveries: AlertDeliveryRecord[]): AlertEvent {
  return AlertEventSchema.parse({
    id: row.id,
    ruleId: row.rule_id,
    eventType: row.event_type,
    severity: row.severity,
    symbol: row.symbol,
    tf: row.tf,
    dedupKey: row.dedup_key,
    title: row.title,
    message: row.message,
    screenRef: row.screen_ref,
    payload: JSON.parse(row.payload_json) as Record<string, unknown>,
    acknowledged: row.acknowledged === 1,
    acknowledgedUtcMs: row.acknowledged_utc_ms,
    occurredUtcMs: row.occurred_utc_ms,
    createdUtcMs: row.created_utc_ms,
    deliveries,
  });
}

/**
 * Persists alert rules, local alert events, and per-channel delivery telemetry
 * (including outbound Telegram audit logging) in SQLite.
 */
export class AlertsRepo {
  readonly #sqlite: Database.Database;
  readonly #auditRepo: AuditRepo;
  readonly #clock: Clock;

  constructor(sqlite: Database.Database, auditRepo: AuditRepo, clock: Clock) {
    this.#sqlite = sqlite;
    this.#auditRepo = auditRepo;
    this.#clock = clock;
  }

  createRule(rawInput: CreateAlertRuleRequest, audit: AlertsAuditMeta): AlertRule {
    const input = CreateAlertRuleRequestSchema.parse(rawInput);
    const nowUtcMs = this.#clock.nowUtcMs();
    const id = ulid(nowUtcMs);

    const txn = this.#sqlite.transaction(() => {
      this.#sqlite
        .prepare(
          `INSERT INTO alert_rules (
            id, name, event_type, is_enabled, min_grade, symbols_json, channels_json,
            cooldown_ms, created_utc_ms, updated_utc_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.name,
          input.eventType,
          input.isEnabled ? 1 : 0,
          input.minGrade,
          JSON.stringify(input.symbols),
          JSON.stringify(input.channels),
          input.cooldownMs,
          nowUtcMs,
          nowUtcMs,
        );

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'AlertRuleCreated',
        occurredUtcMs: nowUtcMs,
        source: audit.source,
        correlationId: audit.correlationId ?? null,
        payload: {
          ruleId: id,
          name: input.name,
          eventType: input.eventType,
          isEnabled: input.isEnabled,
          channels: input.channels,
          cooldownMs: input.cooldownMs,
        },
      });
    });

    txn.immediate();

    return AlertRuleSchema.parse({
      id,
      name: input.name,
      eventType: input.eventType,
      isEnabled: input.isEnabled,
      minGrade: input.minGrade,
      symbols: input.symbols,
      channels: input.channels,
      cooldownMs: input.cooldownMs,
      createdUtcMs: nowUtcMs,
      updatedUtcMs: nowUtcMs,
    });
  }

  getRuleById(id: string): AlertRule | null {
    const row = this.#sqlite.prepare('SELECT * FROM alert_rules WHERE id = ? LIMIT 1').get(id) as
      RawAlertRuleRow | undefined;
    return row ? mapRuleRow(row) : null;
  }

  listRules(options: ListAlertRulesOptions = {}): AlertRule[] {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (options.enabledOnly) {
      conditions.push('is_enabled = 1');
    }
    if (options.eventType !== undefined) {
      conditions.push('event_type = ?');
      params.push(options.eventType);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.#sqlite
      .prepare(`SELECT * FROM alert_rules ${whereClause} ORDER BY created_utc_ms ASC, id ASC`)
      .all(...params) as RawAlertRuleRow[];

    return rows.map(mapRuleRow);
  }

  updateRule(id: string, rawPatch: UpdateAlertRuleRequest, audit: AlertsAuditMeta): AlertRule {
    const patch = UpdateAlertRuleRequestSchema.parse(rawPatch);
    const existing = this.getRuleById(id);
    if (!existing) {
      throw new AlertsRepoError('NOT_FOUND', `Alert rule not found: ${id}`);
    }

    const nowUtcMs = this.#clock.nowUtcMs();
    const next: AlertRule = {
      ...existing,
      name: patch.name ?? existing.name,
      isEnabled: patch.isEnabled ?? existing.isEnabled,
      minGrade: patch.minGrade !== undefined ? patch.minGrade : existing.minGrade,
      symbols: patch.symbols ?? existing.symbols,
      channels: patch.channels ?? existing.channels,
      cooldownMs: patch.cooldownMs ?? existing.cooldownMs,
      updatedUtcMs: nowUtcMs,
    };

    const txn = this.#sqlite.transaction(() => {
      this.#sqlite
        .prepare(
          `UPDATE alert_rules
           SET name = ?, is_enabled = ?, min_grade = ?, symbols_json = ?,
               channels_json = ?, cooldown_ms = ?, updated_utc_ms = ?
           WHERE id = ?`,
        )
        .run(
          next.name,
          next.isEnabled ? 1 : 0,
          next.minGrade,
          JSON.stringify(next.symbols),
          JSON.stringify(next.channels),
          next.cooldownMs,
          nowUtcMs,
          id,
        );

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'AlertRuleUpdated',
        occurredUtcMs: nowUtcMs,
        source: audit.source,
        correlationId: audit.correlationId ?? null,
        payload: {
          ruleId: id,
          updatedFields: Object.keys(patch).sort(),
        },
      });
    });

    txn.immediate();
    return AlertRuleSchema.parse(next);
  }

  deleteRule(id: string, audit: AlertsAuditMeta): boolean {
    const existing = this.getRuleById(id);
    if (!existing) {
      throw new AlertsRepoError('NOT_FOUND', `Alert rule not found: ${id}`);
    }

    const nowUtcMs = this.#clock.nowUtcMs();
    const txn = this.#sqlite.transaction(() => {
      this.#sqlite.prepare('DELETE FROM alert_rules WHERE id = ?').run(id);
      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'AlertRuleDeleted',
        occurredUtcMs: nowUtcMs,
        source: audit.source,
        correlationId: audit.correlationId ?? null,
        payload: { ruleId: id, name: existing.name, eventType: existing.eventType },
      });
    });

    txn.immediate();
    return true;
  }

  #insertDeliveryInTransaction(
    alertEventId: string,
    eventMeta: {
      eventType: AlertEventType;
      symbol: string | null;
      dedupKey: string | null;
    },
    delivery: AppendAlertDeliveryInput,
    nowUtcMs: number,
    audit: AlertsAuditMeta,
  ): AlertDeliveryRecord {
    const deliveryId = ulid(nowUtcMs);
    this.#sqlite
      .prepare(
        `INSERT INTO alert_deliveries (
          id, alert_event_id, channel, status, attempt_count, provider_message_id,
          error_message, suppressed_reason, dispatched_utc_ms, created_utc_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        deliveryId,
        alertEventId,
        delivery.channel,
        delivery.status,
        delivery.attemptCount,
        delivery.providerMessageId,
        delivery.errorMessage,
        delivery.suppressedReason,
        delivery.dispatchedUtcMs,
        nowUtcMs,
      );

    if (delivery.status === 'SENT') {
      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'AlertDispatched',
        occurredUtcMs: nowUtcMs,
        source: audit.source,
        correlationId: audit.correlationId ?? null,
        payload: {
          alertEventId,
          deliveryId,
          channel: delivery.channel,
          eventType: eventMeta.eventType,
          symbol: eventMeta.symbol,
          dedupKey: eventMeta.dedupKey,
          attemptCount: delivery.attemptCount,
          providerMessageId: delivery.providerMessageId,
        },
      });
    } else if (delivery.status === 'FAILED') {
      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'AlertDeliveryFailed',
        occurredUtcMs: nowUtcMs,
        source: audit.source,
        correlationId: audit.correlationId ?? null,
        payload: {
          alertEventId,
          deliveryId,
          channel: delivery.channel,
          eventType: eventMeta.eventType,
          symbol: eventMeta.symbol,
          dedupKey: eventMeta.dedupKey,
          attemptCount: delivery.attemptCount,
          errorMessage: delivery.errorMessage,
        },
      });
    }

    return AlertDeliveryRecordSchema.parse({
      id: deliveryId,
      alertEventId,
      channel: delivery.channel,
      status: delivery.status,
      attemptCount: delivery.attemptCount,
      providerMessageId: delivery.providerMessageId,
      errorMessage: delivery.errorMessage,
      suppressedReason: delivery.suppressedReason,
      dispatchedUtcMs: delivery.dispatchedUtcMs,
      createdUtcMs: nowUtcMs,
    });
  }

  recordAlertWithDeliveries(input: RecordAlertEventInput, audit: AlertsAuditMeta): AlertEvent {
    const nowUtcMs = this.#clock.nowUtcMs();
    const alertId = ulid(nowUtcMs);
    const deliveries: AlertDeliveryRecord[] = [];

    const txn = this.#sqlite.transaction(() => {
      this.#sqlite
        .prepare(
          `INSERT INTO alert_events (
            id, rule_id, event_type, severity, symbol, tf, dedup_key,
            title, message, screen_ref, payload_json, acknowledged, acknowledged_utc_ms,
            occurred_utc_ms, created_utc_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          alertId,
          input.ruleId,
          input.eventType,
          input.severity,
          input.symbol,
          input.tf,
          input.dedupKey,
          input.title,
          input.message,
          input.screenRef,
          JSON.stringify(input.payload),
          0,
          null,
          input.occurredUtcMs,
          nowUtcMs,
        );

      for (const delivery of input.deliveries ?? []) {
        deliveries.push(
          this.#insertDeliveryInTransaction(
            alertId,
            {
              eventType: input.eventType,
              symbol: input.symbol,
              dedupKey: input.dedupKey,
            },
            delivery,
            nowUtcMs,
            audit,
          ),
        );
      }
    });

    txn.immediate();

    return AlertEventSchema.parse({
      id: alertId,
      ruleId: input.ruleId,
      eventType: input.eventType,
      severity: input.severity,
      symbol: input.symbol,
      tf: input.tf,
      dedupKey: input.dedupKey,
      title: input.title,
      message: input.message,
      screenRef: input.screenRef,
      payload: input.payload,
      acknowledged: false,
      acknowledgedUtcMs: null,
      occurredUtcMs: input.occurredUtcMs,
      createdUtcMs: nowUtcMs,
      deliveries,
    });
  }

  appendDelivery(
    alertEventId: string,
    delivery: AppendAlertDeliveryInput,
    audit: AlertsAuditMeta,
  ): AlertDeliveryRecord {
    const row = this.#sqlite
      .prepare('SELECT event_type, symbol, dedup_key FROM alert_events WHERE id = ? LIMIT 1')
      .get(alertEventId) as
      { event_type: string; symbol: string | null; dedup_key: string | null } | undefined;

    if (!row) {
      throw new AlertsRepoError('NOT_FOUND', `Alert event not found: ${alertEventId}`);
    }

    const nowUtcMs = this.#clock.nowUtcMs();
    const txn = this.#sqlite.transaction(() =>
      this.#insertDeliveryInTransaction(
        alertEventId,
        {
          eventType: row.event_type as AlertEventType,
          symbol: row.symbol,
          dedupKey: row.dedup_key,
        },
        delivery,
        nowUtcMs,
        audit,
      ),
    );

    return txn.immediate();
  }

  hasSentForDedupKey(channel: AlertChannel, dedupKey: string): boolean {
    const row = this.#sqlite
      .prepare(
        `SELECT 1 AS hit
         FROM alert_deliveries d
         INNER JOIN alert_events e ON e.id = d.alert_event_id
         WHERE d.channel = ? AND d.status = 'SENT' AND e.dedup_key = ?
         LIMIT 1`,
      )
      .get(channel, dedupKey) as { hit: number } | undefined;

    return row !== undefined;
  }

  getLatestSentDeliveryUtcMs(
    channel: AlertChannel,
    eventType: AlertEventType,
    symbol: string | null,
  ): number | null {
    const row = (
      symbol === null
        ? this.#sqlite
            .prepare(
              `SELECT d.dispatched_utc_ms AS ts
               FROM alert_deliveries d
               INNER JOIN alert_events e ON e.id = d.alert_event_id
               WHERE d.channel = ? AND d.status = 'SENT' AND e.event_type = ? AND e.symbol IS NULL
               ORDER BY d.dispatched_utc_ms DESC
               LIMIT 1`,
            )
            .get(channel, eventType)
        : this.#sqlite
            .prepare(
              `SELECT d.dispatched_utc_ms AS ts
               FROM alert_deliveries d
               INNER JOIN alert_events e ON e.id = d.alert_event_id
               WHERE d.channel = ? AND d.status = 'SENT' AND e.event_type = ? AND e.symbol = ?
               ORDER BY d.dispatched_utc_ms DESC
               LIMIT 1`,
            )
            .get(channel, eventType, symbol)
    ) as { ts: number } | undefined;

    return row ? row.ts : null;
  }

  countSentSince(channel: AlertChannel, sinceUtcMs: number): number {
    const row = this.#sqlite
      .prepare(
        `SELECT COUNT(*) AS count
         FROM alert_deliveries
         WHERE channel = ? AND status = 'SENT' AND dispatched_utc_ms >= ?`,
      )
      .get(channel, sinceUtcMs) as { count: number };

    return row.count;
  }

  #listDeliveriesByEventIds(eventIds: readonly string[]): Map<string, AlertDeliveryRecord[]> {
    const grouped = new Map<string, AlertDeliveryRecord[]>();
    if (eventIds.length === 0) {
      return grouped;
    }
    const placeholders = eventIds.map(() => '?').join(',');
    const rows = this.#sqlite
      .prepare(
        `SELECT * FROM alert_deliveries
         WHERE alert_event_id IN (${placeholders})
         ORDER BY created_utc_ms ASC, id ASC`,
      )
      .all(...eventIds) as RawAlertDeliveryRow[];

    for (const row of rows) {
      const mapped = mapDeliveryRow(row);
      const list = grouped.get(mapped.alertEventId);
      if (list) {
        list.push(mapped);
      } else {
        grouped.set(mapped.alertEventId, [mapped]);
      }
    }
    return grouped;
  }

  getAlertById(id: string): AlertEvent | null {
    const row = this.#sqlite.prepare('SELECT * FROM alert_events WHERE id = ? LIMIT 1').get(id) as
      RawAlertEventRow | undefined;

    if (!row) {
      return null;
    }
    const deliveries = this.#listDeliveriesByEventIds([row.id]).get(row.id) ?? [];
    return mapEventRow(row, deliveries);
  }

  listAlerts(options: ListAlertsOptions = {}): ListAlertsResult {
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (options.cursor) {
      const decoded = decodeCursor(options.cursor);
      conditions.push('(occurred_utc_ms < ? OR (occurred_utc_ms = ? AND id < ?))');
      params.push(decoded.occurredUtcMs, decoded.occurredUtcMs, decoded.id);
    }
    if (options.eventType !== undefined) {
      conditions.push('event_type = ?');
      params.push(options.eventType);
    }
    if (options.severity !== undefined) {
      conditions.push('severity = ?');
      params.push(options.severity);
    }
    if (options.acknowledged !== undefined) {
      conditions.push('acknowledged = ?');
      params.push(options.acknowledged ? 1 : 0);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.#sqlite
      .prepare(
        `SELECT * FROM alert_events
         ${whereClause}
         ORDER BY occurred_utc_ms DESC, id DESC
         LIMIT ?`,
      )
      .all(...params, limit + 1) as RawAlertEventRow[];

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const deliveriesByEvent = this.#listDeliveriesByEventIds(pageRows.map((r) => r.id));
    const items = pageRows.map((row) => mapEventRow(row, deliveriesByEvent.get(row.id) ?? []));
    const last = items.at(-1);
    const nextCursor = hasMore && last ? encodeCursor(last.occurredUtcMs, last.id) : null;

    return { items, nextCursor };
  }

  acknowledgeAlert(id: string): AlertEvent {
    const existing = this.getAlertById(id);
    if (!existing) {
      throw new AlertsRepoError('NOT_FOUND', `Alert event not found: ${id}`);
    }
    if (existing.acknowledged) {
      return existing;
    }
    const nowUtcMs = this.#clock.nowUtcMs();
    this.#sqlite
      .prepare('UPDATE alert_events SET acknowledged = 1, acknowledged_utc_ms = ? WHERE id = ?')
      .run(nowUtcMs, id);

    return {
      ...existing,
      acknowledged: true,
      acknowledgedUtcMs: nowUtcMs,
    };
  }

  /**
   * Dismisses an alert event from the local operator feed without touching immutable `audit_events`.
   */
  dismissAlert(id: string): boolean {
    const existing = this.getAlertById(id);
    if (!existing) {
      throw new AlertsRepoError('NOT_FOUND', `Alert event not found: ${id}`);
    }
    this.#sqlite.prepare('DELETE FROM alert_events WHERE id = ?').run(id);
    return true;
  }
}
