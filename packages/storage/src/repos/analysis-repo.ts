import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { ulid } from 'ulid';
import {
  AnalysisSnapshotPayloadSchema,
  SignalEvidenceSchema,
  SignalRecordSchema,
  StrategySummarySchema,
  StrategyVersionRecordSchema,
  type AnalysisSnapshotPayload,
  type Clock,
  type DataProvenance,
  type SetupDirection,
  type SetupGrade,
  type SignalDirection,
  type SignalEvidence,
  type SignalRecord,
  type StrategySummary,
  type StrategyVersionRecord,
  type Timeframe,
} from '@liqora/contracts';
import { canonicalJsonStringify } from '../audit-redactor.js';

export const BASELINE_STRATEGY_ID = '01J00000000000000000000000';
export const BASELINE_STRATEGY_VERSION_ID = '01J00000000000000000000001';

const BASELINE_PARAMS = {
  swingLookback: 5,
  atrPeriod: 14,
  bosBreak: 'body_close',
  chochBreak: 'body_close',
  minDisplacementBodyAtr: 1.5,
  minDisplacementBodyRatio: 0.65,
  minFvgAtrMultiple: 0.25,
  fvgMitigation: '50_pct_ce',
  obSelection: 'last_opposite_candle_before_displacement',
  liquidityEqualToleranceAtr: 0.1,
  maxActiveZonesPerType: 10,
  maxSetupAgeBars: 16,
} as const;

const BASELINE_RULE_AST = {
  kind: 'baseline',
  slug: 'smc-ict-baseline',
  version: 1,
} as const;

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

interface RawSignalRow {
  id: string;
  provider: string;
  is_mock: number;
  symbol: string;
  tf: string;
  candle_open_utc_ms: number;
  strategy_version_id: string;
  poi_id: string;
  direction: string;
  grade: string;
  evidence_json: string;
  invalidation_price: string;
  entry_price: string;
  sl_price: string;
  tp1_price: string;
  tp2_price: string | null;
  rr_ratio: number;
  input_hash: string;
  ai_rationale_json: string | null;
  ai_provider: string | null;
  ai_generated_utc_ms: number | null;
  created_utc_ms: number;
}

interface RawSnapshotRow {
  id: string;
  provider: string;
  is_mock: number;
  feed_state: string;
  symbol: string;
  tf: string;
  strategy_version_id: string;
  evaluation_now_utc_ms: number;
  input_hash: string;
  ltf_bias: string;
  htf_overall_bias: string;
  snapshot_json: string;
  created_utc_ms: number;
}

function mapStrategyVersionRow(row: RawStrategyVersionRow): StrategyVersionRecord {
  return StrategyVersionRecordSchema.parse({
    id: row.id,
    strategyId: row.strategy_id,
    versionNumber: row.version_number,
    params: JSON.parse(row.params_json) as Record<string, unknown>,
    ruleAst: JSON.parse(row.rule_ast_json) as Record<string, unknown>,
    paramsHash: row.params_hash,
    ...(row.strategy_hash ? { strategyHash: row.strategy_hash } : {}),
    engineSchemaVersion: row.engine_schema_version,
    createdUtcMs: row.created_utc_ms,
  });
}

function mapSignalRow(
  row: RawSignalRow,
  resolveProvenance?: (symbol: string, provider: string, isMock: boolean) => DataProvenance,
): SignalRecord {
  const isMock = row.is_mock === 1;
  const evidence = SignalEvidenceSchema.parse(JSON.parse(row.evidence_json) as unknown);
  const provenance: DataProvenance = resolveProvenance
    ? resolveProvenance(row.symbol, row.provider, isMock)
    : {
        source: row.provider,
        isMock,
        feedState: 'HEALTHY',
        asOfUtcMs: evidence.confirmedAtUtc,
      };

  const explanationMode =
    row.ai_provider !== null && row.ai_rationale_json !== null
      ? 'AI_ENRICHED'
      : evidence.explanationMode;

  return SignalRecordSchema.parse({
    id: row.id,
    provider: row.provider,
    provenance,
    symbol: row.symbol,
    tf: row.tf,
    candleOpenUtcMs: row.candle_open_utc_ms,
    strategyVersionId: row.strategy_version_id,
    direction: row.direction,
    grade: row.grade,
    evidence,
    invalidationPrice: row.invalidation_price,
    entryPrice: row.entry_price,
    slPrice: row.sl_price,
    tp1Price: row.tp1_price,
    tp2Price: row.tp2_price,
    rrRatio: row.rr_ratio,
    inputHash: row.input_hash,
    explanationMode,
    aiRationale:
      row.ai_rationale_json !== null ? (JSON.parse(row.ai_rationale_json) as unknown) : null,
    aiProvider: row.ai_provider,
    aiGeneratedUtcMs: row.ai_generated_utc_ms,
    createdUtcMs: row.created_utc_ms,
  });
}

