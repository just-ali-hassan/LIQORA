import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { ulid } from 'ulid';
import {
  ClientOrderIdSchema,
  MIN_TURBO_SOAK_APPROVAL_TRADES,
  MIN_TURBO_SOAK_DAYS,
  Sha256HexSchema,
  TurboArmingStateSchema,
  TurboBlockReasonSchema,
  TurboDisarmReasonSchema,
  TurboEvaluationOutcomeSchema,
  TurboEvaluationRecordSchema,
  TurboPolicyConfigSchema,
  TurboSoakGateProgressSchema,
  RiskVetoCodeSchema,
  type ClientOrderId,
  type Clock,
  type ExecutionOrderSide,
  type ExecutionOrderType,
  type ExecutionTarget,
  type RiskVetoCode,
  type Timeframe,
  type TurboArmingState,
  type TurboBlockReason,
  type TurboDisarmReason,
  type TurboEvaluationOutcome,
  type TurboEvaluationRecord,
  type TurboPolicyConfig,
  type TurboSoakGateProgress,
  type TurboVerdictKind,
} from '@liqora/contracts';
import { BASELINE_STRATEGY_ID } from './analysis-repo.js';
import type { AuditRepo } from './audit-repo.js';
import type { RiskStateRepo } from './risk-state-repo.js';

const TURBO_STATE_ID = 'default';
const MS_PER_DAY = 86_400_000;

export type TurboRepoErrorCode = 'NOT_FOUND' | 'CONFLICT' | 'VALIDATION_ERROR';

export class TurboRepoError extends Error {
  readonly code: TurboRepoErrorCode;

  constructor(code: TurboRepoErrorCode, message: string) {
    super(message);
    this.name = 'TurboRepoError';
    this.code = code;
  }
}

export interface TurboAuditMeta {
  readonly source: string;
  readonly correlationId?: string | null;
}

interface RawTurboStateRow {
  id: string;
  status: string;
  disarm_reason: string | null;
  armed_at_utc_ms: number | null;
  expires_at_utc_ms: number | null;
  disarmed_at_utc_ms: number | null;
  policy_json: string;
  policy_hash: string;
  pinned_strategy_id: string;
  pinned_strategy_version: number;
  pinned_strategy_hash: string;
  daily_window_date_utc: string | null;
  orders_dispatched_today: number;
  last_order_at_by_symbol_json: string;
  last_dispatched_client_order_id: string | null;
  owner_attested_at_utc_ms: number | null;
  sequence: number;
  updated_utc_ms: number;
}

interface RawTurboEvaluationRow {
  id: string;
  idempotency_key: string;
  dedup_key: string;
  signal_id: string | null;
  symbol: string;
  timeframe: string;
  candle_close_time_utc_ms: number;
  strategy_id: string;
  strategy_version: number;
  strategy_hash: string;
  policy_hash: string;
  execution_target: string;
  verdict: string;
  outcome: string;
  disarm_reason: string | null;
  block_reasons_json: string;
  risk_vetoes_json: string;
  live_order_id: string | null;
  broker_order_id: string | null;
  detail: string | null;
  evaluated_at_utc_ms: number;
  created_utc_ms: number;
}

export interface PersistedTurboStateSnapshot {
  readonly state: TurboArmingState;
  readonly policy: TurboPolicyConfig;
  readonly policyHash: string;
  readonly ownerAttestedAtUtc: number | null;
  readonly updatedUtcMs: number;
}

export interface ListTurboEvaluationsOptions {
  readonly cursor?: string;
  readonly limit?: number;
  readonly outcome?: TurboEvaluationOutcome;
  readonly symbol?: string;
}

export interface ListTurboEvaluationsResult {
  readonly items: TurboEvaluationRecord[];
  readonly nextCursor: string | null;
}

export interface CommitTurboWriteAheadDispatchInput {
  readonly evaluationId: string;
  readonly orderId: string;
  readonly accountId: string;
  readonly provider: string;
  readonly idempotencyKey: ClientOrderId;
  readonly signalId: string | null;
  readonly symbol: string;
  readonly timeframe: Timeframe;
  readonly candleCloseTimeUtc: number;
  readonly strategyId: string;
  readonly strategyVersion: number;
  readonly strategyHash: string;
  readonly policyHash: string;
  readonly executionTarget: ExecutionTarget;
  readonly side: ExecutionOrderSide;
  readonly orderType: ExecutionOrderType;
  readonly qty: string;
  readonly entryPrice: string;
  readonly stopLoss: string;
  readonly takeProfit: string;
  readonly nextArmingState: TurboArmingState;
  readonly evaluatedAtUtc: number;
  readonly detail?: string | null;
  readonly audit: TurboAuditMeta;
}

export interface RecordBlockedTurboEvaluationInput {
  readonly evaluationId?: string;
  readonly idempotencyKey: ClientOrderId;
  readonly signalId: string | null;
  readonly symbol: string;
  readonly timeframe: Timeframe;
  readonly candleCloseTimeUtc: number;
  readonly strategyId: string;
  readonly strategyVersion: number;
  readonly strategyHash: string;
  readonly policyHash: string;
  readonly executionTarget: ExecutionTarget;
  readonly disarmReason: TurboDisarmReason | null;
  readonly blockReasons: readonly TurboBlockReason[];
  readonly riskVetoes: readonly RiskVetoCode[];
  readonly nextArmingState?: TurboArmingState;
  readonly autoDisarm: boolean;
  readonly evaluatedAtUtc: number;
  readonly detail?: string | null;
  readonly audit: TurboAuditMeta;
}

