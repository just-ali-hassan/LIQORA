import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { ulid } from 'ulid';
import {
  StrategySummarySchema,
  StrategyVersionRecordSchema,
  type Clock,
  type StrategySummary,
  type StrategyVersionRecord,
} from '@liqora/contracts';
import { canonicalJsonStringify } from '../audit-redactor.js';
import type { AuditRepo } from './audit-repo.js';

export type StrategyRepoErrorCode =
  'NOT_FOUND' | 'PROTECTED_PRESET' | 'CONFLICT' | 'VALIDATION_ERROR';

export class StrategyRepoError extends Error {
  readonly code: StrategyRepoErrorCode;

  constructor(code: StrategyRepoErrorCode, message: string) {
    super(message);
    this.name = 'StrategyRepoError';
    this.code = code;
  }
}

interface RawStrategyRow {
  id: string;
  slug: string;
  name: string;
  description: string;
  is_default: number;
  is_enabled: number;
  is_archived: number;
  archived_utc_ms: number | null;
  active_version_id: string | null;
  created_utc_ms: number;
  updated_utc_ms: number;
}

interface RawStrategyVersionRow {
  id: string;
  strategy_id: string;
  version_number: number;
  params_json: string;
  rule_ast_json: string;
  params_hash: string;
  strategy_hash: string | null;
  engine_schema_version: number;
  created_utc_ms: number;
}

export interface StrategyAuditMeta {
  readonly source: string;
  readonly correlationId?: string | null;
}

export interface CreateStrategyRepoInput {
  readonly name: string;
  readonly slug?: string;
  readonly description?: string;
  readonly params: Record<string, unknown>;
  readonly ruleAst: Record<string, unknown>;
  readonly strategyHash: string;
  readonly engineSchemaVersion?: number;
  readonly audit: StrategyAuditMeta;
}

export interface CreateStrategyVersionRepoInput {
  readonly strategyId: string;
  readonly params: Record<string, unknown>;
  readonly ruleAst: Record<string, unknown>;
  readonly strategyHash: string;
  readonly engineSchemaVersion?: number;
  readonly audit: StrategyAuditMeta;
}

export interface CloneStrategyRepoInput {
  readonly sourceStrategyId: string;
  readonly sourceVersionId?: string;
  readonly name?: string;
  readonly slug?: string;
  readonly description?: string;
  readonly overrideParams?: Record<string, unknown>;
  readonly overrideRuleAst?: Record<string, unknown>;
  readonly overrideStrategyHash?: string;
  readonly audit: StrategyAuditMeta;
}

export interface UpdateStrategyRepoInput {
  readonly id: string;
  readonly name?: string;
  readonly description?: string;
  readonly isEnabled?: boolean;
  readonly audit: StrategyAuditMeta;
}

export interface RecordTranslationAuditInput {
  readonly promptVersion: string;
  readonly status: 'VALID' | 'REJECTED' | 'UNAVAILABLE';
  readonly provider: string;
  readonly model: string;
  readonly strategyHash: string | null;
  readonly descriptionLength: number;
  readonly issueCount: number;
  readonly degradedReason: string | null;
  readonly audit: StrategyAuditMeta;
}

function slugifyName(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56);
  return base.length >= 3 ? base : `custom-strategy-${base || 'v1'}`;
}

function computeCanonicalParamsHash(paramsJson: string, ruleAstJson: string): string {
  return crypto.createHash('sha256').update(`${paramsJson}|${ruleAstJson}`, 'utf8').digest('hex');
}

function mapVersionRow(row: RawStrategyVersionRow): StrategyVersionRecord {
  return StrategyVersionRecordSchema.parse({
    id: row.id,
    strategyId: row.strategy_id,
    versionNumber: row.version_number,
    params: JSON.parse(row.params_json) as Record<string, unknown>,
    ruleAst: JSON.parse(row.rule_ast_json) as Record<string, unknown>,
    paramsHash: row.params_hash,
    strategyHash: row.strategy_hash ?? row.params_hash,
    engineSchemaVersion: row.engine_schema_version,
    createdUtcMs: row.created_utc_ms,
  });
}