export interface UpsertSignalInput {
  readonly provider: string;
  readonly isMock: boolean;
  readonly symbol: string;
  readonly tf: Timeframe;
  readonly candleOpenUtcMs: number;
  readonly strategyVersionId: string;
  readonly poiId: string;
  readonly direction: SetupDirection | SignalDirection;
  readonly grade: SetupGrade;
  readonly evidence: SignalEvidence;
  readonly invalidationPrice: string;
  readonly entryPrice: string;
  readonly slPrice: string;
  readonly tp1Price: string;
  readonly tp2Price: string | null;
  readonly rrRatio: number;
  readonly inputHash: string;
  readonly createdUtcMs?: number;
  readonly provenance?: DataProvenance;
}

export interface ListSignalsOptions {
  cursor?: string;
  limit?: number;
  symbol?: string;
  tf?: Timeframe;
  grade?: SetupGrade;
  strategyVersionId?: string;
  includeSkip?: boolean;
}

export interface ListSignalsResult {
  items: SignalRecord[];
  nextCursor: string | null;
}

export interface SaveAnalysisSnapshotInput {
  readonly provider: string;
  readonly isMock: boolean;
  readonly feedState: DataProvenance['feedState'];
  readonly symbol: string;
  readonly tf: Timeframe;
  readonly strategyVersionId: string;
  readonly evaluationNowUtcMs: number;
  readonly inputHash: string;
  readonly snapshot: AnalysisSnapshotPayload;
}

/**
 * Deterministic strategies, immutable `strategy_versions`, graded `signals`, and
 * `analysis_snapshots` repository (`DATABASE.md §6.2, §7, §8`).
 */
export class AnalysisRepo {
  readonly #sqlite: Database.Database;
  readonly #clock: Clock;

  constructor(sqlite: Database.Database, clock: Clock) {
    this.#sqlite = sqlite;
    this.#clock = clock;
  }