function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalizeJson(item))).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  const entries = keys.map((key) => `${JSON.stringify(key)}:${canonicalizeJson(record[key])}`);
  return `{${entries.join(',')}}`;
}

function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

export function computeCanonicalTurboPolicyHash(policy: TurboPolicyConfig): string {
  const normalizedSymbols = [
    ...new Set(policy.allowedSymbols.map((s) => s.trim().toUpperCase())),
  ].sort();
  const normalizedTimeframes = [...new Set(policy.allowedTimeframes)].sort();
  return sha256Hex(
    canonicalizeJson({
      allowedSymbols: normalizedSymbols,
      allowedTimeframes: normalizedTimeframes,
      minGrade: policy.minGrade,
      pinnedStrategyId: policy.pinnedStrategyId.trim(),
      pinnedStrategyVersion: policy.pinnedStrategyVersion,
      pinnedStrategyHash: policy.pinnedStrategyHash,
      maxOrdersPerDay: policy.maxOrdersPerDay,
      maxConsecutiveLosses: policy.maxConsecutiveLosses,
      cooldownMinutes: policy.cooldownMinutes,
      maxRiskPerTradePct: policy.maxRiskPerTradePct,
      maxDailyLossPct: policy.maxDailyLossPct,
      executionTarget: policy.executionTarget,
      armTtlMs: policy.armTtlMs,
      soakGate: policy.soakGate,
      armingAttestation: policy.armingAttestation,
    }),
  );
}

export function buildTurboCandleDedupKey(input: {
  readonly symbol: string;
  readonly timeframe: Timeframe;
  readonly candleCloseTimeUtc: number;
  readonly strategyHash: string;
}): string {
  return `${input.symbol.trim().toUpperCase()}:${input.timeframe}:${input.candleCloseTimeUtc}:${input.strategyHash}`;
}

function encodeCursor(timestampMs: number, id: string): string {
  return Buffer.from(JSON.stringify({ t: timestampMs, id }), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): { t: number; id: string } | null {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      t?: unknown;
      id?: unknown;
    };
    if (
      typeof parsed.t === 'number' &&
      Number.isInteger(parsed.t) &&
      typeof parsed.id === 'string'
    ) {
      return { t: parsed.t, id: parsed.id };
    }
    return null;
  } catch {
    return null;
  }
}

function mapStateRow(row: RawTurboStateRow): PersistedTurboStateSnapshot {
  const policy = TurboPolicyConfigSchema.parse(JSON.parse(row.policy_json));
  const lastOrderAtUtcBySymbol = JSON.parse(row.last_order_at_by_symbol_json) as Record<
    string,
    number
  >;
  const state = TurboArmingStateSchema.parse({
    status: row.status,
    armedAtUtc: row.armed_at_utc_ms,
    expiresAtUtc: row.expires_at_utc_ms,
    disarmedAtUtc: row.disarmed_at_utc_ms,
    disarmReason: row.disarm_reason,
    pinnedPolicyHash: row.status === 'ARMED' ? row.policy_hash : null,
    dailyWindowDateUtc: row.daily_window_date_utc,
    ordersDispatchedToday: row.orders_dispatched_today,
    lastOrderAtUtcBySymbol,
    lastDispatchedClientOrderId: row.last_dispatched_client_order_id,
    sequence: row.sequence,
  });

  return {
    state,
    policy,
    policyHash: Sha256HexSchema.parse(row.policy_hash),
    ownerAttestedAtUtc: row.owner_attested_at_utc_ms,
    updatedUtcMs: row.updated_utc_ms,
  };
}

function mapEvaluationRow(row: RawTurboEvaluationRow): TurboEvaluationRecord {
  const blockReasonsRaw = JSON.parse(row.block_reasons_json) as unknown[];
  const riskVetoesRaw = JSON.parse(row.risk_vetoes_json) as unknown[];
  return TurboEvaluationRecordSchema.parse({
    id: row.id,
    idempotencyKey: row.idempotency_key,
    dedupKey: row.dedup_key,
    signalId: row.signal_id,
    symbol: row.symbol,
    timeframe: row.timeframe,
    candleCloseTimeUtc: row.candle_close_time_utc_ms,
    strategyId: row.strategy_id,
    strategyVersion: row.strategy_version,
    strategyHash: row.strategy_hash,
    policyHash: row.policy_hash,
    executionTarget: row.execution_target,
    verdict: row.verdict as TurboVerdictKind,
    outcome: TurboEvaluationOutcomeSchema.parse(row.outcome),
    disarmReason: row.disarm_reason ? TurboDisarmReasonSchema.parse(row.disarm_reason) : null,
    blockReasons: blockReasonsRaw.map((r) => TurboBlockReasonSchema.parse(r)),
    riskVetoes: riskVetoesRaw.map((r) => RiskVetoCodeSchema.parse(r)),
    liveOrderId: row.live_order_id,
    brokerOrderId: row.broker_order_id,
    detail: row.detail,
    evaluatedAtUtc: row.evaluated_at_utc_ms,
    createdAtUtc: row.created_utc_ms,
  });
}

function isSqliteUniqueConstraintError(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  const code = (err as { code?: unknown }).code;
  return (
    code === 'SQLITE_CONSTRAINT_UNIQUE' ||
    code === 'SQLITE_CONSTRAINT_PRIMARYKEY' ||
    err.message.includes('UNIQUE constraint failed')
  );
}

/**
 * Phase 9 Slice 9B Turbo Persistence & Soak-Gate Repository (`DATABASE.md §6.8`).
 * Persists Turbo arming state, bounded policy config, deduplicated evaluation/dispatch ledger,
 * server-side Phase 8 -> Phase 9 soak-gate calculation, and hash-chained `audit_events`.
 */
