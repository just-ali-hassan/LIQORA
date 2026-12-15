import { ulid } from 'ulid';
import { SMC_ICT_BASELINE_RULE_AST, computeStrategyHash } from '@liqora/analysis-engine';
import {
  ArmTurboRequestSchema,
  DisarmTurboRequestSchema,
  FEATURE_FLAGS,
  PatchTurboPolicyRequestSchema,
  TurboPolicyConfigSchema,
  TurboStatusResponseSchema,
  UpdateTurboPolicyRequestSchema,
  type Candle,
  type ClientOrderId,
  type Clock,
  type DataProvenance,
  type ErrorCode,
  type ExecutionFill,
  type ExecutionOrder,
  type RiskOrderIntent,
  type SignalRecord,
  type Timeframe,
  type TurboActiveStrategySnapshot,
  type TurboDisarmReason,
  type TurboEvaluationRecord,
  type TurboEvaluationVerdict,
  type TurboMarketProvenance,
  type TurboPolicyConfig,
  type TurboSignalContext,
  type TurboStatusResponse,
} from '@liqora/contracts';
import { BrokerAdapterError } from '@liqora/execution/live';
import type { HybridMarketDataRouter } from '@liqora/market-data';
import {
  armTurboPolicy,
  computeTurboPolicyHash,
  deriveDeterministicTurboClientOrderId,
  disarmTurboPolicy,
  evaluateTurboPolicy,
  recordTurboDispatch,
} from '@liqora/risk-engine';
import { TurboRepoError, type StorageRuntime, type TurboAuditMeta } from '@liqora/storage';
import type { BackendConfig } from '../config.js';
import type { WsHub } from '../ws/hub.js';
import type { LiqoraEventBus } from './event-bus.js';
import type { ExecutionService } from './execution-service.js';
import { ExecutionServiceError } from './execution-service.js';

export class TurboServiceError extends Error {
  readonly code: ErrorCode;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'TurboServiceError';
    this.code = code;
    this.details = details;
  }
}

export interface TurboServiceOptions {
  readonly allowMockForTestnet?: boolean;
}

export interface TurboServiceDeps {
  readonly config: BackendConfig;
  readonly clock: Clock;
  readonly storage: StorageRuntime;
  readonly marketAdapter: HybridMarketDataRouter;
  readonly eventBus: LiqoraEventBus;
  readonly wsHub: WsHub;
  readonly executionService: ExecutionService;
  readonly options?: TurboServiceOptions;
}

export interface TurboClosedCandleInput {
  readonly symbol: string;
  readonly tf: Timeframe;
  readonly candle: Candle;
  readonly provenance: DataProvenance;
  readonly activeSignal: SignalRecord | null;
}

export type TurboClosedCandleResult =
  | {
      readonly status: 'SKIPPED';
      readonly reason: string;
      readonly evaluation?: TurboEvaluationRecord;
    }
  | {
      readonly status: 'BLOCKED' | 'AUTO_DISARMED';
      readonly verdict: TurboEvaluationVerdict;
      readonly evaluation: TurboEvaluationRecord | null;
      readonly disarmReason: TurboDisarmReason | null;
    }
  | {
      readonly status: 'DISPATCHED' | 'BROKER_REJECTED' | 'BROKER_UNKNOWN';
      readonly verdict: TurboEvaluationVerdict;
      readonly evaluation: TurboEvaluationRecord;
      readonly order: ExecutionOrder;
      readonly fills: readonly ExecutionFill[];
    };

function mapArmErrorToDomainCode(reasonCode: string): {
  code: ErrorCode;
  details?: Record<string, unknown>;
} {
  switch (reasonCode) {
    case 'CONFIRMATION_REQUIRED':
      return { code: 'CONFIRMATION_REQUIRED' };
    case 'VALIDATION_ERROR':
      return { code: 'VALIDATION_ERROR' };
    case 'LIVE_LOCKED':
      return { code: 'LIVE_LOCKED' };
    case 'E_STOP_ACTIVE':
      return { code: 'EMERGENCY_STOP_ACTIVE' };
    case 'UNKNOWN_ORDER_LOCK':
      return { code: 'UNKNOWN_ORDER_LOCK' };
    case 'CONSECUTIVE_LOSS_BREAKER':
      return { code: 'TILT_LOCKED', details: { reasonCode } };
    case 'STRATEGY_HASH_DRIFT':
      return { code: 'PAYLOAD_MISMATCH', details: { reasonCode } };
    case 'SOAK_GATE_UNMET':
    case 'DAILY_LOSS_CAP':
    case 'DAILY_ORDER_CAP':
    default:
      return { code: 'RISK_REJECTED', details: { reasonCode } };
  }
}

export class TurboService {
  readonly #deps: TurboServiceDeps;
  readonly #unsubBus: () => void;

  constructor(deps: TurboServiceDeps) {
    this.#deps = deps;
    this.#syncInitialUncustomizedPolicy();
    this.#unsubBus = this.#registerReactiveSafetyHooks();
  }

  dispose(): void {
    this.#unsubBus();
  }

