import type Database from 'better-sqlite3';
import {
  DEFAULT_SETTINGS,
  SETTINGS_SCHEMAS,
  SettingKeySchema,
  type Clock,
  type SettingKey,
  type SettingValueByKey,
} from '@liqora/contracts';
import type { AuditRepo } from './audit-repo.js';

interface RawSettingRow {
  key: string;
  schema_version: number;
  value_json: string;
  updated_utc_ms: number;
}

export interface PersistedSetting<K extends SettingKey = SettingKey> {
  key: K;
  schemaVersion: number;
  value: SettingValueByKey[K];
  updatedUtcMs: number;
}

/**
 * Typed settings repository with mandatory transactional `SettingsUpdated` audit logging
 * (`DATABASE.md §6.7, §8`).
 */
export class SettingsRepo {
  readonly #sqlite: Database.Database;
  readonly #auditRepo: AuditRepo;
  readonly #clock: Clock;

  constructor(sqlite: Database.Database, auditRepo: AuditRepo, clock: Clock) {
    this.#sqlite = sqlite;
    this.#auditRepo = auditRepo;
    this.#clock = clock;
  }

  get<K extends SettingKey>(key: K): PersistedSetting<K> {
    const validatedKey = SettingKeySchema.parse(key) as K;
    const row = this.#sqlite
      .prepare('SELECT key, schema_version, value_json, updated_utc_ms FROM settings WHERE key = ?')
      .get(validatedKey) as RawSettingRow | undefined;

    if (!row) {
      return {
        key: validatedKey,
        schemaVersion: 1,
        value: DEFAULT_SETTINGS[validatedKey],
        updatedUtcMs: 0,
      };
    }

    const schema = SETTINGS_SCHEMAS[validatedKey];
    const parsedJson = JSON.parse(row.value_json) as unknown;
    const parsedValue = schema.parse(parsedJson) as SettingValueByKey[K];

    return {
      key: validatedKey,
      schemaVersion: row.schema_version,
      value: parsedValue,
      updatedUtcMs: row.updated_utc_ms,
    };
  }

  getAll(): { [K in SettingKey]: PersistedSetting<K> } {
    return {
      ui: this.get('ui'),
      risk_limits: this.get('risk_limits'),
      alerts: this.get('alerts'),
      ai_config: this.get('ai_config'),
      security_lan: this.get('security_lan'),
    };
  }

  /**
   * Validates the typed setting via `@liqora/contracts` and writes both `settings` upsert
   * and `SettingsUpdated` into `audit_events` inside one `BEGIN IMMEDIATE` transaction.
   */
  set<K extends SettingKey>(
    key: K,
    value: SettingValueByKey[K],
    options: { source?: string; correlationId?: string | null; schemaVersion?: number } = {},
  ): PersistedSetting<K> {
    const validatedKey = SettingKeySchema.parse(key) as K;
    const schema = SETTINGS_SCHEMAS[validatedKey];
    const validatedValue = schema.parse(value) as SettingValueByKey[K];
    const schemaVersion = options.schemaVersion ?? 1;
    const source = options.source ?? 'storage:settings';
    const correlationId = options.correlationId ?? null;

    const txn = this.#sqlite.transaction(() => {
      const nowUtcMs = this.#clock.nowUtcMs();
      const existing = this.#sqlite
        .prepare('SELECT value_json FROM settings WHERE key = ?')
        .get(validatedKey) as { value_json: string } | undefined;

      const oldValue = existing
        ? (JSON.parse(existing.value_json) as unknown)
        : DEFAULT_SETTINGS[validatedKey];

      const valueJson = JSON.stringify(validatedValue);

      this.#sqlite
        .prepare(
          `INSERT INTO settings (key, schema_version, value_json, updated_utc_ms)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET
             schema_version = excluded.schema_version,
             value_json = excluded.value_json,
             updated_utc_ms = excluded.updated_utc_ms`,
        )
        .run(validatedKey, schemaVersion, valueJson, nowUtcMs);

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'SettingsUpdated',
        occurredUtcMs: nowUtcMs,
        source,
        correlationId,
        payload: {
          key: validatedKey,
          schemaVersion,
          oldValue,
          newValue: validatedValue,
        },
      });

      return {
        key: validatedKey,
        schemaVersion,
        value: validatedValue,
        updatedUtcMs: nowUtcMs,
      };
    });

    return txn.immediate();
  }
}
