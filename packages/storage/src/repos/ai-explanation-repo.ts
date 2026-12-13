import type Database from 'better-sqlite3';
import { ulid } from 'ulid';
import {
  AiExplanationResultSchema,
  AiStructuredExplanationSchema,
  AiTokenUsageSchema,
  type AiExplanationResult,
  type Clock,
} from '@liqora/contracts';
import type { AuditRepo } from './audit-repo.js';

interface RawSignalAiExplanationRow {
  id: string;
  signal_id: string;
  prompt_version: string;
  input_hash: string;
  explanation_mode: string;
  provider: string;
  model: string;
  latency_ms: number;
  degraded_reason: string | null;
  explanation_json: string;
  token_usage_json: string | null;
  generated_utc_ms: number;
  created_utc_ms: number;
  updated_utc_ms: number;
}

function mapRowToResult(row: RawSignalAiExplanationRow, cached: boolean): AiExplanationResult {
  const explanation = AiStructuredExplanationSchema.parse(
    JSON.parse(row.explanation_json) as unknown,
  );
  const tokenUsage =
    row.token_usage_json !== null
      ? AiTokenUsageSchema.parse(JSON.parse(row.token_usage_json) as unknown)
      : undefined;

  return AiExplanationResultSchema.parse({
    signalId: row.signal_id,
    promptVersion: row.prompt_version,
    inputHash: row.input_hash,
    explanationMode: row.explanation_mode,
    provider: row.provider,
    model: row.model,
    cached,
    generatedUtcMs: row.generated_utc_ms,
    latencyMs: row.latency_ms,
    degradedReason: row.degraded_reason,
    explanation,
    ...(tokenUsage ? { tokenUsage } : {}),
  });
}

export interface SaveAiExplanationInput {
  readonly result: AiExplanationResult;
  readonly source: string;
  readonly correlationId?: string | null;
}

/**
 * Persists versioned AI explanations keyed by `(signalId, promptVersion)` alongside
 * transactional `signals` rationale sync and immutable `audit_events` logging
 * (`DATABASE.md §6.2, §8`, `INTEGRATIONS.md §7.3`).
 */
export class AiExplanationRepo {
  readonly #sqlite: Database.Database;
  readonly #auditRepo: AuditRepo;
  readonly #clock: Clock;

  constructor(sqlite: Database.Database, auditRepo: AuditRepo, clock: Clock) {
    this.#sqlite = sqlite;
    this.#auditRepo = auditRepo;
    this.#clock = clock;
  }

  /**
   * Returns a cached explanation for `(signalId, promptVersion)` when present and matching `inputHash`.
   */
  getCached(
    signalId: string,
    promptVersion: string,
    expectedInputHash?: string,
  ): AiExplanationResult | null {
    const row = this.#sqlite
      .prepare(
        `SELECT * FROM signal_ai_explanations
         WHERE signal_id = ? AND prompt_version = ?
         LIMIT 1`,
      )
      .get(signalId, promptVersion) as RawSignalAiExplanationRow | undefined;

    if (!row) {
      return null;
    }

    if (expectedInputHash !== undefined && row.input_hash !== expectedInputHash) {
      return null;
    }

    return mapRowToResult(row, true);
  }

  getLatestBySignalId(signalId: string): AiExplanationResult | null {
    const row = this.#sqlite
      .prepare(
        `SELECT * FROM signal_ai_explanations
         WHERE signal_id = ?
         ORDER BY updated_utc_ms DESC, generated_utc_ms DESC
         LIMIT 1`,
      )
      .get(signalId) as RawSignalAiExplanationRow | undefined;

    return row ? mapRowToResult(row, true) : null;
  }

  /**
   * Atomically upserts `(signalId, promptVersion)` in `signal_ai_explanations`, syncs `signals`,
   * and appends an immutable `AiExplanationReady` or `AiDegraded` event to `audit_events`.
   */
  saveAndAudit(input: SaveAiExplanationInput): AiExplanationResult {
    const validated = AiExplanationResultSchema.parse(input.result);
    const explanationJson = JSON.stringify(validated.explanation);
    const tokenUsageJson = validated.tokenUsage ? JSON.stringify(validated.tokenUsage) : null;
    const nowUtcMs = this.#clock.nowUtcMs();
    const id = ulid(nowUtcMs);

    const txn = this.#sqlite.transaction(() => {
      this.#sqlite
        .prepare(
          `INSERT INTO signal_ai_explanations (
            id, signal_id, prompt_version, input_hash, explanation_mode, provider, model,
            latency_ms, degraded_reason, explanation_json, token_usage_json,
            generated_utc_ms, created_utc_ms, updated_utc_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(signal_id, prompt_version) DO UPDATE SET
            input_hash = excluded.input_hash,
            explanation_mode = excluded.explanation_mode,
            provider = excluded.provider,
            model = excluded.model,
            latency_ms = excluded.latency_ms,
            degraded_reason = excluded.degraded_reason,
            explanation_json = excluded.explanation_json,
            token_usage_json = excluded.token_usage_json,
            generated_utc_ms = excluded.generated_utc_ms,
            updated_utc_ms = excluded.updated_utc_ms`,
        )
        .run(
          id,
          validated.signalId,
          validated.promptVersion,
          validated.inputHash,
          validated.explanationMode,
          validated.provider,
          validated.model,
          validated.latencyMs,
          validated.degradedReason,
          explanationJson,
          tokenUsageJson,
          validated.generatedUtcMs,
          nowUtcMs,
          nowUtcMs,
        );

      if (validated.provider === 'gemini' || validated.provider === 'ollama') {
        this.#sqlite
          .prepare(
            `UPDATE signals
             SET ai_rationale_json = ?, ai_provider = ?, ai_generated_utc_ms = ?
             WHERE id = ?`,
          )
          .run(explanationJson, validated.provider, validated.generatedUtcMs, validated.signalId);
      } else {
        this.#sqlite
          .prepare(
            `UPDATE signals
             SET ai_rationale_json = NULL, ai_provider = NULL, ai_generated_utc_ms = NULL
             WHERE id = ?`,
          )
          .run(validated.signalId);
      }

      const eventType =
        validated.explanationMode === 'AI_ENRICHED' ? 'AiExplanationReady' : 'AiDegraded';

      this.#auditRepo.appendInCurrentTransaction({
        eventType,
        occurredUtcMs: nowUtcMs,
        source: input.source,
        correlationId: input.correlationId ?? null,
        payload: {
          signalId: validated.signalId,
          promptVersion: validated.promptVersion,
          inputHash: validated.inputHash,
          explanationMode: validated.explanationMode,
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