  #syncInitialUncustomizedPolicy(): void {
    const persisted = this.#deps.storage.repos.turbo.getPersistedState();
    const active = this.resolveActiveStrategySnapshot();
    if (
      active &&
      persisted.state.sequence === 0 &&
      persisted.state.status === 'DISARMED' &&
      persisted.state.armedAtUtc === null &&
      persisted.state.disarmedAtUtc === null &&
      persisted.policy.pinnedStrategyId === active.strategyId &&
      persisted.policy.pinnedStrategyVersion === active.strategyVersion &&
      persisted.policy.pinnedStrategyHash !== active.strategyHash
    ) {
      const normalizedPolicy = TurboPolicyConfigSchema.parse({
        ...persisted.policy,
        pinnedStrategyHash: active.strategyHash,
      });
      const policyHash = computeTurboPolicyHash(normalizedPolicy);
      this.#deps.storage.repos.turbo.updatePolicy({
        policy: normalizedPolicy,
        policyHash,
        audit: { source: 'turbo:boot-sync' },
      });
    }
  }

  #registerReactiveSafetyHooks(): () => void {
    return this.#deps.eventBus.onSync((event) => {
      const persisted = this.#deps.storage.repos.turbo.getPersistedState();
      if (persisted.state.status !== 'ARMED') {
        return;
      }

      if (event.type === 'EmergencyStopEngaged') {
        const reason =
          typeof event.payload['reason'] === 'string'
            ? event.payload['reason']
            : 'Emergency Stop engaged';
        this.autoDisarm('E_STOP_ACTIVE', `Emergency Stop engaged: ${reason}`, {
          source: event.source,
          correlationId: event.correlationId,
        });
        return;
      }

      if (event.type === 'OrderStateUnknown') {
        const clientOrderId =
          typeof event.payload['clientOrderId'] === 'string'
            ? event.payload['clientOrderId']
            : 'unknown';
        this.autoDisarm(
          'UNKNOWN_ORDER_LOCK',
          `Unresolved UNKNOWN broker order (${clientOrderId}) triggered auto-disarm.`,
          {
            source: event.source,
            correlationId: event.correlationId,
          },
        );
        return;
      }

      if (event.type === 'TiltLockEngaged') {
        const scope = event.payload['scope'];
        if (scope === undefined || scope === 'LIVE') {
          this.autoDisarm('CONSECUTIVE_LOSS_BREAKER', 'Tilt / consecutive loss breaker engaged.', {
            source: event.source,
            correlationId: event.correlationId,
          });
        }
        return;
      }

      if (event.type === 'PositionClosed') {
        this.#checkArmedInvariants({
          source: event.source,
          correlationId: event.correlationId,
        });
        return;
      }

      if (event.type === 'FeedHealthChanged') {
        const symbol =
          typeof event.payload['symbol'] === 'string'
            ? event.payload['symbol'].trim().toUpperCase()
            : null;
        const prov = event.payload['provenance'] as { feedState?: unknown } | undefined;
        const allowedSet = new Set(
          persisted.policy.allowedSymbols.map((s) => s.trim().toUpperCase()),
        );
        if (
          prov &&
          typeof prov.feedState === 'string' &&
          prov.feedState !== 'HEALTHY' &&
          (symbol === null || allowedSet.has(symbol))
        ) {
          this.autoDisarm(
            'FEED_DEGRADED',
            `Market feed degraded (${prov.feedState}${symbol ? ` on ${symbol}` : ''}).`,
            {
              source: event.source,
              correlationId: event.correlationId,
            },
          );
        }
        return;
      }

      if (
        event.type === 'StrategyVersionCreated' ||
        event.type === 'StrategyActivated' ||
        event.type === 'StrategyDeactivated' ||
        event.type === 'StrategyArchived' ||
        event.type === 'StrategyUpdated'
      ) {
        const active = this.resolveActiveStrategySnapshot();
        const drifted =
          !active ||
          !active.isEnabled ||
          active.strategyId !== persisted.policy.pinnedStrategyId ||
          active.strategyVersion !== persisted.policy.pinnedStrategyVersion ||
          active.strategyHash !== persisted.policy.pinnedStrategyHash ||
          (event.type === 'StrategyVersionCreated' &&
            event.payload['strategyId'] === persisted.policy.pinnedStrategyId);

        if (drifted) {
          this.autoDisarm(
            'STRATEGY_HASH_DRIFT',
            `Active strategy changed or deactivated (${event.type}); pinned strategy hash drift detected.`,
            {
              source: event.source,
              correlationId: event.correlationId,
            },
          );
        }
      }
    });
  }

  resolveActiveStrategySnapshot(): TurboActiveStrategySnapshot | null {
    const active = this.#deps.storage.repos.strategies.getActiveStrategy();
    if (!active || !active.activeVersion) {
      return null;
    }

    const strategyHash =
      active.isDefault && active.activeVersion.ruleAst['kind'] !== 'strategy_rule_ast'
        ? computeStrategyHash(active.activeVersion.params, SMC_ICT_BASELINE_RULE_AST)
        : (active.activeVersion.strategyHash ?? active.activeVersion.paramsHash);

    return {
      strategyId: active.id,
      strategyVersion: active.activeVersion.versionNumber,
      strategyHash,
      isEnabled: active.isEnabled,
    };
  }

  #checkArmedInvariants(audit: TurboAuditMeta): void {
    const persisted = this.#deps.storage.repos.turbo.getPersistedState();
    if (persisted.state.status !== 'ARMED') {
      return;
    }

    const nowUtcMs = this.#deps.clock.nowUtcMs();
    const riskState = this.#deps.storage.repos.riskState.get('LIVE');

    if (riskState.emergencyStopEngaged) {
      this.autoDisarm('E_STOP_ACTIVE', 'Emergency Stop is engaged.', audit);
      return;
    }

    if (this.#deps.storage.repos.live.hasUnknownOrders(persisted.policy.executionTarget)) {
      this.autoDisarm('UNKNOWN_ORDER_LOCK', 'Unresolved UNKNOWN broker order active.', audit);
      return;
    }

    if (persisted.state.expiresAtUtc !== null && nowUtcMs >= persisted.state.expiresAtUtc) {
      this.autoDisarm('TTL_EXPIRED', 'Turbo arming TTL expired.', audit);
      return;
    }

    const active = this.resolveActiveStrategySnapshot();
    if (
      !active ||
      !active.isEnabled ||
      active.strategyId !== persisted.policy.pinnedStrategyId ||
      active.strategyVersion !== persisted.policy.pinnedStrategyVersion ||
      active.strategyHash !== persisted.policy.pinnedStrategyHash
    ) {
      this.autoDisarm(
        'STRATEGY_HASH_DRIFT',
        'Active strategy drifted from pinned Turbo strategy.',
        audit,
      );
      return;
    }

    if (
      riskState.tiltLocked ||
      riskState.consecutiveLosses >= persisted.policy.maxConsecutiveLosses
    ) {
      this.autoDisarm(
        'CONSECUTIVE_LOSS_BREAKER',
        'Consecutive loss breaker / Tilt lock active.',
        audit,
      );
      return;
    }

    if (riskState.dailyLossPct >= persisted.policy.maxDailyLossPct) {
      this.autoDisarm('DAILY_LOSS_CAP', 'Daily loss cap reached.', audit);
      return;
    }

    for (const sym of persisted.policy.allowedSymbols) {
      const prov = this.#deps.marketAdapter.getProvenance(sym.trim().toUpperCase());
      if (prov.feedState !== 'HEALTHY') {
        this.autoDisarm('FEED_DEGRADED', `Feed degraded (${prov.feedState}) on ${sym}.`, audit);
        return;
      }
    }
  }

  onFeedsUpdated(feeds: Readonly<Record<string, DataProvenance>>): void {
    const persisted = this.#deps.storage.repos.turbo.getPersistedState();
    if (persisted.state.status !== 'ARMED') {
      return;
    }
    for (const sym of persisted.policy.allowedSymbols) {
      const prov = feeds[sym.trim().toUpperCase()];
      if (prov && prov.feedState !== 'HEALTHY') {
        this.autoDisarm(
          'FEED_DEGRADED',
          `Market feed degraded (${prov.feedState}) on ${sym.trim().toUpperCase()}.`,
          { source: 'turbo:feed-monitor' },
        );
        return;
      }
    }
  }

  #broadcastTurboDelta(kind: string, extra: Record<string, unknown> = {}): TurboStatusResponse {
    const status = this.getStatus({ skipReactiveCheck: true });
    this.#deps.wsHub.broadcastDelta('turbo', {
      kind,
      state: status.state,
      policyHash: status.policyHash,
      soakGate: status.soakGate,
      ...extra,
    });
    return status;
  }

  autoDisarm(disarmReason: TurboDisarmReason, detail: string, audit: TurboAuditMeta): boolean {
    const res = this.#deps.storage.repos.turbo.commitAutoDisarm({
      disarmReason,
      detail,
      audit,
      nowUtcMs: this.#deps.clock.nowUtcMs(),
    });
    if (res.transitioned) {
      this.#broadcastTurboDelta('TURBO_AUTO_DISARMED', {
        disarmReason,
        detail,
      });
    }
    return res.transitioned;
  }

  getStatus(
    options: { readonly recentLimit?: number; readonly skipReactiveCheck?: boolean } = {},
  ): TurboStatusResponse {
    if (!options.skipReactiveCheck) {
      this.#checkArmedInvariants({ source: 'turbo:status-check' });
    }
    const nowUtcMs = this.#deps.clock.nowUtcMs();
    const persisted = this.#deps.storage.repos.turbo.getPersistedState();
    const soakGate = this.#deps.storage.repos.turbo.computeSoakGateProgress(nowUtcMs);
    const activeStrategy = this.resolveActiveStrategySnapshot();
    const recentEvaluations = this.#deps.storage.repos.turbo.listEvaluations({
      limit: options.recentLimit ?? 25,
    }).items;

    return TurboStatusResponseSchema.parse({
      state: persisted.state,
      policy: persisted.policy,
      policyHash: persisted.policyHash,
      soakGate,
      activeStrategy,
      liveTradingEnabled: this.#deps.config.liveTradingEnabled,
      binanceTestnetEnabled: this.#deps.config.binanceTestnetEnabled,
      turboFeatureFlagEnabled: FEATURE_FLAGS.TURBO_EXECUTION.enabled,
      recentEvaluations,
    });
  }

  updatePolicy(
    rawBody: unknown,
    method: 'PUT' | 'PATCH',
    audit: TurboAuditMeta,
  ): { readonly status: TurboStatusResponse; readonly disarmedOnEdit: boolean } {
    const nowUtcMs = this.#deps.clock.nowUtcMs();
    const current = this.#deps.storage.repos.turbo.getPersistedState();
    const activeStrategy = this.resolveActiveStrategySnapshot();

    let nextRaw: Record<string, unknown>;
    if (method === 'PUT') {
      const parsed = UpdateTurboPolicyRequestSchema.safeParse(rawBody ?? {});
      if (!parsed.success) {
        throw new TurboServiceError('VALIDATION_ERROR', 'Invalid Turbo policy payload.', {
          issues: parsed.error.issues,
        });
      }
      const d = parsed.data;
      nextRaw = {
        allowedSymbols: d.allowedSymbols.map((s) => s.trim().toUpperCase()),
        allowedTimeframes: d.allowedTimeframes,
        minGrade: d.minGrade,
        pinnedStrategyId:
          d.pinnedStrategyId ?? activeStrategy?.strategyId ?? current.policy.pinnedStrategyId,
        pinnedStrategyVersion:
          d.pinnedStrategyVersion ??
          activeStrategy?.strategyVersion ??
          current.policy.pinnedStrategyVersion,
        pinnedStrategyHash:
          d.pinnedStrategyHash ?? activeStrategy?.strategyHash ?? current.policy.pinnedStrategyHash,
        maxOrdersPerDay: d.maxOrdersPerDay,
        maxConsecutiveLosses: d.maxConsecutiveLosses,
        cooldownMinutes: d.cooldownMinutes,
        maxRiskPerTradePct: d.maxRiskPerTradePct,
        maxDailyLossPct: d.maxDailyLossPct,
        executionTarget: d.executionTarget,
        armTtlMs: d.armTtlMs,
      };
    } else {
      const parsed = PatchTurboPolicyRequestSchema.safeParse(rawBody ?? {});
      if (!parsed.success) {
        throw new TurboServiceError('VALIDATION_ERROR', 'Invalid partial Turbo policy payload.', {
          issues: parsed.error.issues,
        });
      }
      const d = parsed.data;
      nextRaw = {
        allowedSymbols: (d.allowedSymbols ?? current.policy.allowedSymbols).map((s) =>
          s.trim().toUpperCase(),
        ),
        allowedTimeframes: d.allowedTimeframes ?? current.policy.allowedTimeframes,
        minGrade: d.minGrade ?? current.policy.minGrade,
        pinnedStrategyId: d.pinnedStrategyId ?? current.policy.pinnedStrategyId,
        pinnedStrategyVersion: d.pinnedStrategyVersion ?? current.policy.pinnedStrategyVersion,
        pinnedStrategyHash: d.pinnedStrategyHash ?? current.policy.pinnedStrategyHash,
        maxOrdersPerDay: d.maxOrdersPerDay ?? current.policy.maxOrdersPerDay,
        maxConsecutiveLosses: d.maxConsecutiveLosses ?? current.policy.maxConsecutiveLosses,
        cooldownMinutes: d.cooldownMinutes ?? current.policy.cooldownMinutes,
        maxRiskPerTradePct: d.maxRiskPerTradePct ?? current.policy.maxRiskPerTradePct,
        maxDailyLossPct: d.maxDailyLossPct ?? current.policy.maxDailyLossPct,
        executionTarget: d.executionTarget ?? current.policy.executionTarget,
        armTtlMs: d.armTtlMs ?? current.policy.armTtlMs,
      };
    }

    const soakProgress = this.#deps.storage.repos.turbo.computeSoakGateProgress(nowUtcMs);
    const nextPolicy = TurboPolicyConfigSchema.parse({
      ...nextRaw,
      soakGate: {
        soakDaysCompleted: soakProgress.soakDaysCompleted,
        completedApprovalTrades: soakProgress.completedApprovalTrades,
        unrecoveredUnknownOrders: soakProgress.unrecoveredUnknownOrders,
        riskLimitBypasses: soakProgress.riskLimitBypasses,
        auditChainFailures: soakProgress.auditChainFailures,
        eStopInterruptionPassed: soakProgress.eStopInterruptionPassed,
        tiltAuditVerified: soakProgress.tiltAuditVerified,
        ownerAttestedAtUtc: current.ownerAttestedAtUtc,
      },
      armingAttestation: {
        confirmationPhrase: null,
        attestedByOwner: false,
        attestedAtUtc: null,
      },
    });
    const policyHash = computeTurboPolicyHash(nextPolicy);

    const updated = this.#deps.storage.repos.turbo.updatePolicy({
      policy: nextPolicy,
      policyHash,
      audit,
      nowUtcMs,
    });

    const status = this.#broadcastTurboDelta('TURBO_POLICY_UPDATED', {
      disarmedOnEdit: updated.disarmedOnEdit,
    });
    return { status, disarmedOnEdit: updated.disarmedOnEdit };
  }

  arm(rawBody: unknown, audit: TurboAuditMeta): TurboStatusResponse {
    const nowUtcMs = this.#deps.clock.nowUtcMs();
    const persisted = this.#deps.storage.repos.turbo.getPersistedState();
    const bodyObj = (rawBody ?? {}) as Record<string, unknown>;

    if (bodyObj['confirmationPhrase'] !== 'TURBO') {
      this.#deps.storage.repos.turbo.recordArmAttemptRejected({
        reasonCode: 'CONFIRMATION_REQUIRED',
        message: "Arming Turbo mode requires exact confirmationPhrase 'TURBO'.",
        policyHash: persisted.policyHash,
        pinnedStrategyHash: persisted.policy.pinnedStrategyHash,
        audit,
        nowUtcMs,
      });
      throw new TurboServiceError(
        'CONFIRMATION_REQUIRED',
        "Arming Turbo mode requires exact confirmationPhrase 'TURBO'.",
      );
    }

    const parsed = ArmTurboRequestSchema.safeParse(bodyObj);
    if (!parsed.success) {
      this.#deps.storage.repos.turbo.recordArmAttemptRejected({
        reasonCode: 'VALIDATION_ERROR',
        message: 'Invalid Turbo arm request payload.',
        policyHash: persisted.policyHash,
        pinnedStrategyHash: persisted.policy.pinnedStrategyHash,
        audit,
        nowUtcMs,
      });
      throw new TurboServiceError('VALIDATION_ERROR', 'Invalid Turbo arm request payload.', {
        issues: parsed.error.issues,
      });
    }

    if (persisted.policy.executionTarget === 'live' && !this.#deps.config.liveTradingEnabled) {
      const msg = 'Live execution is hard-locked (LIVE_TRADING_ENABLED=false).';
      this.#deps.storage.repos.turbo.recordArmAttemptRejected({
        reasonCode: 'LIVE_LOCKED',
        message: msg,
        policyHash: parsed.data.policyHash,
        pinnedStrategyHash: parsed.data.pinnedStrategyHash,
        audit,
        nowUtcMs,
      });
      throw new TurboServiceError('LIVE_LOCKED', msg, {
        executionTarget: 'live',
        liveTradingEnabled: false,
      });
    }

    if (parsed.data.policyHash !== persisted.policyHash) {
      const msg = 'Provided policyHash does not match current persisted Turbo policyHash.';
      this.#deps.storage.repos.turbo.recordArmAttemptRejected({
        reasonCode: 'POLICY_HASH_MISMATCH',
        message: msg,
        policyHash: parsed.data.policyHash,
        pinnedStrategyHash: parsed.data.pinnedStrategyHash,
        audit,
        nowUtcMs,
      });
      throw new TurboServiceError('PAYLOAD_MISMATCH', msg, {
        expectedPolicyHash: persisted.policyHash,
        receivedPolicyHash: parsed.data.policyHash,
      });
    }

    const activeStrategy = this.resolveActiveStrategySnapshot();
    if (
      !activeStrategy ||
      !activeStrategy.isEnabled ||
      parsed.data.pinnedStrategyHash !== persisted.policy.pinnedStrategyHash ||
      activeStrategy.strategyId !== persisted.policy.pinnedStrategyId ||
      activeStrategy.strategyVersion !== persisted.policy.pinnedStrategyVersion ||
      activeStrategy.strategyHash !== persisted.policy.pinnedStrategyHash
    ) {
      const msg = 'Pinned strategy hash does not match the active enabled strategy.';
      this.#deps.storage.repos.turbo.recordArmAttemptRejected({
        reasonCode: 'STRATEGY_HASH_DRIFT',
        message: msg,
        policyHash: parsed.data.policyHash,
        pinnedStrategyHash: parsed.data.pinnedStrategyHash,
        audit,
        nowUtcMs,
      });
      throw new TurboServiceError('PAYLOAD_MISMATCH', msg, {
        reasonCode: 'STRATEGY_HASH_DRIFT',
      });
    }

    const soakProgress = this.#deps.storage.repos.turbo.computeSoakGateProgress(nowUtcMs);
    const ownerAttestedAtUtc = parsed.data.ownerAttested ? nowUtcMs : null;

    const armPolicy: TurboPolicyConfig = TurboPolicyConfigSchema.parse({
      ...persisted.policy,
      soakGate: {
        soakDaysCompleted: soakProgress.soakDaysCompleted,
        completedApprovalTrades: soakProgress.completedApprovalTrades,
        unrecoveredUnknownOrders: soakProgress.unrecoveredUnknownOrders,
        riskLimitBypasses: soakProgress.riskLimitBypasses,
        auditChainFailures: soakProgress.auditChainFailures,
        eStopInterruptionPassed: soakProgress.eStopInterruptionPassed,
        tiltAuditVerified: soakProgress.tiltAuditVerified,
        ownerAttestedAtUtc,
      },
      armingAttestation: {
        confirmationPhrase: 'TURBO',
        attestedByOwner: parsed.data.ownerAttested,
        attestedAtUtc: ownerAttestedAtUtc,
      },
    });

    const provider =
      armPolicy.executionTarget === 'testnet' ? 'binance-spot-testnet' : 'binance-spot-live';
    const account = this.#deps.storage.repos.live.buildRiskAccountSnapshot(
      armPolicy.executionTarget,
      provider,
      nowUtcMs,
    );
    const emergencyStop = this.#deps.executionService.getEmergencyStopState();
    const riskConfig = this.#deps.executionService.buildRiskConfig(armPolicy.executionTarget);

    const transition = armTurboPolicy(persisted.state, {
      confirmationPhrase: parsed.data.confirmationPhrase,
      policy: armPolicy,
      emergencyStop,
      account,
      activeStrategy,
      riskConfig,
      nowUtcMs,
    });

    if (!transition.ok) {
      this.#deps.storage.repos.turbo.recordArmAttemptRejected({
        reasonCode: transition.errorCode,
        message: transition.message,
        policyHash: parsed.data.policyHash,
        pinnedStrategyHash: parsed.data.pinnedStrategyHash,
        audit,
        nowUtcMs,
      });
      const mapped = mapArmErrorToDomainCode(transition.errorCode);
      throw new TurboServiceError(mapped.code, transition.message, {
        ...(mapped.details ?? {}),
        ...(transition.errorCode === 'SOAK_GATE_UNMET' ? { soakGate: soakProgress } : {}),
      });
    }

    this.#deps.storage.repos.turbo.commitArmSuccess({
      nextState: transition.state,
      policy: armPolicy,
      policyHash: transition.policyHash,
      ownerAttestedAtUtc: ownerAttestedAtUtc ?? nowUtcMs,
      audit,
    });

    return this.#broadcastTurboDelta('TURBO_ARMED', {
      armedAtUtc: transition.state.armedAtUtc,
      expiresAtUtc: transition.state.expiresAtUtc,
    });
  }

  disarm(rawBody: unknown, audit: TurboAuditMeta): TurboStatusResponse {
    const parsed = DisarmTurboRequestSchema.safeParse(rawBody ?? {});
    if (!parsed.success) {
      throw new TurboServiceError('VALIDATION_ERROR', 'Invalid Turbo disarm payload.', {
        issues: parsed.error.issues,
      });
    }

    const nowUtcMs = this.#deps.clock.nowUtcMs();
    const persisted = this.#deps.storage.repos.turbo.getPersistedState();
    const res = disarmTurboPolicy(persisted.state, {
      reason: parsed.data.reason,
      nowUtcMs,
    });
    if (!res.ok) {
      throw new TurboServiceError('VALIDATION_ERROR', res.message);
    }

    this.#deps.storage.repos.turbo.commitManualDisarm({
      nextState: res.state,
      reason: parsed.data.reason,
      audit,
    });

    return this.#broadcastTurboDelta('TURBO_DISARMED', {
      disarmReason: 'MANUAL_DISARM',
      detail: parsed.data.reason,
    });
  }

  async onClosedCandle(input: TurboClosedCandleInput): Promise<TurboClosedCandleResult> {
    if (!input.candle.isClosed) {
      return { status: 'SKIPPED', reason: 'CANDLE_NOT_CLOSED' };
    }

    const persisted = this.#deps.storage.repos.turbo.getPersistedState();
    if (persisted.state.status !== 'ARMED') {
      return { status: 'SKIPPED', reason: persisted.state.status };
    }

    const symUpper = input.symbol.trim().toUpperCase();
    const allowedSet = new Set(persisted.policy.allowedSymbols.map((s) => s.trim().toUpperCase()));
    const runnerAudit: TurboAuditMeta = { source: 'turbo:closed-candle-runner' };

    if (allowedSet.has(symUpper) && input.provenance.feedState !== 'HEALTHY') {
      this.autoDisarm(
        'FEED_DEGRADED',
        `Feed health '${input.provenance.feedState}' on ${symUpper} during closed candle.`,
        runnerAudit,
      );
      return { status: 'SKIPPED', reason: 'FEED_DEGRADED' };
    }

    const nowUtcMs = this.#deps.clock.nowUtcMs();
    if (persisted.state.expiresAtUtc !== null && nowUtcMs >= persisted.state.expiresAtUtc) {
      this.autoDisarm('TTL_EXPIRED', 'Turbo arming TTL expired.', runnerAudit);
      return { status: 'SKIPPED', reason: 'TTL_EXPIRED' };
    }

    const signal = input.activeSignal;
    if (!signal) {
      return { status: 'SKIPPED', reason: 'NO_ACTIVE_SIGNAL' };
    }

    const activeStrategy = this.resolveActiveStrategySnapshot();
    if (!activeStrategy) {
      this.autoDisarm(
        'STRATEGY_HASH_DRIFT',
        'No active strategy found during closed-candle Turbo evaluation.',
        runnerAudit,
      );
      return { status: 'SKIPPED', reason: 'STRATEGY_HASH_DRIFT' };
    }

    const existingForBar = this.#deps.storage.repos.turbo.getEvaluationByCandleDedup({
      symbol: symUpper,
      timeframe: input.tf,
      candleCloseTimeUtc: input.candle.closeTimeUtcMs,
      strategyHash: activeStrategy.strategyHash,
    });
    if (existingForBar) {
      return {
        status: 'SKIPPED',
        reason: 'DUPLICATE_CANDLE_SIGNAL',
        evaluation: existingForBar,
      };
    }

    const idempotencyKey: ClientOrderId = deriveDeterministicTurboClientOrderId({
      policyHash: persisted.policyHash,
      signalId: signal.id,
      symbol: symUpper,
      timeframe: input.tf,
      nowUtcMs: input.candle.closeTimeUtcMs,
    });

    const knownKeys = new Set<string>();
    if (this.#deps.storage.repos.live.getOrderByClientOrderId(idempotencyKey)) {
      knownKeys.add(idempotencyKey);
    }
    if (this.#deps.storage.repos.turbo.getEvaluationByIdempotencyKey(idempotencyKey)) {
      knownKeys.add(idempotencyKey);
    }

    const confirmedAtUtc = signal.evidence.confirmedAtUtc;
    const evaluationNowUtc =
      confirmedAtUtc > input.candle.closeTimeUtcMs ? input.candle.closeTimeUtcMs : nowUtcMs;

    const turboSignal: TurboSignalContext = {
      signalId: signal.id,
      strategyId: activeStrategy.strategyId,
      strategyVersion: activeStrategy.strategyVersion,
      strategyHash: activeStrategy.strategyHash,
      symbol: symUpper,
      timeframe: input.tf,
      grade: signal.grade,
      confirmedAtUtc,
    };

    const intent: RiskOrderIntent = {
      idempotencyKey,
      signalId: signal.id,
      strategyId: activeStrategy.strategyId,
      symbol: symUpper,
      side: signal.direction === 'LONG' ? 'BUY' : 'SELL',
      orderType: 'LIMIT',
      entryPrice: signal.entryPrice,
      stopLoss: signal.slPrice,
      takeProfit: signal.tp1Price,
      executionTarget: persisted.policy.executionTarget,
      priceScale: 2,
      qtyScale: 4,
      moneyScale: 2,
    };

    const provider =
      persisted.policy.executionTarget === 'testnet' ? 'binance-spot-testnet' : 'binance-spot-live';
    const account = this.#deps.storage.repos.live.buildRiskAccountSnapshot(
      persisted.policy.executionTarget,
      provider,
      nowUtcMs,
    );
    const emergencyStop = this.#deps.executionService.getEmergencyStopState();
    const riskConfig = this.#deps.executionService.buildRiskConfig(
      persisted.policy.executionTarget,
    );
    const marketProvenance: TurboMarketProvenance = {
      source: input.provenance.source,
      isMock: input.provenance.isMock,
      allowMockForTestnet: this.#deps.options?.allowMockForTestnet ?? false,
    };

    const verdict = evaluateTurboPolicy({
      armingState: persisted.state,
      policy: persisted.policy,
      intent,
      signal: turboSignal,
      activeStrategy,
      account,
      market: {
        symbol: symUpper,
        feedState: input.provenance.feedState,
        lastFeedUpdateUtcMs: input.provenance.asOfUtcMs,
        markPrice: input.candle.close,
        clockDriftMs: this.#deps.executionService.getTestnetClockDriftMs(),
      },
      marketProvenance,
      riskConfig,
      emergencyStop,
      nowUtcMs: evaluationNowUtc,
      knownIdempotencyKeys: knownKeys,
    });

    if (verdict.verdict === 'BLOCK') {
      const detail =
        verdict.disarmReason !== null
          ? `Blocked & auto-disarmed (${verdict.disarmReason}): ${verdict.blockReasons.join(', ')}`
          : `Blocked: ${verdict.blockReasons.join(', ')}`;

      const blocked = this.#deps.storage.repos.turbo.recordBlockedEvaluation({
        idempotencyKey,
        signalId: signal.id,
        symbol: symUpper,
        timeframe: input.tf,
        candleCloseTimeUtc: input.candle.closeTimeUtcMs,
        strategyId: activeStrategy.strategyId,
        strategyVersion: activeStrategy.strategyVersion,
        strategyHash: activeStrategy.strategyHash,
        policyHash: persisted.policyHash,
        executionTarget: persisted.policy.executionTarget,
        disarmReason: verdict.disarmReason,
        blockReasons: verdict.blockReasons,
        riskVetoes: verdict.riskVetoes,
        nextArmingState: verdict.nextArmingState,
        autoDisarm: verdict.autoDisarm,
        evaluatedAtUtc: nowUtcMs,
        detail,
        audit: {
          ...runnerAudit,
          correlationId: idempotencyKey,
        },
      });

      this.#broadcastTurboDelta(
        verdict.autoDisarm ? 'TURBO_AUTO_DISARMED' : 'TURBO_EVALUATION_BLOCKED',
        {
          disarmReason: verdict.disarmReason,
          blockReasons: verdict.blockReasons,
          evaluation: blocked.evaluation,
        },
      );

      return {
        status: verdict.autoDisarm ? 'AUTO_DISARMED' : 'BLOCKED',
        verdict,
        evaluation: blocked.evaluation,
        disarmReason: verdict.disarmReason,
      };
    }

    // Double-check live lock before write-ahead commit
    try {
      this.#deps.executionService.assertTargetUnlocked(persisted.policy.executionTarget);
    } catch (err) {
      if (err instanceof ExecutionServiceError && err.code === 'LIVE_LOCKED') {
        this.autoDisarm('LIVE_LOCKED', err.message, {
          ...runnerAudit,
          correlationId: idempotencyKey,
        });
      }
      throw err;
    }

    const recommendedQty = verdict.riskVerdict?.recommendedQty ?? '0';
    const nextArmingState = recordTurboDispatch(persisted.state, {
      symbol: symUpper,
      clientOrderId: idempotencyKey,
      nowUtcMs,
    });
    const targetAccount = this.#deps.storage.repos.live.ensureAccount(
      persisted.policy.executionTarget,
      provider,
    );
    const evaluationId = ulid(nowUtcMs);
    const orderId = ulid(nowUtcMs + 1);

    try {
      this.#deps.storage.repos.turbo.commitTurboWriteAheadDispatch({
        evaluationId,
        orderId,
        accountId: targetAccount.id,
        provider,
        idempotencyKey,
        signalId: signal.id,
        symbol: symUpper,
        timeframe: input.tf,
        candleCloseTimeUtc: input.candle.closeTimeUtcMs,
        strategyId: activeStrategy.strategyId,
        strategyVersion: activeStrategy.strategyVersion,
        strategyHash: activeStrategy.strategyHash,
        policyHash: persisted.policyHash,
        executionTarget: persisted.policy.executionTarget,
        side: intent.side,
        orderType: intent.orderType,
        qty: recommendedQty,
        entryPrice: intent.entryPrice,
        stopLoss: intent.stopLoss,
        takeProfit: intent.takeProfit,
        nextArmingState,
        evaluatedAtUtc: nowUtcMs,
        audit: {
          ...runnerAudit,
          correlationId: idempotencyKey,
        },
      });
    } catch (err) {
      if (err instanceof TurboRepoError && err.code === 'CONFLICT') {
        const existing = this.#deps.storage.repos.turbo.getEvaluationByCandleDedup({
          symbol: symUpper,
          timeframe: input.tf,
          candleCloseTimeUtc: input.candle.closeTimeUtcMs,
          strategyHash: activeStrategy.strategyHash,
        });
        return {
          status: 'SKIPPED',
          reason: 'DUPLICATE_CANDLE_SIGNAL',
          ...(existing ? { evaluation: existing } : {}),
        };
      }
      throw err;
    }

    let dispatchRes;
    try {
      dispatchRes = await this.#deps.executionService.dispatchTurboOrder({
        executionTarget: persisted.policy.executionTarget,
        clientOrderId: idempotencyKey,
        symbol: symUpper,
        side: intent.side,
        orderType: intent.orderType,
        qty: recommendedQty,
        entryPrice: intent.entryPrice,
        payloadHash: persisted.policyHash,
        nowUtcMs,
      });
    } catch (err) {
      const isUnknown = err instanceof BrokerAdapterError && err.isUnknownOutcome;
      const errMsg = err instanceof Error ? err.message : 'Turbo broker dispatch failed';
      const outcome = this.#deps.storage.repos.live.recordBrokerOutcome({
        orderId,
        approvalRequestId: null,
        brokerOrderId: null,
        orderStatus: isUnknown ? 'UNKNOWN' : 'BROKER_REJECTED',
        rejectReason: isUnknown ? null : errMsg,
        reconciliationNote: isUnknown ? errMsg : null,
        audit: { ...runnerAudit, correlationId: idempotencyKey },
      });
      const updatedEval = this.#deps.storage.repos.turbo.updateEvaluationOutcome(evaluationId, {
        outcome: isUnknown ? 'BROKER_UNKNOWN' : 'BROKER_REJECTED',
        detail: errMsg,
      });
      if (isUnknown) {
        this.#deps.eventBus.emit({
          type: 'OrderStateUnknown',
          source: runnerAudit.source,
          correlationId: idempotencyKey,
          payload: { orderId, clientOrderId: idempotencyKey, reason: errMsg },
        });
      }
      this.#deps.wsHub.broadcastDelta('execution', {
        kind: isUnknown ? 'ORDER_UNKNOWN' : 'ORDER_REJECTED',
        order: outcome.order,
      });
      this.#broadcastTurboDelta(isUnknown ? 'TURBO_BROKER_UNKNOWN' : 'TURBO_BROKER_REJECTED', {
        evaluation: updatedEval,
        order: outcome.order,
      });
      return {
        status: isUnknown ? 'BROKER_UNKNOWN' : 'BROKER_REJECTED',
        verdict,
        evaluation: updatedEval,
        order: outcome.order,
        fills: outcome.fills,
      };
    }

    if (dispatchRes.outcome === 'UNKNOWN') {
      const outcome = this.#deps.storage.repos.live.recordBrokerOutcome({
        orderId,
        approvalRequestId: null,
        brokerOrderId: null,
        orderStatus: 'UNKNOWN',
        reconciliationNote: dispatchRes.reason,
        audit: { ...runnerAudit, correlationId: idempotencyKey },
      });
      const updatedEval = this.#deps.storage.repos.turbo.updateEvaluationOutcome(evaluationId, {
        outcome: 'BROKER_UNKNOWN',
        detail: dispatchRes.reason,
      });
      this.#deps.eventBus.emit({
        type: 'OrderStateUnknown',
        source: runnerAudit.source,
        correlationId: idempotencyKey,
        payload: { orderId, clientOrderId: idempotencyKey, reason: dispatchRes.reason },
      });
      this.#deps.wsHub.broadcastDelta('execution', {
        kind: 'ORDER_UNKNOWN',
        order: outcome.order,
      });
      this.#broadcastTurboDelta('TURBO_BROKER_UNKNOWN', {
        evaluation: updatedEval,
        order: outcome.order,
      });
      return {
        status: 'BROKER_UNKNOWN',
        verdict,
        evaluation: updatedEval,
        order: outcome.order,
        fills: outcome.fills,
      };
    }

    if (dispatchRes.outcome === 'REJECTED') {
      const outcome = this.#deps.storage.repos.live.recordBrokerOutcome({
        orderId,
        approvalRequestId: null,
        brokerOrderId: null,
        orderStatus: 'BROKER_REJECTED',
        rejectReason: dispatchRes.reason,
        audit: { ...runnerAudit, correlationId: idempotencyKey },
      });
      const updatedEval = this.#deps.storage.repos.turbo.updateEvaluationOutcome(evaluationId, {
        outcome: 'BROKER_REJECTED',
        detail: dispatchRes.reason,
      });
      this.#deps.eventBus.emit({
        type: 'OrderRejectedByBroker',
        source: runnerAudit.source,
        correlationId: idempotencyKey,
        payload: { orderId, clientOrderId: idempotencyKey, reason: dispatchRes.reason },
      });
      this.#deps.wsHub.broadcastDelta('execution', {
        kind: 'ORDER_REJECTED',
        order: outcome.order,
      });
      this.#broadcastTurboDelta('TURBO_BROKER_REJECTED', {
        evaluation: updatedEval,
        order: outcome.order,
      });
      return {
        status: 'BROKER_REJECTED',
        verdict,
        evaluation: updatedEval,
        order: outcome.order,
        fills: outcome.fills,
      };
    }

    const acceptedOutcome = this.#deps.storage.repos.live.recordBrokerOutcome({
      orderId,
      approvalRequestId: null,
      brokerOrderId: dispatchRes.brokerOrderId,
      orderStatus: dispatchRes.orderStatus,
      filledQty: dispatchRes.filledQty,
      avgFillPrice: dispatchRes.avgFillPrice,
      fills: dispatchRes.fills,
      ...(verdict.riskVerdict
        ? {
            openPositionRiskAmount: verdict.riskVerdict.riskAmount,
            openPositionRiskPct: verdict.riskVerdict.riskPercent,
          }
        : {}),
      audit: { ...runnerAudit, correlationId: idempotencyKey },
    });

    const updatedEval = this.#deps.storage.repos.turbo.updateEvaluationOutcome(evaluationId, {
      outcome: 'DISPATCHED',
      brokerOrderId: dispatchRes.brokerOrderId,
      detail: `Broker ${dispatchRes.orderStatus} (${dispatchRes.brokerOrderId})`,
    });

    this.#deps.eventBus.emit({
      type:
        dispatchRes.orderStatus === 'FILLED' || dispatchRes.orderStatus === 'PARTIALLY_FILLED'
          ? 'OrderFilled'
          : 'OrderAcknowledged',
      source: runnerAudit.source,
      correlationId: idempotencyKey,
      payload: {
        orderId: acceptedOutcome.order.id,
        brokerOrderId: acceptedOutcome.order.brokerOrderId,
        clientOrderId: acceptedOutcome.order.clientOrderId,
        status: acceptedOutcome.order.status,
        mode: 'TURBO',
      },
    });

    this.#deps.wsHub.broadcastDelta('execution', {
      kind: 'ORDER_UPDATED',
      order: acceptedOutcome.order,
      fills: acceptedOutcome.fills,
    });
    this.#broadcastTurboDelta('TURBO_DISPATCHED', {
      evaluation: updatedEval,
      order: acceptedOutcome.order,
      fills: acceptedOutcome.fills,
    });

    return {
      status: 'DISPATCHED',
      verdict,
      evaluation: updatedEval,
      order: acceptedOutcome.order,
      fills: acceptedOutcome.fills,
    };
  }
}