export class TurboRepo {
  readonly #sqlite: Database.Database;
  readonly #auditRepo: AuditRepo;
  readonly #riskStateRepo: RiskStateRepo;
  readonly #clock: Clock;

  constructor(
    sqlite: Database.Database,
    auditRepo: AuditRepo,
    riskStateRepo: RiskStateRepo,
    clock: Clock,
  ) {
    this.#sqlite = sqlite;
    this.#auditRepo = auditRepo;
    this.#riskStateRepo = riskStateRepo;
    this.#clock = clock;
  }

  ensureDefaults(): PersistedTurboStateSnapshot {
    const existing = this.#sqlite
      .prepare('SELECT * FROM turbo_state WHERE id = ?')
      .get(TURBO_STATE_ID) as RawTurboStateRow | undefined;
    if (existing) {
      return mapStateRow(existing);
    }

    const activeStratRow = this.#sqlite
      .prepare(
        `SELECT s.id AS strategy_id, sv.version_number AS version_number,
                COALESCE(sv.strategy_hash, sv.params_hash) AS strategy_hash
         FROM strategies s
         LEFT JOIN strategy_versions sv ON sv.id = s.active_version_id
         WHERE s.is_archived = 0
         ORDER BY s.is_enabled DESC, s.is_default DESC, s.created_utc_ms ASC
         LIMIT 1`,
      )
      .get() as
      | { strategy_id: string; version_number: number | null; strategy_hash: string | null }
      | undefined;

    const pinnedStrategyId = activeStratRow?.strategy_id ?? BASELINE_STRATEGY_ID;
    const pinnedStrategyVersion = activeStratRow?.version_number ?? 1;
    const pinnedStrategyHash =
      activeStratRow?.strategy_hash && /^[0-9a-f]{64}$/.test(activeStratRow.strategy_hash)
        ? activeStratRow.strategy_hash
        : sha256Hex('smc-ict-baseline-v1');

    const defaultPolicy = TurboPolicyConfigSchema.parse({
      allowedSymbols: ['BTCUSDT'],
      allowedTimeframes: ['15m', '1h'],
      minGrade: 'A',
      pinnedStrategyId,
      pinnedStrategyVersion,
      pinnedStrategyHash,
      maxOrdersPerDay: 3,
      maxConsecutiveLosses: 2,
      cooldownMinutes: 30,
      maxRiskPerTradePct: 0.5,
      maxDailyLossPct: 2.0,
      executionTarget: 'testnet',
      armTtlMs: 14_400_000,
      soakGate: {
        soakDaysCompleted: 0,
        completedApprovalTrades: 0,
        unrecoveredUnknownOrders: 0,
        riskLimitBypasses: 0,
        auditChainFailures: 0,
        eStopInterruptionPassed: false,
        tiltAuditVerified: false,
        ownerAttestedAtUtc: null,
      },
      armingAttestation: {
        confirmationPhrase: null,
        attestedByOwner: false,
        attestedAtUtc: null,
      },
    });

    const policyHash = computeCanonicalTurboPolicyHash(defaultPolicy);
    const nowUtcMs = this.#clock.nowUtcMs();

    this.#sqlite
      .prepare(
        `INSERT OR IGNORE INTO turbo_state (
          id, status, disarm_reason, armed_at_utc_ms, expires_at_utc_ms, disarmed_at_utc_ms,
          policy_json, policy_hash, pinned_strategy_id, pinned_strategy_version, pinned_strategy_hash,
          daily_window_date_utc, orders_dispatched_today, last_order_at_by_symbol_json,
          last_dispatched_client_order_id, owner_attested_at_utc_ms, sequence, updated_utc_ms
        ) VALUES (?, 'DISARMED', NULL, NULL, NULL, NULL, ?, ?, ?, ?, ?, NULL, 0, '{}', NULL, NULL, 0, ?)`,
      )
      .run(
        TURBO_STATE_ID,
        JSON.stringify(defaultPolicy),
        policyHash,
        defaultPolicy.pinnedStrategyId,
        defaultPolicy.pinnedStrategyVersion,
        defaultPolicy.pinnedStrategyHash,
        nowUtcMs,
      );

    return this.getPersistedState();
  }

  getPersistedState(): PersistedTurboStateSnapshot {
    const row = this.#sqlite
      .prepare('SELECT * FROM turbo_state WHERE id = ?')
      .get(TURBO_STATE_ID) as RawTurboStateRow | undefined;
    if (!row) {
      return this.ensureDefaults();
    }
    return mapStateRow(row);
  }