  /**
   * Idempotently seeds `smc-ict-baseline v1` in Step 5 of `bootStorage`
   * without mutating existing immutable `strategy_versions` rows.
   */
  ensureDefaultBaselineStrategy(): StrategySummary {
    const nowUtcMs = this.#clock.nowUtcMs();
    const paramsJson = canonicalJsonStringify(BASELINE_PARAMS);
    const ruleAstJson = canonicalJsonStringify(BASELINE_RULE_AST);
    const paramsHash = crypto
      .createHash('sha256')
      .update(`${paramsJson}|${ruleAstJson}`, 'utf8')
      .digest('hex');

    const txn = this.#sqlite.transaction(() => {
      this.#sqlite
        .prepare(
          `INSERT OR IGNORE INTO strategies (
            id, slug, name, description, is_default, is_enabled, active_version_id, created_utc_ms, updated_utc_ms
          ) VALUES (?, ?, ?, ?, 1, 1, ?, ?, ?)`,
        )
        .run(
          BASELINE_STRATEGY_ID,
          'smc-ict-baseline',
          'SMC/ICT Baseline v1',
          'Deterministic Smart Money Concepts & ICT Killzone baseline strategy.',
          BASELINE_STRATEGY_VERSION_ID,
          nowUtcMs,
          nowUtcMs,
        );

      this.#sqlite
        .prepare(
          `INSERT OR IGNORE INTO strategy_versions (
            id, strategy_id, version_number, params_json, rule_ast_json, params_hash, engine_schema_version, created_utc_ms
          ) VALUES (?, ?, 1, ?, ?, ?, 1, ?)`,
        )
        .run(
          BASELINE_STRATEGY_VERSION_ID,
          BASELINE_STRATEGY_ID,
          paramsJson,
          ruleAstJson,
          paramsHash,
          nowUtcMs,
        );
    });
    txn.immediate();

    const strategies = this.listStrategies();
    const baseline = strategies.find((s) => s.slug === 'smc-ict-baseline');
    if (!baseline) {
      throw new Error('Failed to seed default smc-ict-baseline strategy.');
    }
    return baseline;
  }

  listStrategies(): StrategySummary[] {
    const strategyRows = this.#sqlite
      .prepare(
        'SELECT * FROM strategies WHERE is_archived = 0 ORDER BY is_default DESC, created_utc_ms ASC',
      )
      .all() as RawStrategyRow[];

    return strategyRows.map((row) => {
      let activeVersion: StrategyVersionRecord | null = null;
      if (row.active_version_id) {
        activeVersion = this.getStrategyVersion(row.active_version_id);
      }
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
    });
  }

  getStrategyVersion(id: string): StrategyVersionRecord | null {
    const row = this.#sqlite.prepare('SELECT * FROM strategy_versions WHERE id = ?').get(id) as
      RawStrategyVersionRow | undefined;
    return row ? mapStrategyVersionRow(row) : null;
  }

  /**
   * Persists a deterministic analysis snapshot (deduplicating identical
   * `(provider, symbol, tf, strategyVersionId, inputHash, feedState)` evaluations).
   */
  saveSnapshot(input: SaveAnalysisSnapshotInput): AnalysisSnapshotPayload {
    const validated = AnalysisSnapshotPayloadSchema.parse(input.snapshot);
    const existing = this.#sqlite
      .prepare(
        `SELECT * FROM analysis_snapshots
         WHERE provider = ? AND symbol = ? AND tf = ? AND strategy_version_id = ?
           AND input_hash = ? AND feed_state = ?
         ORDER BY created_utc_ms DESC LIMIT 1`,
      )
      .get(
        input.provider,
        input.symbol,
        input.tf,
        input.strategyVersionId,
        input.inputHash,
        input.feedState,
      ) as RawSnapshotRow | undefined;

    if (existing) {
      return AnalysisSnapshotPayloadSchema.parse({
        ...(JSON.parse(existing.snapshot_json) as Record<string, unknown>),
        id: existing.id,
      });
    }

    const nowUtcMs = this.#clock.nowUtcMs();
    const id = ulid(nowUtcMs);
    const payloadWithId: AnalysisSnapshotPayload = { ...validated, id };
    const snapshotJson = JSON.stringify(payloadWithId);

    this.#sqlite
      .prepare(
        `INSERT INTO analysis_snapshots (
          id, provider, is_mock, feed_state, symbol, tf, strategy_version_id,
          evaluation_now_utc_ms, input_hash, ltf_bias, htf_overall_bias, snapshot_json, created_utc_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.provider,
        input.isMock ? 1 : 0,
        input.feedState,
        input.symbol,
        input.tf,
        input.strategyVersionId,
        input.evaluationNowUtcMs,
        input.inputHash,
        validated.ltfBias,
        validated.mtfConfluence.htfBias.overallBias,
        snapshotJson,
        nowUtcMs,
      );

    return payloadWithId;
  }

  getLatestSnapshot(query: {
    provider?: string;
    symbol: string;
    tf: Timeframe;
    strategyVersionId?: string;
  }): AnalysisSnapshotPayload | null {
    const conditions: string[] = ['symbol = ?', 'tf = ?'];
    const params: unknown[] = [query.symbol, query.tf];

    if (query.provider !== undefined) {
      conditions.push('provider = ?');
      params.push(query.provider);
    }
    if (query.strategyVersionId !== undefined) {
      conditions.push('strategy_version_id = ?');
      params.push(query.strategyVersionId);
    }

    const row = this.#sqlite
      .prepare(
        `SELECT * FROM analysis_snapshots
         WHERE ${conditions.join(' AND ')}
         ORDER BY evaluation_now_utc_ms DESC, created_utc_ms DESC
         LIMIT 1`,
      )
      .get(...params) as RawSnapshotRow | undefined;

    if (!row) {
      return null;
    }

    return AnalysisSnapshotPayloadSchema.parse({
      ...(JSON.parse(row.snapshot_json) as Record<string, unknown>),
      id: row.id,
    });
  }

  /**
   * Inserts or updates lifecycle state of a graded signal, strictly deduplicated on
   * `(provider, symbol, tf, strategyVersionId, poiId, direction)`.
   */
  upsertSignal(input: UpsertSignalInput): {
    signal: SignalRecord;
    created: boolean;
    lifecycleChanged: boolean;
  } {
    const validatedEvidence = SignalEvidenceSchema.parse(input.evidence);
    const txn = this.#sqlite.transaction(() => {
      const existing = this.#sqlite
        .prepare(
          `SELECT * FROM signals
           WHERE provider = ? AND symbol = ? AND tf = ? AND strategy_version_id = ?
             AND poi_id = ? AND direction = ?
           LIMIT 1`,
        )
        .get(
          input.provider,
          input.symbol,
          input.tf,
          input.strategyVersionId,
          input.poiId,
          input.direction,
        ) as RawSignalRow | undefined;

      if (existing) {
        const prevEvidence = SignalEvidenceSchema.parse(
          JSON.parse(existing.evidence_json) as unknown,
        );
        const lifecycleChanged =
          prevEvidence.status !== validatedEvidence.status ||
          prevEvidence.outcome !== validatedEvidence.outcome ||
          prevEvidence.activatedAtUtc !== validatedEvidence.activatedAtUtc ||
          prevEvidence.completedAtUtc !== validatedEvidence.completedAtUtc ||
          prevEvidence.invalidatedAtUtc !== validatedEvidence.invalidatedAtUtc ||
          prevEvidence.expiredAtUtc !== validatedEvidence.expiredAtUtc;

        if (lifecycleChanged) {
          const updatedEvidence: SignalEvidence = {
            ...prevEvidence,
            status: validatedEvidence.status,
            outcome: validatedEvidence.outcome,
            activatedAtUtc: validatedEvidence.activatedAtUtc,
            completedAtUtc: validatedEvidence.completedAtUtc,
            invalidatedAtUtc: validatedEvidence.invalidatedAtUtc,
            expiredAtUtc: validatedEvidence.expiredAtUtc,
          };
          this.#sqlite
            .prepare('UPDATE signals SET evidence_json = ? WHERE id = ?')
            .run(JSON.stringify(updatedEvidence), existing.id);
          existing.evidence_json = JSON.stringify(updatedEvidence);
        }

        const mapped = mapSignalRow(
          existing,
          input.provenance ? () => input.provenance! : undefined,
        );
        return { signal: mapped, created: false, lifecycleChanged };
      }

      const createdUtcMs = input.createdUtcMs ?? this.#clock.nowUtcMs();
      const id = ulid(createdUtcMs);
      const evidenceJson = JSON.stringify(validatedEvidence);

      this.#sqlite
        .prepare(
          `INSERT INTO signals (
            id, provider, is_mock, symbol, tf, candle_open_utc_ms, strategy_version_id,
            poi_id, direction, grade, evidence_json, invalidation_price, entry_price,
            sl_price, tp1_price, tp2_price, rr_ratio, input_hash,
            ai_rationale_json, ai_provider, ai_generated_utc_ms, created_utc_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?)`,
        )
        .run(
          id,
          input.provider,
          input.isMock ? 1 : 0,
          input.symbol,
          input.tf,
          input.candleOpenUtcMs,
          input.strategyVersionId,
          input.poiId,
          input.direction,
          input.grade,
          evidenceJson,
          input.invalidationPrice,
          input.entryPrice,
          input.slPrice,
          input.tp1Price,
          input.tp2Price,
          input.rrRatio,
          input.inputHash,
          createdUtcMs,
        );

      const inserted = this.#sqlite
        .prepare('SELECT * FROM signals WHERE id = ?')
        .get(id) as RawSignalRow;

      const mapped = mapSignalRow(inserted, input.provenance ? () => input.provenance! : undefined);
      return { signal: mapped, created: true, lifecycleChanged: false };
    });

    return txn.immediate();
  }

  getSignalById(
    id: string,
    resolveProvenance?: (symbol: string, provider: string, isMock: boolean) => DataProvenance,
  ): SignalRecord | null {
    const row = this.#sqlite.prepare('SELECT * FROM signals WHERE id = ?').get(id) as
      RawSignalRow | undefined;
    return row ? mapSignalRow(row, resolveProvenance) : null;
  }

  /**
   * Cursor-paginated signal query ordered newest-first (`created_utc_ms DESC, id DESC`).
   */
  listSignals(
    options: ListSignalsOptions = {},
    resolveProvenance?: (symbol: string, provider: string, isMock: boolean) => DataProvenance,
  ): ListSignalsResult {
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (options.symbol !== undefined) {
      conditions.push('symbol = ?');
      params.push(options.symbol);
    }
    if (options.tf !== undefined) {
      conditions.push('tf = ?');
      params.push(options.tf);
    }
    if (options.grade !== undefined) {
      conditions.push('grade = ?');
      params.push(options.grade);
    }
    if (options.strategyVersionId !== undefined) {
      conditions.push('strategy_version_id = ?');
      params.push(options.strategyVersionId);
    }
    if (options.includeSkip === false) {
      conditions.push("grade != 'SKIP'");
    }
    if (options.cursor !== undefined) {
      const [tsRaw, cursorId] = options.cursor.split('_');
      const cursorTs = Number(tsRaw);
      if (!Number.isInteger(cursorTs) || cursorTs < 0 || !cursorId) {
        throw new Error('Invalid signal pagination cursor');
      }
      conditions.push('(created_utc_ms < ? OR (created_utc_ms = ? AND id < ?))');
      params.push(cursorTs, cursorTs, cursorId);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.#sqlite
      .prepare(
        `SELECT * FROM signals
         ${whereClause}
         ORDER BY created_utc_ms DESC, id DESC
         LIMIT ?`,
      )
      .all(...params, limit + 1) as RawSignalRow[];

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const items = pageRows.map((row) => mapSignalRow(row, resolveProvenance));
    const last = items.at(-1);
    const nextCursor = hasMore && last ? `${last.createdUtcMs}_${last.id}` : null;

    return { items, nextCursor };
  }
}