/**
 * Phase 5 Custom Strategy & Immutable Version Persistence Repository (`DATABASE.md §6.2, §7, §8`).
 * Enforces single-active-strategy invariant, built-in `smc-ict-baseline` protection,
 * disabled-by-default custom drafts, and transactional hash-chained `audit_events`.
 */
export class StrategyRepo {
  readonly #sqlite: Database.Database;
  readonly #auditRepo: AuditRepo;
  readonly #clock: Clock;

  constructor(sqlite: Database.Database, auditRepo: AuditRepo, clock: Clock) {
    this.#sqlite = sqlite;
    this.#auditRepo = auditRepo;
    this.#clock = clock;
  }

  #mapStrategyRow(row: RawStrategyRow): StrategySummary {
    const activeVersion = row.active_version_id ? this.getVersionById(row.active_version_id) : null;

    return StrategySummarySchema.parse({
      id: row.id,
      slug: row.slug,
      name: row.name,
      description: row.description,
      isDefault: row.is_default === 1,
      isEnabled: row.is_enabled === 1,
      isArchived: row.is_archived === 1,
      archivedUtcMs: row.archived_utc_ms,
      activeVersionId: row.active_version_id,
      activeVersion,
      createdUtcMs: row.created_utc_ms,
      updatedUtcMs: row.updated_utc_ms,
    });
  }

  #getRawStrategyById(id: string): RawStrategyRow | null {
    const row = this.#sqlite.prepare('SELECT * FROM strategies WHERE id = ?').get(id) as
      RawStrategyRow | undefined;
    return row ?? null;
  }

  #resolveUniqueSlug(baseSlug: string): string {
    const existing = this.#sqlite
      .prepare('SELECT id FROM strategies WHERE slug = ? LIMIT 1')
      .get(baseSlug) as { id: string } | undefined;
    if (!existing) {
      return baseSlug;
    }

    for (let i = 2; i <= 100; i += 1) {
      const candidate = `${baseSlug.slice(0, 56)}-${i}`;
      const hit = this.#sqlite
        .prepare('SELECT id FROM strategies WHERE slug = ? LIMIT 1')
        .get(candidate) as { id: string } | undefined;
      if (!hit) {
        return candidate;
      }
    }
    return `${baseSlug.slice(0, 48)}-${ulid(this.#clock.nowUtcMs()).slice(-8).toLowerCase()}`;
  }

  #resolveUniqueCloneName(baseName: string): string {
    const existing = this.#sqlite
      .prepare('SELECT id FROM strategies WHERE name = ? LIMIT 1')
      .get(baseName) as { id: string } | undefined;
    if (!existing) {
      return baseName;
    }

    for (let i = 2; i <= 100; i += 1) {
      const candidate = `${baseName.slice(0, 72)} (${i})`;
      const hit = this.#sqlite
        .prepare('SELECT id FROM strategies WHERE name = ? LIMIT 1')
        .get(candidate) as { id: string } | undefined;
      if (!hit) {
        return candidate;
      }
    }
    return `${baseName.slice(0, 68)} (${ulid(this.#clock.nowUtcMs()).slice(-6)})`;
  }

  listStrategies(options: { includeArchived?: boolean } = {}): StrategySummary[] {
    const whereClause = options.includeArchived ? '' : 'WHERE is_archived = 0';
    const rows = this.#sqlite
      .prepare(
        `SELECT * FROM strategies ${whereClause} ORDER BY is_default DESC, created_utc_ms ASC, id ASC`,
      )
      .all() as RawStrategyRow[];

    return rows.map((row) => this.#mapStrategyRow(row));
  }

  getStrategyById(id: string): StrategySummary | null {
    const row = this.#getRawStrategyById(id);
    return row ? this.#mapStrategyRow(row) : null;
  }

  getStrategyBySlug(slug: string): StrategySummary | null {
    const row = this.#sqlite.prepare('SELECT * FROM strategies WHERE slug = ?').get(slug) as
      RawStrategyRow | undefined;
    return row ? this.#mapStrategyRow(row) : null;
  }

  getVersionById(versionId: string): StrategyVersionRecord | null {
    const row = this.#sqlite
      .prepare('SELECT * FROM strategy_versions WHERE id = ?')
      .get(versionId) as RawStrategyVersionRow | undefined;
    return row ? mapVersionRow(row) : null;
  }

  listVersions(strategyId: string): StrategyVersionRecord[] {
    const existing = this.#getRawStrategyById(strategyId);
    if (!existing) {
      throw new StrategyRepoError('NOT_FOUND', `Strategy '${strategyId}' not found.`);
    }

    const rows = this.#sqlite
      .prepare('SELECT * FROM strategy_versions WHERE strategy_id = ? ORDER BY version_number DESC')
      .all(strategyId) as RawStrategyVersionRow[];

    return rows.map(mapVersionRow);
  }

  getStrategyDetail(
    id: string,
  ): { strategy: StrategySummary; versions: StrategyVersionRecord[] } | null {
    const row = this.#getRawStrategyById(id);
    if (!row) {
      return null;
    }
    return {
      strategy: this.#mapStrategyRow(row),
      versions: this.listVersions(id),
    };
  }

  /**
   * Returns the currently enabled non-archived strategy, or the built-in default preset
   * when no strategy is explicitly enabled.
   */
  getActiveStrategy(): StrategySummary | null {
    const enabledRow = this.#sqlite
      .prepare('SELECT * FROM strategies WHERE is_enabled = 1 AND is_archived = 0 LIMIT 1')
      .get() as RawStrategyRow | undefined;
    if (enabledRow) {
      return this.#mapStrategyRow(enabledRow);
    }

    const defaultRow = this.#sqlite
      .prepare('SELECT * FROM strategies WHERE is_default = 1 AND is_archived = 0 LIMIT 1')
      .get() as RawStrategyRow | undefined;
    return defaultRow ? this.#mapStrategyRow(defaultRow) : null;
  }

  /**
   * Creates a new custom strategy + immutable v1 snapshot.
   * Custom strategies always start disabled (`is_enabled = 0`) per `FEATURE_DEVELOPMENT.md §5.2`.
   */
  createStrategy(input: CreateStrategyRepoInput): {
    strategy: StrategySummary;
    version: StrategyVersionRecord;
  } {
    const trimmedName = input.name.trim();
    const targetSlug = (input.slug ?? slugifyName(trimmedName)).trim().toLowerCase();
    const description = (input.description ?? '').trim();

    if (trimmedName.length < 3) {
      throw new StrategyRepoError(
        'VALIDATION_ERROR',
        'Strategy name must be at least 3 characters.',
      );
    }

    const nameConflict = this.#sqlite
      .prepare('SELECT id FROM strategies WHERE name = ? LIMIT 1')
      .get(trimmedName) as { id: string } | undefined;
    if (nameConflict) {
      throw new StrategyRepoError('CONFLICT', `Strategy name '${trimmedName}' already exists.`);
    }

    const slugConflict = this.#sqlite
      .prepare('SELECT id FROM strategies WHERE slug = ? LIMIT 1')
      .get(targetSlug) as { id: string } | undefined;
    if (slugConflict) {
      throw new StrategyRepoError('CONFLICT', `Strategy slug '${targetSlug}' already exists.`);
    }

    const nowUtcMs = this.#clock.nowUtcMs();
    const strategyId = ulid(nowUtcMs);
    const versionId = ulid(nowUtcMs + 1);
    const paramsJson = canonicalJsonStringify(input.params);
    const ruleAstJson = canonicalJsonStringify(input.ruleAst);
    const paramsHash = computeCanonicalParamsHash(paramsJson, ruleAstJson);
    const engineSchemaVersion = input.engineSchemaVersion ?? 1;

    const txn = this.#sqlite.transaction(() => {
      this.#sqlite
        .prepare(
          `INSERT INTO strategies (
            id, slug, name, description, is_default, is_enabled, is_archived, archived_utc_ms,
            active_version_id, created_utc_ms, updated_utc_ms
          ) VALUES (?, ?, ?, ?, 0, 0, 0, NULL, ?, ?, ?)`,
        )
        .run(strategyId, targetSlug, trimmedName, description, versionId, nowUtcMs, nowUtcMs);

      this.#sqlite
        .prepare(
          `INSERT INTO strategy_versions (
            id, strategy_id, version_number, params_json, rule_ast_json, params_hash, strategy_hash,
            engine_schema_version, created_utc_ms
          ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          versionId,
          strategyId,
          paramsJson,
          ruleAstJson,
          paramsHash,
          input.strategyHash,
          engineSchemaVersion,
          nowUtcMs,
        );

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'StrategyCreated',
        occurredUtcMs: nowUtcMs,
        source: input.audit.source,
        correlationId: input.audit.correlationId ?? null,
        payload: {
          strategyId,
          versionId,
          slug: targetSlug,
          name: trimmedName,
          versionNumber: 1,
          isEnabled: false,
          paramsHash,
          strategyHash: input.strategyHash,
        },
      });
    });

    txn.immediate();

    const strategy = this.getStrategyById(strategyId);
    const version = this.getVersionById(versionId);
    if (!strategy || !version) {
      throw new Error('Failed to load newly created strategy');
    }
    return { strategy, version };
  }

  /**
   * Appends a new immutable version snapshot to an existing custom strategy.
   * Built-in `smc-ict-baseline` preset cannot be overwritten in place.
   * Saving a new version resets `is_enabled = 0` so owner must review & re-enable manually.
   */
  createStrategyVersion(input: CreateStrategyVersionRepoInput): {
    strategy: StrategySummary;
    version: StrategyVersionRecord;
  } {
    const existing = this.#getRawStrategyById(input.strategyId);
    if (!existing || existing.is_archived === 1) {
      throw new StrategyRepoError('NOT_FOUND', `Strategy '${input.strategyId}' not found.`);
    }
    if (existing.is_default === 1) {
      throw new StrategyRepoError(
        'PROTECTED_PRESET',
        'Built-in smc-ict-baseline preset cannot be modified in place; clone it into a custom strategy.',
      );
    }

    const nowUtcMs = this.#clock.nowUtcMs();
    const versionId = ulid(nowUtcMs);
    const paramsJson = canonicalJsonStringify(input.params);
    const ruleAstJson = canonicalJsonStringify(input.ruleAst);
    const paramsHash = computeCanonicalParamsHash(paramsJson, ruleAstJson);
    const engineSchemaVersion = input.engineSchemaVersion ?? 1;

    let createdVersionNumber = 1;

    const txn = this.#sqlite.transaction(() => {
      const maxRow = this.#sqlite
        .prepare(
          'SELECT COALESCE(MAX(version_number), 0) AS max_ver FROM strategy_versions WHERE strategy_id = ?',
        )
        .get(input.strategyId) as { max_ver: number };
      createdVersionNumber = maxRow.max_ver + 1;

      this.#sqlite
        .prepare(
          `INSERT INTO strategy_versions (
            id, strategy_id, version_number, params_json, rule_ast_json, params_hash, strategy_hash,
            engine_schema_version, created_utc_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          versionId,
          input.strategyId,
          createdVersionNumber,
          paramsJson,
          ruleAstJson,
          paramsHash,
          input.strategyHash,
          engineSchemaVersion,
          nowUtcMs,
        );

      this.#sqlite
        .prepare(
          `UPDATE strategies
           SET active_version_id = ?, is_enabled = 0, updated_utc_ms = ?
           WHERE id = ?`,
        )
        .run(versionId, nowUtcMs, input.strategyId);

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'StrategyVersionCreated',
        occurredUtcMs: nowUtcMs,
        source: input.audit.source,
        correlationId: input.audit.correlationId ?? null,
        payload: {
          strategyId: input.strategyId,
          versionId,
          slug: existing.slug,
          versionNumber: createdVersionNumber,
          isEnabled: false,
          paramsHash,
          strategyHash: input.strategyHash,
        },
      });
    });

    txn.immediate();

    const strategy = this.getStrategyById(input.strategyId);
    const version = this.getVersionById(versionId);
    if (!strategy || !version) {
      throw new Error('Failed to load newly created strategy version');
    }
    return { strategy, version };
  }

  /**
   * Clones any strategy (including built-in `smc-ict-baseline v1`) into a new disabled custom strategy.
   */
  cloneStrategy(input: CloneStrategyRepoInput): {
    strategy: StrategySummary;
    version: StrategyVersionRecord;
  } {
    const source = this.#getRawStrategyById(input.sourceStrategyId);
    if (!source || source.is_archived === 1) {
      throw new StrategyRepoError(
        'NOT_FOUND',
        `Source strategy '${input.sourceStrategyId}' not found.`,
      );
    }

    const sourceVersionId = input.sourceVersionId ?? source.active_version_id;
    if (!sourceVersionId) {
      throw new StrategyRepoError('NOT_FOUND', 'Source strategy has no version to clone.');
    }
    const sourceVersion = this.getVersionById(sourceVersionId);
    if (!sourceVersion || sourceVersion.strategyId !== source.id) {
      throw new StrategyRepoError('NOT_FOUND', `Source version '${sourceVersionId}' not found.`);
    }

    const desiredName = (input.name ?? `${source.name} Fork`).trim();
    const resolvedName = input.name ? desiredName : this.#resolveUniqueCloneName(desiredName);
    const desiredSlug = input.slug
      ? input.slug.trim().toLowerCase()
      : this.#resolveUniqueSlug(slugifyName(resolvedName));

    const nameConflict = this.#sqlite
      .prepare('SELECT id FROM strategies WHERE name = ? LIMIT 1')
      .get(resolvedName) as { id: string } | undefined;
    if (nameConflict) {
      throw new StrategyRepoError('CONFLICT', `Strategy name '${resolvedName}' already exists.`);
    }

    const slugConflict = this.#sqlite
      .prepare('SELECT id FROM strategies WHERE slug = ? LIMIT 1')
      .get(desiredSlug) as { id: string } | undefined;
    if (slugConflict) {
      throw new StrategyRepoError('CONFLICT', `Strategy slug '${desiredSlug}' already exists.`);
    }

    const params = input.overrideParams ?? sourceVersion.params;
    const ruleAst = input.overrideRuleAst ?? sourceVersion.ruleAst;
    const paramsJson = canonicalJsonStringify(params);
    const ruleAstJson = canonicalJsonStringify(ruleAst);
    const paramsHash = computeCanonicalParamsHash(paramsJson, ruleAstJson);
    const strategyHash = input.overrideStrategyHash ?? sourceVersion.strategyHash ?? paramsHash;

    const nowUtcMs = this.#clock.nowUtcMs();
    const newStrategyId = ulid(nowUtcMs);
    const newVersionId = ulid(nowUtcMs + 1);
    const description = (input.description ?? source.description).trim();

    const txn = this.#sqlite.transaction(() => {
      this.#sqlite
        .prepare(
          `INSERT INTO strategies (
            id, slug, name, description, is_default, is_enabled, is_archived, archived_utc_ms,
            active_version_id, created_utc_ms, updated_utc_ms
          ) VALUES (?, ?, ?, ?, 0, 0, 0, NULL, ?, ?, ?)`,
        )
        .run(
          newStrategyId,
          desiredSlug,
          resolvedName,
          description,
          newVersionId,
          nowUtcMs,
          nowUtcMs,
        );

      this.#sqlite
        .prepare(
          `INSERT INTO strategy_versions (
            id, strategy_id, version_number, params_json, rule_ast_json, params_hash, strategy_hash,
            engine_schema_version, created_utc_ms
          ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          newVersionId,
          newStrategyId,
          paramsJson,
          ruleAstJson,
          paramsHash,
          strategyHash,
          sourceVersion.engineSchemaVersion,
          nowUtcMs,
        );

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'StrategyCreated',
        occurredUtcMs: nowUtcMs,
        source: input.audit.source,
        correlationId: input.audit.correlationId ?? null,
        payload: {
          strategyId: newStrategyId,
          versionId: newVersionId,
          slug: desiredSlug,
          name: resolvedName,
          versionNumber: 1,
          isEnabled: false,
          clonedFromStrategyId: source.id,
          clonedFromVersionId: sourceVersion.id,
          paramsHash,
          strategyHash,
        },
      });
    });

    txn.immediate();

    const strategy = this.getStrategyById(newStrategyId);
    const version = this.getVersionById(newVersionId);
    if (!strategy || !version) {
      throw new Error('Failed to load cloned strategy');
    }
    return { strategy, version };
  }

  /**
   * Activates a single strategy while atomically deactivating any previously active strategy
   * (enforcing the single-active-strategy invariant).
   */
  activateStrategy(id: string, audit: StrategyAuditMeta): StrategySummary {
    const target = this.#getRawStrategyById(id);
    if (!target || target.is_archived === 1) {
      throw new StrategyRepoError('NOT_FOUND', `Strategy '${id}' not found.`);
    }
    if (!target.active_version_id) {
      throw new StrategyRepoError('VALIDATION_ERROR', `Strategy '${id}' has no active version.`);
    }

    const nowUtcMs = this.#clock.nowUtcMs();

    const txn = this.#sqlite.transaction(() => {
      const previouslyActive = this.#sqlite
        .prepare('SELECT id, slug FROM strategies WHERE is_enabled = 1 AND is_archived = 0')
        .all() as Array<{ id: string; slug: string }>;

      this.#sqlite
        .prepare(
          'UPDATE strategies SET is_enabled = 0, updated_utc_ms = ? WHERE is_enabled = 1 AND id != ?',
        )
        .run(nowUtcMs, id);

      this.#sqlite
        .prepare('UPDATE strategies SET is_enabled = 1, updated_utc_ms = ? WHERE id = ?')
        .run(nowUtcMs, id);

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'StrategyActivated',
        occurredUtcMs: nowUtcMs,
        source: audit.source,
        correlationId: audit.correlationId ?? null,
        payload: {
          strategyId: id,
          slug: target.slug,
          activeVersionId: target.active_version_id,
          previousActiveStrategyIds: previouslyActive.filter((p) => p.id !== id).map((p) => p.id),
        },
      });
    });

    txn.immediate();

    const updated = this.getStrategyById(id);
    if (!updated) {
      throw new Error('Failed to reload activated strategy');
    }
    return updated;
  }

  deactivateStrategy(id: string, audit: StrategyAuditMeta): StrategySummary {
    const target = this.#getRawStrategyById(id);
    if (!target || target.is_archived === 1) {
      throw new StrategyRepoError('NOT_FOUND', `Strategy '${id}' not found.`);
    }

    const nowUtcMs = this.#clock.nowUtcMs();

    const txn = this.#sqlite.transaction(() => {
      this.#sqlite
        .prepare('UPDATE strategies SET is_enabled = 0, updated_utc_ms = ? WHERE id = ?')
        .run(nowUtcMs, id);

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'StrategyDeactivated',
        occurredUtcMs: nowUtcMs,
        source: audit.source,
        correlationId: audit.correlationId ?? null,
        payload: {
          strategyId: id,
          slug: target.slug,
          activeVersionId: target.active_version_id,
        },
      });
    });

    txn.immediate();

    const updated = this.getStrategyById(id);
    if (!updated) {
      throw new Error('Failed to reload deactivated strategy');
    }
    return updated;
  }

  updateStrategyMetadata(input: UpdateStrategyRepoInput): StrategySummary {
    const existing = this.#getRawStrategyById(input.id);
    if (!existing || existing.is_archived === 1) {
      throw new StrategyRepoError('NOT_FOUND', `Strategy '${input.id}' not found.`);
    }

    const hasMetadataEdit = input.name !== undefined || input.description !== undefined;
    if (hasMetadataEdit && existing.is_default === 1) {
      throw new StrategyRepoError(
        'PROTECTED_PRESET',
        'Built-in smc-ict-baseline preset metadata cannot be modified in place.',
      );
    }

    if (input.name !== undefined && input.name.trim() !== existing.name) {
      const conflict = this.#sqlite
        .prepare('SELECT id FROM strategies WHERE name = ? AND id != ? LIMIT 1')
        .get(input.name.trim(), input.id) as { id: string } | undefined;
      if (conflict) {
        throw new StrategyRepoError(
          'CONFLICT',
          `Strategy name '${input.name.trim()}' already exists.`,
        );
      }
    }

    const nowUtcMs = this.#clock.nowUtcMs();

    if (hasMetadataEdit) {
      const nextName = input.name !== undefined ? input.name.trim() : existing.name;
      const nextDesc =
        input.description !== undefined ? input.description.trim() : existing.description;

      const txn = this.#sqlite.transaction(() => {
        this.#sqlite
          .prepare(
            'UPDATE strategies SET name = ?, description = ?, updated_utc_ms = ? WHERE id = ?',
          )
          .run(nextName, nextDesc, nowUtcMs, input.id);

        this.#auditRepo.appendInCurrentTransaction({
          eventType: 'StrategyUpdated',
          occurredUtcMs: nowUtcMs,
          source: input.audit.source,
          correlationId: input.audit.correlationId ?? null,
          payload: {
            strategyId: input.id,
            slug: existing.slug,
            oldName: existing.name,
            newName: nextName,
            oldDescription: existing.description,
            newDescription: nextDesc,
          },
        });
      });
      txn.immediate();
    }

    if (input.isEnabled === true) {
      return this.activateStrategy(input.id, input.audit);
    }
    if (input.isEnabled === false) {
      return this.deactivateStrategy(input.id, input.audit);
    }

    const updated = this.getStrategyById(input.id);
    if (!updated) {
      throw new Error('Failed to reload updated strategy');
    }
    return updated;
  }

  /**
   * Soft-archives a custom strategy while keeping immutable `strategy_versions` intact.
   * Built-in `smc-ict-baseline` preset cannot be archived or deleted.
   */
  archiveStrategy(id: string, audit: StrategyAuditMeta): StrategySummary {
    const existing = this.#getRawStrategyById(id);
    if (!existing || existing.is_archived === 1) {
      throw new StrategyRepoError('NOT_FOUND', `Strategy '${id}' not found.`);
    }
    if (existing.is_default === 1) {
      throw new StrategyRepoError(
        'PROTECTED_PRESET',
        'Built-in smc-ict-baseline preset cannot be deleted or archived.',
      );
    }

    const nowUtcMs = this.#clock.nowUtcMs();

    const txn = this.#sqlite.transaction(() => {
      this.#sqlite
        .prepare(
          `UPDATE strategies
           SET is_archived = 1, is_enabled = 0, archived_utc_ms = ?, updated_utc_ms = ?
           WHERE id = ?`,
        )
        .run(nowUtcMs, nowUtcMs, id);

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'StrategyArchived',
        occurredUtcMs: nowUtcMs,
        source: audit.source,
        correlationId: audit.correlationId ?? null,
        payload: {
          strategyId: id,
          slug: existing.slug,
          name: existing.name,
          wasEnabled: existing.is_enabled === 1,
          archivedUtcMs: nowUtcMs,
        },
      });
    });

    txn.immediate();

    const archived = this.getStrategyById(id);
    if (!archived) {
      throw new Error('Failed to reload archived strategy');
    }
    return archived;
  }

  recordTranslationAudit(input: RecordTranslationAuditInput): void {
    const nowUtcMs = this.#clock.nowUtcMs();
    this.#auditRepo.append({
      eventType: 'StrategyTranslated',
      occurredUtcMs: nowUtcMs,
      source: input.audit.source,
      correlationId: input.audit.correlationId ?? null,
      payload: {
        promptVersion: input.promptVersion,
        status: input.status,
        provider: input.provider,
        model: input.model,
        strategyHash: input.strategyHash,
        descriptionLength: input.descriptionLength,
        issueCount: input.issueCount,
        degradedReason: input.degradedReason,
      },
    });
  }
}