  /**
   * Computes deterministic Phase 8 -> Phase 9 soak-gate progress strictly from persisted SQLite history.
   * Zero client-supplied soak counters are ever trusted.
   */
  computeSoakGateProgress(nowUtcMs = this.#clock.nowUtcMs()): TurboSoakGateProgress {
    const approvalStats = this.#sqlite
      .prepare(
        `SELECT
           COUNT(*) AS cnt,
           MIN(created_utc_ms) AS earliest_ms,
           MAX(updated_utc_ms) AS latest_ms
         FROM live_orders
         WHERE mode = 'APPROVAL'
           AND status IN ('FILLED', 'CLOSED')`,
      )
      .get() as {
      cnt: number;
      earliest_ms: number | null;
      latest_ms: number | null;
    };

    const unknownRow = this.#sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM live_orders WHERE status = 'UNKNOWN'")
      .get() as { cnt: number };

    const eStopRow = this.#sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM audit_events WHERE event_type = 'EmergencyStopEngaged'")
      .get() as { cnt: number };

    const tiltRow = this.#sqlite
      .prepare(
        "SELECT COUNT(*) AS cnt FROM audit_events WHERE event_type IN ('TiltLockEngaged', 'TiltOverrideUsed')",
      )
      .get() as { cnt: number };

    const stateRow = this.#sqlite
      .prepare('SELECT owner_attested_at_utc_ms FROM turbo_state WHERE id = ?')
      .get(TURBO_STATE_ID) as { owner_attested_at_utc_ms: number | null } | undefined;

    const auditVerification = this.#auditRepo.verifyHashChain();

    const completedApprovalTrades = Number(approvalStats?.cnt ?? 0);
    const earliestApprovalTradeUtcMs = approvalStats?.earliest_ms ?? null;
    const latestApprovalTradeUtcMs = approvalStats?.latest_ms ?? null;
    const soakDaysCompleted =
      earliestApprovalTradeUtcMs !== null && nowUtcMs >= earliestApprovalTradeUtcMs
        ? Number(((nowUtcMs - earliestApprovalTradeUtcMs) / MS_PER_DAY).toFixed(4))
        : 0;
    const unrecoveredUnknownOrders = Number(unknownRow?.cnt ?? 0);
    const riskLimitBypasses = 0;
    const auditChainFailures = auditVerification.valid ? 0 : 1;
    const eStopInterruptionPassed = Number(eStopRow?.cnt ?? 0) > 0;
    const tiltAuditVerified = Number(tiltRow?.cnt ?? 0) > 0;
    const ownerAttestedAtUtc = stateRow?.owner_attested_at_utc_ms ?? null;

    const unmetReasons: string[] = [];
    if (soakDaysCompleted < MIN_TURBO_SOAK_DAYS) {
      unmetReasons.push(`SOAK_DAYS_BELOW_${MIN_TURBO_SOAK_DAYS}`);
    }
    if (completedApprovalTrades < MIN_TURBO_SOAK_APPROVAL_TRADES) {
      unmetReasons.push(`APPROVAL_TRADES_BELOW_${MIN_TURBO_SOAK_APPROVAL_TRADES}`);
    }
    if (unrecoveredUnknownOrders > 0) {
      unmetReasons.push('UNRECOVERED_UNKNOWN_ORDERS');
    }
    if (auditChainFailures > 0) {
      unmetReasons.push('AUDIT_CHAIN_INTEGRITY_FAILED');
    }
    if (!eStopInterruptionPassed) {
      unmetReasons.push('ESTOP_INTERRUPTION_DRILL_UNVERIFIED');
    }
    if (!tiltAuditVerified) {
      unmetReasons.push('TILT_AUDIT_UNVERIFIED');
    }

    return TurboSoakGateProgressSchema.parse({
      soakDaysCompleted,
      minSoakDaysRequired: MIN_TURBO_SOAK_DAYS,
      completedApprovalTrades,
      minApprovalTradesRequired: MIN_TURBO_SOAK_APPROVAL_TRADES,
      earliestApprovalTradeUtcMs,
      latestApprovalTradeUtcMs,
      unrecoveredUnknownOrders,
      riskLimitBypasses,
      auditChainFailures,
      eStopInterruptionPassed,
      tiltAuditVerified,
      ownerAttestedAtUtc,
      eligible: unmetReasons.length === 0,
      unmetReasons,
    });
  }

  /**
   * Updates bounded Turbo Policy config and automatically disarms if currently `ARMED`
   * so policy edits can never take effect silently.
   */
  updatePolicy(input: {
    readonly policy: TurboPolicyConfig;
    readonly policyHash: string;
    readonly audit: TurboAuditMeta;
    readonly nowUtcMs?: number;
  }): {
    readonly snapshot: PersistedTurboStateSnapshot;
    readonly disarmedOnEdit: boolean;
  } {
    const validatedPolicy = TurboPolicyConfigSchema.parse(input.policy);
    const validatedHash = Sha256HexSchema.parse(input.policyHash);
    const nowUtcMs = input.nowUtcMs ?? this.#clock.nowUtcMs();
    let disarmedOnEdit = false;

    const txn = this.#sqlite.transaction(() => {
      const current = this.getPersistedState();
      const wasArmed = current.state.status === 'ARMED';
      disarmedOnEdit = wasArmed;
      const nextStatus = wasArmed ? 'DISARMED' : current.state.status;
      const nextDisarmReason = wasArmed ? 'MANUAL_DISARM' : current.state.disarmReason;
      const nextDisarmedAt = wasArmed ? nowUtcMs : current.state.disarmedAtUtc;
      const nextSeq = wasArmed ? current.state.sequence + 1 : current.state.sequence;

      this.#sqlite
        .prepare(
          `UPDATE turbo_state
           SET status = ?,
               disarm_reason = ?,
               disarmed_at_utc_ms = ?,
               policy_json = ?,
               policy_hash = ?,
               pinned_strategy_id = ?,
               pinned_strategy_version = ?,
               pinned_strategy_hash = ?,
               sequence = ?,
               updated_utc_ms = ?
           WHERE id = ?`,
        )
        .run(
          nextStatus,
          nextDisarmReason,
          nextDisarmedAt,
          JSON.stringify(validatedPolicy),
          validatedHash,
          validatedPolicy.pinnedStrategyId,
          validatedPolicy.pinnedStrategyVersion,
          validatedPolicy.pinnedStrategyHash,
          nextSeq,
          nowUtcMs,
          TURBO_STATE_ID,
        );

      if (wasArmed) {
        this.#auditRepo.appendInCurrentTransaction({
          eventType: 'TurboDisarmed',
          occurredUtcMs: nowUtcMs,
          source: input.audit.source,
          correlationId: input.audit.correlationId ?? null,
          payload: {
            reason: 'MANUAL_DISARM',
            detail: 'Automatically disarmed due to Turbo policy update',
            previousPolicyHash: current.policyHash,
            newPolicyHash: validatedHash,
          },
        });
      }

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'TurboPolicyUpdated',
        occurredUtcMs: nowUtcMs,
        source: input.audit.source,
        correlationId: input.audit.correlationId ?? null,
        payload: {
          previousPolicyHash: current.policyHash,
          newPolicyHash: validatedHash,
          executionTarget: validatedPolicy.executionTarget,
          allowedSymbols: validatedPolicy.allowedSymbols,
          allowedTimeframes: validatedPolicy.allowedTimeframes,
          minGrade: validatedPolicy.minGrade,
          pinnedStrategyId: validatedPolicy.pinnedStrategyId,
          pinnedStrategyVersion: validatedPolicy.pinnedStrategyVersion,
          pinnedStrategyHash: validatedPolicy.pinnedStrategyHash,
          maxOrdersPerDay: validatedPolicy.maxOrdersPerDay,
          maxConsecutiveLosses: validatedPolicy.maxConsecutiveLosses,
          maxRiskPerTradePct: validatedPolicy.maxRiskPerTradePct,
          maxDailyLossPct: validatedPolicy.maxDailyLossPct,
          disarmedOnEdit,
        },
      });
    });

    txn.immediate();
    return {
      snapshot: this.getPersistedState(),
      disarmedOnEdit,
    };
  }

  recordArmAttemptRejected(input: {
    readonly reasonCode: string;
    readonly message: string;
    readonly policyHash: string;
    readonly pinnedStrategyHash: string;
    readonly audit: TurboAuditMeta;
    readonly nowUtcMs?: number;
  }): void {
    const nowUtcMs = input.nowUtcMs ?? this.#clock.nowUtcMs();
    const txn = this.#sqlite.transaction(() => {
      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'TurboArmRequested',
        occurredUtcMs: nowUtcMs,
        source: input.audit.source,
        correlationId: input.audit.correlationId ?? null,
        payload: {
          policyHash: input.policyHash,
          pinnedStrategyHash: input.pinnedStrategyHash,
        },
      });
      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'TurboArmRejected',
        occurredUtcMs: nowUtcMs,
        source: input.audit.source,
        correlationId: input.audit.correlationId ?? null,
        payload: {
          reasonCode: input.reasonCode,
          message: input.message,
          policyHash: input.policyHash,
          pinnedStrategyHash: input.pinnedStrategyHash,
        },
      });
    });
    txn.immediate();
  }

  commitArmSuccess(input: {
    readonly nextState: TurboArmingState;
    readonly policy: TurboPolicyConfig;
    readonly policyHash: string;
    readonly ownerAttestedAtUtc: number;
    readonly audit: TurboAuditMeta;
  }): PersistedTurboStateSnapshot {
    const validatedState = TurboArmingStateSchema.parse(input.nextState);
    const validatedPolicy = TurboPolicyConfigSchema.parse(input.policy);
    const validatedHash = Sha256HexSchema.parse(input.policyHash);
    const nowUtcMs = validatedState.armedAtUtc ?? this.#clock.nowUtcMs();

    const txn = this.#sqlite.transaction(() => {
      this.#sqlite
        .prepare(
          `UPDATE turbo_state
           SET status = 'ARMED',
               disarm_reason = NULL,
               armed_at_utc_ms = ?,
               expires_at_utc_ms = ?,
               disarmed_at_utc_ms = NULL,
               policy_json = ?,
               policy_hash = ?,
               pinned_strategy_id = ?,
               pinned_strategy_version = ?,
               pinned_strategy_hash = ?,
               daily_window_date_utc = ?,
               orders_dispatched_today = ?,
               last_order_at_by_symbol_json = ?,
               last_dispatched_client_order_id = ?,
               owner_attested_at_utc_ms = ?,
               sequence = ?,
               updated_utc_ms = ?
           WHERE id = ?`,
        )
        .run(
          validatedState.armedAtUtc,
          validatedState.expiresAtUtc,
          JSON.stringify(validatedPolicy),
          validatedHash,
          validatedPolicy.pinnedStrategyId,
          validatedPolicy.pinnedStrategyVersion,
          validatedPolicy.pinnedStrategyHash,
          validatedState.dailyWindowDateUtc,
          validatedState.ordersDispatchedToday,
          JSON.stringify(validatedState.lastOrderAtUtcBySymbol),
          validatedState.lastDispatchedClientOrderId,
          input.ownerAttestedAtUtc,
          validatedState.sequence,
          nowUtcMs,
          TURBO_STATE_ID,
        );

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'TurboArmRequested',
        occurredUtcMs: nowUtcMs,
        source: input.audit.source,
        correlationId: input.audit.correlationId ?? null,
        payload: {
          policyHash: validatedHash,
          pinnedStrategyHash: validatedPolicy.pinnedStrategyHash,
        },
      });

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'TurboArmed',
        occurredUtcMs: nowUtcMs,
        source: input.audit.source,
        correlationId: input.audit.correlationId ?? null,
        payload: {
          policyHash: validatedHash,
          executionTarget: validatedPolicy.executionTarget,
          pinnedStrategyId: validatedPolicy.pinnedStrategyId,
          pinnedStrategyVersion: validatedPolicy.pinnedStrategyVersion,
          pinnedStrategyHash: validatedPolicy.pinnedStrategyHash,
          armedAtUtc: validatedState.armedAtUtc,
          expiresAtUtc: validatedState.expiresAtUtc,
          sequence: validatedState.sequence,
        },
      });
    });

    txn.immediate();
    return this.getPersistedState();
  }

  commitManualDisarm(input: {
    readonly nextState: TurboArmingState;
    readonly reason: string;
    readonly audit: TurboAuditMeta;
  }): PersistedTurboStateSnapshot {
    const validatedState = TurboArmingStateSchema.parse(input.nextState);
    const nowUtcMs = validatedState.disarmedAtUtc ?? this.#clock.nowUtcMs();

    const txn = this.#sqlite.transaction(() => {
      this.#sqlite
        .prepare(
          `UPDATE turbo_state
           SET status = 'DISARMED',
               disarm_reason = 'MANUAL_DISARM',
               disarmed_at_utc_ms = ?,
               sequence = ?,
               updated_utc_ms = ?
           WHERE id = ?`,
        )
        .run(nowUtcMs, validatedState.sequence, nowUtcMs, TURBO_STATE_ID);

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'TurboDisarmed',
        occurredUtcMs: nowUtcMs,
        source: input.audit.source,
        correlationId: input.audit.correlationId ?? null,
        payload: {
          reason: 'MANUAL_DISARM',
          detail: input.reason,
          sequence: validatedState.sequence,
        },
      });
    });

    txn.immediate();
    return this.getPersistedState();
  }

  commitAutoDisarm(input: {
    readonly disarmReason: TurboDisarmReason;
    readonly detail: string;
    readonly audit: TurboAuditMeta;
    readonly nowUtcMs?: number;
  }): { readonly snapshot: PersistedTurboStateSnapshot; readonly transitioned: boolean } {
    const validatedReason = TurboDisarmReasonSchema.parse(input.disarmReason);
    const nowUtcMs = input.nowUtcMs ?? this.#clock.nowUtcMs();
    let transitioned = false;

    const txn = this.#sqlite.transaction(() => {
      const current = this.getPersistedState();
      if (current.state.status !== 'ARMED') {
        return;
      }
      transitioned = true;
      const nextSeq = current.state.sequence + 1;

      this.#sqlite
        .prepare(
          `UPDATE turbo_state
           SET status = 'AUTO_DISARMED',
               disarm_reason = ?,
               disarmed_at_utc_ms = ?,
               sequence = ?,
               updated_utc_ms = ?
           WHERE id = ?`,
        )
        .run(validatedReason, nowUtcMs, nextSeq, nowUtcMs, TURBO_STATE_ID);

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'TurboAutoDisarmed',
        occurredUtcMs: nowUtcMs,
        source: input.audit.source,
        correlationId: input.audit.correlationId ?? null,
        payload: {
          disarmReason: validatedReason,
          detail: input.detail,
          policyHash: current.policyHash,
          pinnedStrategyId: current.policy.pinnedStrategyId,
          pinnedStrategyHash: current.policy.pinnedStrategyHash,
          sequence: nextSeq,
        },
      });
    });

    txn.immediate();
    return {
      snapshot: this.getPersistedState(),
      transitioned,
    };
  }

  getEvaluationByCandleDedup(input: {
    readonly symbol: string;
    readonly timeframe: Timeframe;
    readonly candleCloseTimeUtc: number;
    readonly strategyHash: string;
  }): TurboEvaluationRecord | null {
    const dedupKey = buildTurboCandleDedupKey(input);
    const row = this.#sqlite
      .prepare('SELECT * FROM turbo_evaluations WHERE dedup_key = ?')
      .get(dedupKey) as RawTurboEvaluationRow | undefined;
    return row ? mapEvaluationRow(row) : null;
  }

  getEvaluationByIdempotencyKey(idempotencyKey: ClientOrderId): TurboEvaluationRecord | null {
    const row = this.#sqlite
      .prepare('SELECT * FROM turbo_evaluations WHERE idempotency_key = ?')
      .get(idempotencyKey) as RawTurboEvaluationRow | undefined;
    return row ? mapEvaluationRow(row) : null;
  }

  getEvaluationById(id: string): TurboEvaluationRecord {
    const row = this.#sqlite.prepare('SELECT * FROM turbo_evaluations WHERE id = ?').get(id) as
      RawTurboEvaluationRow | undefined;
    if (!row) {
      throw new TurboRepoError('NOT_FOUND', `Turbo evaluation '${id}' not found.`);
    }
    return mapEvaluationRow(row);
  }

  /**
   * Atomically persists the deduplicated `turbo_evaluations` record, inserts the write-ahead
   * `SUBMITTING` row in `live_orders` (`mode = 'TURBO'`, `approval_request_id = NULL`),
   * updates `turbo_state` counters/cooldown, increments `risk_state` daily trades, and appends
   * `TurboDispatchAttempted` + `OrderRequested` to `audit_events` BEFORE broker HTTP dispatch.
   */
  commitTurboWriteAheadDispatch(input: CommitTurboWriteAheadDispatchInput): {
    readonly evaluation: TurboEvaluationRecord;
    readonly snapshot: PersistedTurboStateSnapshot;
  } {
    const validKey = ClientOrderIdSchema.parse(input.idempotencyKey);
    const symbolUpper = input.symbol.trim().toUpperCase();
    const dedupKey = buildTurboCandleDedupKey({
      symbol: symbolUpper,
      timeframe: input.timeframe,
      candleCloseTimeUtc: input.candleCloseTimeUtc,
      strategyHash: input.strategyHash,
    });
    const nextState = TurboArmingStateSchema.parse(input.nextArmingState);

    const txn = this.#sqlite.transaction(() => {
      try {
        this.#sqlite
          .prepare(
            `INSERT INTO live_orders (
              id, account_id, approval_request_id, client_order_id, broker_order_id,
              execution_target, provider, strategy_id, symbol, side, order_type,
              qty, entry_price, sl_price, tp_price, filled_qty, avg_fill_price,
              payload_hash, mode, status, reject_reason, reconciliation_note,
              created_utc_ms, updated_utc_ms
            ) VALUES (?, ?, NULL, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '0', NULL, ?, 'TURBO', 'SUBMITTING', NULL, NULL, ?, ?)`,
          )
          .run(
            input.orderId,
            input.accountId,
            validKey,
            input.executionTarget,
            input.provider,
            input.strategyId,
            symbolUpper,
            input.side,
            input.orderType,
            input.qty,
            input.entryPrice,
            input.stopLoss,
            input.takeProfit,
            input.policyHash,
            input.evaluatedAtUtc,
            input.evaluatedAtUtc,
          );

        this.#sqlite
          .prepare(
            `INSERT INTO turbo_evaluations (
              id, idempotency_key, dedup_key, signal_id, symbol, timeframe,
              candle_close_time_utc_ms, strategy_id, strategy_version, strategy_hash,
              policy_hash, execution_target, verdict, outcome, disarm_reason,
              block_reasons_json, risk_vetoes_json, live_order_id, broker_order_id,
              detail, evaluated_at_utc_ms, created_utc_ms
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ALLOW_AUTO_DISPATCH', 'DISPATCHED', NULL, '[]', '[]', ?, NULL, ?, ?, ?)`,
          )
          .run(
            input.evaluationId,
            validKey,
            dedupKey,
            input.signalId,
            symbolUpper,
            input.timeframe,
            input.candleCloseTimeUtc,
            input.strategyId,
            input.strategyVersion,
            input.strategyHash,
            input.policyHash,
            input.executionTarget,
            input.orderId,
            input.detail ?? 'Write-ahead Turbo autonomous dispatch',
            input.evaluatedAtUtc,
            input.evaluatedAtUtc,
          );
      } catch (err) {
        if (isSqliteUniqueConstraintError(err)) {
          throw new TurboRepoError(
            'CONFLICT',
            `Duplicate Turbo dispatch prevented for key '${validKey}' or candle '${dedupKey}'.`,
          );
        }
        throw err;
      }

      this.#sqlite
        .prepare(
          `UPDATE turbo_state
           SET daily_window_date_utc = ?,
               orders_dispatched_today = ?,
               last_order_at_by_symbol_json = ?,
               last_dispatched_client_order_id = ?,
               sequence = ?,
               updated_utc_ms = ?
           WHERE id = ?`,
        )
        .run(
          nextState.dailyWindowDateUtc,
          nextState.ordersDispatchedToday,
          JSON.stringify(nextState.lastOrderAtUtcBySymbol),
          nextState.lastDispatchedClientOrderId,
          nextState.sequence,
          input.evaluatedAtUtc,
          TURBO_STATE_ID,
        );

      this.#riskStateRepo.incrementDailyTradeCount('LIVE', input.evaluatedAtUtc);

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'TurboDispatchAttempted',
        occurredUtcMs: input.evaluatedAtUtc,
        source: input.audit.source,
        correlationId: input.audit.correlationId ?? validKey,
        payload: {
          evaluationId: input.evaluationId,
          orderId: input.orderId,
          clientOrderId: validKey,
          dedupKey,
          signalId: input.signalId,
          symbol: symbolUpper,
          timeframe: input.timeframe,
          candleCloseTimeUtc: input.candleCloseTimeUtc,
          strategyId: input.strategyId,
          strategyVersion: input.strategyVersion,
          strategyHash: input.strategyHash,
          policyHash: input.policyHash,
          executionTarget: input.executionTarget,
        },
      });

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'OrderRequested',
        occurredUtcMs: input.evaluatedAtUtc,
        source: input.audit.source,
        correlationId: input.audit.correlationId ?? validKey,
        payload: {
          orderId: input.orderId,
          ticketId: null,
          mode: 'TURBO',
          clientOrderId: validKey,
          executionTarget: input.executionTarget,
          provider: input.provider,
          symbol: symbolUpper,
          side: input.side,
          orderType: input.orderType,
          qty: input.qty,
          entryPrice: input.entryPrice,
          payloadHash: input.policyHash,
        },
      });
    });

    txn.immediate();
    return {
      evaluation: this.getEvaluationById(input.evaluationId),
      snapshot: this.getPersistedState(),
    };
  }

  updateEvaluationOutcome(
    evaluationId: string,
    update: {
      readonly outcome: TurboEvaluationOutcome;
      readonly brokerOrderId?: string | null;
      readonly detail?: string | null;
    },
  ): TurboEvaluationRecord {
    const outcome = TurboEvaluationOutcomeSchema.parse(update.outcome);
    this.#sqlite
      .prepare(
        `UPDATE turbo_evaluations
         SET outcome = ?,
             broker_order_id = COALESCE(?, broker_order_id),
             detail = COALESCE(?, detail)
         WHERE id = ?`,
      )
      .run(outcome, update.brokerOrderId ?? null, update.detail ?? null, evaluationId);
    return this.getEvaluationById(evaluationId);
  }

  /**
   * Records a blocked or auto-disarming Turbo evaluation and persists `AUTO_DISARMED` + `audit_events`
   * atomically when `autoDisarm === true`. Ignores duplicate candle ledger inserts cleanly.
   */
  recordBlockedEvaluation(input: RecordBlockedTurboEvaluationInput): {
    readonly evaluation: TurboEvaluationRecord | null;
    readonly snapshot: PersistedTurboStateSnapshot;
    readonly inserted: boolean;
  } {
    const evalId = input.evaluationId ?? ulid(input.evaluatedAtUtc);
    const validKey = ClientOrderIdSchema.parse(input.idempotencyKey);
    const symbolUpper = input.symbol.trim().toUpperCase();
    const dedupKey = buildTurboCandleDedupKey({
      symbol: symbolUpper,
      timeframe: input.timeframe,
      candleCloseTimeUtc: input.candleCloseTimeUtc,
      strategyHash: input.strategyHash,
    });
    const outcome: TurboEvaluationOutcome = input.autoDisarm ? 'AUTO_DISARMED' : 'BLOCKED';
    let inserted = false;

    const txn = this.#sqlite.transaction(() => {
      const existing = this.#sqlite
        .prepare('SELECT id FROM turbo_evaluations WHERE dedup_key = ? OR idempotency_key = ?')
        .get(dedupKey, validKey) as { id: string } | undefined;

      if (!existing) {
        this.#sqlite
          .prepare(
            `INSERT INTO turbo_evaluations (
              id, idempotency_key, dedup_key, signal_id, symbol, timeframe,
              candle_close_time_utc_ms, strategy_id, strategy_version, strategy_hash,
              policy_hash, execution_target, verdict, outcome, disarm_reason,
              block_reasons_json, risk_vetoes_json, live_order_id, broker_order_id,
              detail, evaluated_at_utc_ms, created_utc_ms
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'BLOCK', ?, ?, ?, ?, NULL, NULL, ?, ?, ?)`,
          )
          .run(
            evalId,
            validKey,
            dedupKey,
            input.signalId,
            symbolUpper,
            input.timeframe,
            input.candleCloseTimeUtc,
            input.strategyId,
            input.strategyVersion,
            input.strategyHash,
            input.policyHash,
            input.executionTarget,
            outcome,
            input.disarmReason,
            JSON.stringify(input.blockReasons),
            JSON.stringify(input.riskVetoes),
            input.detail ?? null,
            input.evaluatedAtUtc,
            input.evaluatedAtUtc,
          );
        inserted = true;

        this.#auditRepo.appendInCurrentTransaction({
          eventType: 'TurboEvaluationBlocked',
          occurredUtcMs: input.evaluatedAtUtc,
          source: input.audit.source,
          correlationId: input.audit.correlationId ?? validKey,
          payload: {
            evaluationId: evalId,
            dedupKey,
            symbol: symbolUpper,
            timeframe: input.timeframe,
            candleCloseTimeUtc: input.candleCloseTimeUtc,
            blockReasons: input.blockReasons,
            riskVetoes: input.riskVetoes,
            disarmReason: input.disarmReason,
          },
        });
      }

      if (input.autoDisarm && input.disarmReason) {
        const current = this.getPersistedState();
        if (current.state.status === 'ARMED') {
          const nextSeq = input.nextArmingState?.sequence ?? current.state.sequence + 1;
          this.#sqlite
            .prepare(
              `UPDATE turbo_state
               SET status = 'AUTO_DISARMED',
                   disarm_reason = ?,
                   disarmed_at_utc_ms = ?,
                   sequence = ?,
                   updated_utc_ms = ?
               WHERE id = ?`,
            )
            .run(
              input.disarmReason,
              input.evaluatedAtUtc,
              nextSeq,
              input.evaluatedAtUtc,
              TURBO_STATE_ID,
            );

          this.#auditRepo.appendInCurrentTransaction({
            eventType: 'TurboAutoDisarmed',
            occurredUtcMs: input.evaluatedAtUtc,
            source: input.audit.source,
            correlationId: input.audit.correlationId ?? validKey,
            payload: {
              disarmReason: input.disarmReason,
              detail: input.detail ?? 'Auto-disarmed during Turbo closed-candle evaluation',
              blockReasons: input.blockReasons,
              riskVetoes: input.riskVetoes,
              sequence: nextSeq,
            },
          });
        }
      }
    });

    txn.immediate();
    return {
      evaluation: inserted
        ? this.getEvaluationById(evalId)
        : this.getEvaluationByCandleDedup({
            symbol: symbolUpper,
            timeframe: input.timeframe,
            candleCloseTimeUtc: input.candleCloseTimeUtc,
            strategyHash: input.strategyHash,
          }),
      snapshot: this.getPersistedState(),
      inserted,
    };
  }

  listEvaluations(options: ListTurboEvaluationsOptions = {}): ListTurboEvaluationsResult {
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (options.outcome) {
      conditions.push('outcome = ?');
      params.push(options.outcome);
    }
    if (options.symbol) {
      conditions.push('symbol = ?');
      params.push(options.symbol.trim().toUpperCase());
    }
    if (options.cursor) {
      const decoded = decodeCursor(options.cursor);
      if (decoded) {
        conditions.push('(evaluated_at_utc_ms < ? OR (evaluated_at_utc_ms = ? AND id < ?))');
        params.push(decoded.t, decoded.t, decoded.id);
      }
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.#sqlite
      .prepare(
        `SELECT * FROM turbo_evaluations
         ${whereClause}
         ORDER BY evaluated_at_utc_ms DESC, id DESC
         LIMIT ?`,
      )
      .all(...params, limit + 1) as RawTurboEvaluationRow[];

    const hasMore = rows.length > limit;
    const sliced = hasMore ? rows.slice(0, limit) : rows;
    const last = sliced[sliced.length - 1];
    return {
      items: sliced.map(mapEvaluationRow),
      nextCursor: hasMore && last ? encodeCursor(last.evaluated_at_utc_ms, last.id) : null,
    };
  }
}
