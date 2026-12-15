import {
  ArmTurboPolicyCommandSchema,
  ClientOrderIdSchema,
  DEFAULT_RISK_ENGINE_CONFIG,
  DisarmTurboPolicyCommandSchema,
  MIN_TURBO_SOAK_APPROVAL_TRADES,
  MIN_TURBO_SOAK_DAYS,
  RiskAccountSnapshotSchema,
  RiskEngineConfigSchema,
  RiskMarketSnapshotSchema,
  RiskOrderIntentSchema,
  TurboActiveStrategySnapshotSchema,
  TurboArmingStateSchema,
  TurboEvaluationVerdictSchema,
  TurboMarketProvenanceSchema,
  TurboPolicyConfigSchema,
  TurboSignalContextSchema,
  type ClientOrderId,
  type EmergencyStopState,
  type RiskAccountSnapshot,
  type RiskEngineConfig,
  type RiskEvaluationVerdict,
  type RiskMarketSnapshot,
  type RiskOrderIntent,
  type SetupGrade,
  type TurboActiveStrategySnapshot,
  type TurboArmingState,
  type TurboBlockReason,
  type TurboDisarmReason,
  type TurboEvaluationVerdict,
  type TurboMarketProvenance,
  type TurboMinGrade,
  type TurboPolicyCheck,
  type TurboPolicyConfig,
  type TurboSignalContext,
  type TurboSoakGateAttestation,
} from '@liqora/contracts';
import { canonicalizeJson, pctToPpm, sha256Hex } from './decimal.js';
import { isEmergencyStopEngaged } from './estop.js';
import { evaluateRisk } from './risk-evaluator.js';

const CROCKFORD_BASE32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const MS_PER_MINUTE = 60_000;

const GRADE_RANK: Record<SetupGrade, number> = {
  SKIP: 0,
  B: 1,
  A: 2,
  'A+': 3,
};

function minGradeRank(minGrade: TurboMinGrade): number {
  return GRADE_RANK[minGrade];
}

function formatUtcDate(utcMs: number): string {
  const safeMs = Number.isFinite(utcMs) && utcMs >= 0 ? Math.trunc(utcMs) : 0;
  return new Date(safeMs).toISOString().slice(0, 10);
}

function encodeBase32(value: bigint, length: number): string {
  const chars = new Array<string>(length);
  let remaining = value < 0n ? 0n : value;
  for (let i = length - 1; i >= 0; i--) {
    const idx = Number(remaining & 31n);
    chars[i] = CROCKFORD_BASE32[idx] ?? '0';
    remaining >>= 5n;
  }
  return chars.join('');
}

/**
 * Pure deterministic `lq-<ULID>` derivation from canonical Turbo dispatch inputs.
 * Uses zero `Math.random()` and zero `Date.now()`.
 */
export function deriveDeterministicTurboClientOrderId(input: {
  readonly policyHash: string;
  readonly signalId: string;
  readonly symbol: string;
  readonly timeframe: string;
  readonly nowUtcMs: number;
}): ClientOrderId {
  const safeMs = Number.isInteger(input.nowUtcMs) && input.nowUtcMs >= 0 ? input.nowUtcMs : 0;
  const timePart = encodeBase32(BigInt(safeMs), 10);
  const digestHex = sha256Hex(
    canonicalizeJson({
      policyHash: input.policyHash,
      signalId: input.signalId.trim(),
      symbol: input.symbol.trim().toUpperCase(),
      timeframe: input.timeframe,
      nowUtcMs: safeMs,
    }),
  );
  // First 20 hex chars = 80 bits = 16 Base32 characters
  const entropyBits = BigInt(`0x${digestHex.slice(0, 20)}`);
  const entropyPart = encodeBase32(entropyBits, 16);
  return ClientOrderIdSchema.parse(`lq-${timePart}${entropyPart}`);
}

/**
 * Computes canonical SHA-256 `policyHash` over normalized Turbo Policy configuration.
 */
export function computeTurboPolicyHash(policy: TurboPolicyConfig): string {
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

/**
 * Verifies all Phase 8 -> Phase 9 Soak-Gate criteria (`PROJECT_IMPLEMENTATION.md §7.2`).
 */
export function isTurboSoakGateSatisfied(soakGate: TurboSoakGateAttestation): boolean {
  return (
    Number.isFinite(soakGate.soakDaysCompleted) &&
    soakGate.soakDaysCompleted >= MIN_TURBO_SOAK_DAYS &&
    Number.isInteger(soakGate.completedApprovalTrades) &&
    soakGate.completedApprovalTrades >= MIN_TURBO_SOAK_APPROVAL_TRADES &&
    soakGate.unrecoveredUnknownOrders === 0 &&
    soakGate.riskLimitBypasses === 0 &&
    soakGate.auditChainFailures === 0 &&
    soakGate.eStopInterruptionPassed === true &&
    soakGate.tiltAuditVerified === true &&
    soakGate.ownerAttestedAtUtc !== null
  );
}

export function createInitialTurboArmingState(): TurboArmingState {
  return TurboArmingStateSchema.parse({
    status: 'DISARMED',
    armedAtUtc: null,
    expiresAtUtc: null,
    disarmedAtUtc: null,
    disarmReason: null,
    pinnedPolicyHash: null,
    dailyWindowDateUtc: null,
    ordersDispatchedToday: 0,
    lastOrderAtUtcBySymbol: {},
    lastDispatchedClientOrderId: null,
    sequence: 0,
  });
}

export interface ArmTurboPolicyInput {
  readonly confirmationPhrase: unknown;
  readonly policy: TurboPolicyConfig;
  readonly emergencyStop: EmergencyStopState;
  readonly account: RiskAccountSnapshot;
  readonly activeStrategy: TurboActiveStrategySnapshot;
  readonly riskConfig?: Partial<RiskEngineConfig>;
  readonly nowUtcMs: number;
}

export type TurboArmingTransitionResult =
  | {
      readonly ok: true;
      readonly state: TurboArmingState;
      readonly policyHash: string;
    }
  | {
      readonly ok: false;
      readonly errorCode: 'VALIDATION_ERROR' | 'CONFIRMATION_REQUIRED' | TurboDisarmReason;
      readonly message: string;
      readonly state: TurboArmingState;
    };

function resolveDailyTurboOrders(state: TurboArmingState, nowUtcMs: number): number {
  const todayUtc = formatUtcDate(nowUtcMs);
  return state.dailyWindowDateUtc === todayUtc ? state.ordersDispatchedToday : 0;
}

/**
 * Pure Turbo arming state transition (`DISARMED | AUTO_DISARMED -> ARMED`).
 * Fails closed on missing `TURBO` confirmation, unmet soak gate, active E-Stop,
 * live lock, unknown order lock, strategy hash drift, or breached loss/order caps.
 */
export function armTurboPolicy(
  currentState: TurboArmingState,
  input: ArmTurboPolicyInput,
): TurboArmingTransitionResult {
  if (input.confirmationPhrase !== 'TURBO') {
    return {
      ok: false,
      errorCode: 'CONFIRMATION_REQUIRED',
      message: "Arming Turbo mode requires exact confirmationPhrase 'TURBO'.",
      state: currentState,
    };
  }

  const parsedCmd = ArmTurboPolicyCommandSchema.safeParse({
    action: 'ARM',
    confirmationPhrase: input.confirmationPhrase,
    policy: input.policy,
    nowUtcMs: input.nowUtcMs,
  });
  const parsedAccount = RiskAccountSnapshotSchema.safeParse(input.account);
  const parsedStrategy = TurboActiveStrategySnapshotSchema.safeParse(input.activeStrategy);
  const parsedRiskConfig = RiskEngineConfigSchema.safeParse({
    ...DEFAULT_RISK_ENGINE_CONFIG,
    ...(input.riskConfig ?? {}),
  });

  if (
    !parsedCmd.success ||
    !parsedAccount.success ||
    !parsedStrategy.success ||
    !parsedRiskConfig.success
  ) {
    return {
      ok: false,
      errorCode: 'VALIDATION_ERROR',
      message: 'Invalid Turbo arming payload, account snapshot, strategy snapshot, or risk config.',
      state: currentState,
    };
  }

  const { policy, nowUtcMs } = parsedCmd.data;
  const account = parsedAccount.data;
  const activeStrategy = parsedStrategy.data;
  const riskConfig = parsedRiskConfig.data;

  if (isEmergencyStopEngaged(input.emergencyStop)) {
    return {
      ok: false,
      errorCode: 'E_STOP_ACTIVE',
      message: 'Cannot arm Turbo while Emergency Stop is engaged.',
      state: currentState,
    };
  }

  if (riskConfig.unknownOrderLockActive) {
    return {
      ok: false,
      errorCode: 'UNKNOWN_ORDER_LOCK',
      message: 'Cannot arm Turbo while an unresolved UNKNOWN broker order lock is active.',
      state: currentState,
    };
  }

  const targetLocked =
    (policy.executionTarget === 'live' &&
      (!riskConfig.liveTradingEnabled || !riskConfig.autoTradingGate)) ||
    (policy.executionTarget === 'testnet' && !riskConfig.testnetTradingEnabled);
  if (targetLocked) {
    return {
      ok: false,
      errorCode: 'LIVE_LOCKED',
      message: `Cannot arm Turbo for target '${policy.executionTarget}' while execution gate is locked.`,
      state: currentState,
    };
  }

  if (!isTurboSoakGateSatisfied(policy.soakGate)) {
    return {
      ok: false,
      errorCode: 'SOAK_GATE_UNMET',
      message: 'Phase 8 -> Phase 9 soak gate requirements are not satisfied.',
      state: currentState,
    };
  }

  const strategyDrifted =
    !activeStrategy.isEnabled ||
    activeStrategy.strategyId !== policy.pinnedStrategyId.trim() ||
    activeStrategy.strategyVersion !== policy.pinnedStrategyVersion ||
    activeStrategy.strategyHash !== policy.pinnedStrategyHash;
  if (strategyDrifted) {
    return {
      ok: false,
      errorCode: 'STRATEGY_HASH_DRIFT',
      message: 'Active strategy does not match pinned Turbo strategy id, version, and hash.',
      state: currentState,
    };
  }

  const effectiveMaxDailyLossPct = Math.min(riskConfig.maxDailyLossPct, policy.maxDailyLossPct);
  if (pctToPpm(account.dailyLossPct) >= pctToPpm(effectiveMaxDailyLossPct)) {
    return {
      ok: false,
      errorCode: 'DAILY_LOSS_CAP',
      message: 'Daily loss cap already reached; cannot arm Turbo.',
      state: currentState,
    };
  }

  const effectiveMaxConsecutiveLosses = Math.min(
    riskConfig.tiltConsecutiveLosses,
    policy.maxConsecutiveLosses,
  );
  const tiltCooldownActive =
    account.tiltCooldownUntilUtcMs !== null && nowUtcMs < account.tiltCooldownUntilUtcMs;
  if (
    account.tiltLocked ||
    tiltCooldownActive ||
    account.consecutiveLosses >= effectiveMaxConsecutiveLosses
  ) {
    return {
      ok: false,
      errorCode: 'CONSECUTIVE_LOSS_BREAKER',
      message: 'Consecutive loss breaker / Tilt lock active; cannot arm Turbo.',
      state: currentState,
    };
  }

  const todayUtc = formatUtcDate(nowUtcMs);
  const ordersToday = Math.max(
    resolveDailyTurboOrders(currentState, nowUtcMs),
    account.dailyTradeCount,
  );
  const effectiveMaxOrdersPerDay = Math.min(riskConfig.maxDailyTrades, policy.maxOrdersPerDay);
  if (ordersToday >= effectiveMaxOrdersPerDay) {
    return {
      ok: false,
      errorCode: 'DAILY_ORDER_CAP',
      message: 'Daily order cap already reached; cannot arm Turbo.',
      state: currentState,
    };
  }

  const policyHash = computeTurboPolicyHash(policy);
  const nextState = TurboArmingStateSchema.parse({
    status: 'ARMED',
    armedAtUtc: nowUtcMs,
    expiresAtUtc: nowUtcMs + policy.armTtlMs,
    disarmedAtUtc: null,
    disarmReason: null,
    pinnedPolicyHash: policyHash,
    dailyWindowDateUtc: todayUtc,
    ordersDispatchedToday: resolveDailyTurboOrders(currentState, nowUtcMs),
    lastOrderAtUtcBySymbol: currentState.lastOrderAtUtcBySymbol,
    lastDispatchedClientOrderId: currentState.lastDispatchedClientOrderId,
    sequence: currentState.sequence + 1,
  });

  return { ok: true, state: nextState, policyHash };
}

/**
 * Pure manual Turbo disarm transition (`ARMED | AUTO_DISARMED | DISARMED -> DISARMED`).
 */
export function disarmTurboPolicy(
  currentState: TurboArmingState,
  input: { readonly reason?: string; readonly nowUtcMs: number },
): TurboArmingTransitionResult {
  const parsedCmd = DisarmTurboPolicyCommandSchema.safeParse({
    action: 'DISARM',
    reason: input.reason ?? 'Owner manual disarm',
    nowUtcMs: input.nowUtcMs,
  });
  if (!parsedCmd.success) {
    return {
      ok: false,
      errorCode: 'VALIDATION_ERROR',
      message: 'Invalid Turbo manual disarm command.',
      state: currentState,
    };
  }

  const nextState = TurboArmingStateSchema.parse({
    ...currentState,
    status: 'DISARMED',
    disarmedAtUtc: parsedCmd.data.nowUtcMs,
    disarmReason: 'MANUAL_DISARM',
    sequence: currentState.sequence + 1,
  });

  return {
    ok: true,
    state: nextState,
    policyHash: currentState.pinnedPolicyHash ?? sha256Hex('DISARMED'),
  };
}

/**
 * Records a dispatched Turbo order in the arming state (daily count + per-symbol cooldown).
 */
export function recordTurboDispatch(
  currentState: TurboArmingState,
  input: {
    readonly symbol: string;
    readonly clientOrderId: ClientOrderId;
    readonly nowUtcMs: number;
  },
): TurboArmingState {
  if (currentState.status !== 'ARMED') {
    throw new Error(`Cannot record Turbo dispatch when status is '${currentState.status}'.`);
  }
  if (!Number.isInteger(input.nowUtcMs) || input.nowUtcMs < 0) {
    throw new Error('nowUtcMs must be a non-negative UTC integer.');
  }
  const symbolUpper = input.symbol.trim().toUpperCase();
  if (!symbolUpper) {
    throw new Error('symbol must be non-empty.');
  }
  const validClientOrderId = ClientOrderIdSchema.parse(input.clientOrderId);
  const todayUtc = formatUtcDate(input.nowUtcMs);
  const baseCount = resolveDailyTurboOrders(currentState, input.nowUtcMs);

  return TurboArmingStateSchema.parse({
    ...currentState,
    dailyWindowDateUtc: todayUtc,
    ordersDispatchedToday: baseCount + 1,
    lastOrderAtUtcBySymbol: {
      ...currentState.lastOrderAtUtcBySymbol,
      [symbolUpper]: input.nowUtcMs,
    },
    lastDispatchedClientOrderId: validClientOrderId,
    sequence: currentState.sequence + 1,
  });
}

export interface EvaluateTurboPolicyInput {
  readonly armingState: TurboArmingState;
  readonly policy: TurboPolicyConfig;
  readonly intent: RiskOrderIntent;
  readonly signal: TurboSignalContext;
  readonly activeStrategy: TurboActiveStrategySnapshot;
  readonly account: RiskAccountSnapshot;
  readonly market: RiskMarketSnapshot;
  readonly marketProvenance: TurboMarketProvenance;
  readonly riskConfig?: Partial<RiskEngineConfig>;
  readonly emergencyStop: EmergencyStopState;
  readonly nowUtcMs: number;
  readonly knownIdempotencyKeys?: ReadonlySet<string>;
}

function addBlockReason(list: TurboBlockReason[], code: TurboBlockReason): void {
  if (!list.includes(code)) {
    list.push(code);
  }
}

function addDisarmReason(list: TurboDisarmReason[], code: TurboDisarmReason): void {
  if (!list.includes(code)) {
    list.push(code);
  }
}

function safePolicyHash(policy: unknown): string {
  const parsed = TurboPolicyConfigSchema.safeParse(policy);
  if (parsed.success) {
    return computeTurboPolicyHash(parsed.data);
  }
  return sha256Hex(canonicalizeJson(policy ?? null));
}

/**
 * Pure deterministic Turbo Policy Engine (`packages/risk-engine`).
 * - Zero I/O, zero network, zero database calls, zero `Date.now()` / `Math.random()`.
 * - Composes directly with Phase 8 `evaluateRisk` so Turbo can NEVER weaken a Phase 8 veto.
 * - Fails closed and transitions `ARMED -> AUTO_DISARMED` on E-Stop, live/unknown lock,
 *   strategy hash drift, feed/mock degradation, soak-gate failure, TTL expiry, or risk breakers.
 */
export function evaluateTurboPolicy(input: EvaluateTurboPolicyInput): TurboEvaluationVerdict {
  const checks: TurboPolicyCheck[] = [];
  const blockReasons: TurboBlockReason[] = [];
  const disarmReasons: TurboDisarmReason[] = [];

  const parsedPolicy = TurboPolicyConfigSchema.safeParse(input.policy);
  const parsedArming = TurboArmingStateSchema.safeParse(input.armingState);
  const parsedIntent = RiskOrderIntentSchema.safeParse(input.intent);
  const parsedSignal = TurboSignalContextSchema.safeParse(input.signal);
  const parsedStrategy = TurboActiveStrategySnapshotSchema.safeParse(input.activeStrategy);
  const parsedAccount = RiskAccountSnapshotSchema.safeParse(input.account);
  const parsedMarket = RiskMarketSnapshotSchema.safeParse(input.market);
  const parsedProvenance = TurboMarketProvenanceSchema.safeParse(input.marketProvenance);
  const parsedRiskConfig = RiskEngineConfigSchema.safeParse({
    ...DEFAULT_RISK_ENGINE_CONFIG,
    ...(input.riskConfig ?? {}),
  });

  const nowValid =
    typeof input.nowUtcMs === 'number' &&
    Number.isFinite(input.nowUtcMs) &&
    Number.isInteger(input.nowUtcMs) &&
    input.nowUtcMs >= 0;
  const safeNowUtcMs = nowValid ? input.nowUtcMs : 0;

  const armingState: TurboArmingState = parsedArming.success
    ? parsedArming.data
    : createInitialTurboArmingState();
  const baseRiskConfig: RiskEngineConfig = parsedRiskConfig.success
    ? parsedRiskConfig.data
    : DEFAULT_RISK_ENGINE_CONFIG;

  const policyHash = safePolicyHash(input.policy);

  const schemaValid =
    parsedPolicy.success &&
    parsedArming.success &&
    parsedIntent.success &&
    parsedSignal.success &&
    parsedStrategy.success &&
    parsedAccount.success &&
    parsedMarket.success &&
    parsedProvenance.success &&
    parsedRiskConfig.success &&
    nowValid;

  const policy = parsedPolicy.success ? parsedPolicy.data : input.policy;
  const intent = parsedIntent.success ? parsedIntent.data : input.intent;
  const signal = parsedSignal.success ? parsedSignal.data : input.signal;
  const activeStrategy = parsedStrategy.success ? parsedStrategy.data : input.activeStrategy;
  const account = parsedAccount.success ? parsedAccount.data : input.account;
  const market = parsedMarket.success ? parsedMarket.data : input.market;
  const provenance = parsedProvenance.success ? parsedProvenance.data : input.marketProvenance;

  const normalizedAllowedSymbols = Array.isArray(policy?.allowedSymbols)
    ? policy.allowedSymbols.map((s) => s.trim().toUpperCase())
    : [];
  const signalSymbolUpper =
    typeof signal?.symbol === 'string' ? signal.symbol.trim().toUpperCase() : '';
  const intentSymbolUpper =
    typeof intent?.symbol === 'string' ? intent.symbol.trim().toUpperCase() : '';
  const marketSymbolUpper =
    typeof market?.symbol === 'string' ? market.symbol.trim().toUpperCase() : '';

  // Determine deterministic clientOrderId (preserve caller's valid lq-<ULID> or derive deterministically)
  let resolvedClientOrderId: ClientOrderId | null = null;
  const explicitKey = intent?.idempotencyKey;
  if (explicitKey !== undefined) {
    if (ClientOrderIdSchema.safeParse(explicitKey).success) {
      resolvedClientOrderId = explicitKey;
    }
  } else if (parsedSignal.success && nowValid) {
    resolvedClientOrderId = deriveDeterministicTurboClientOrderId({
      policyHash,
      signalId: signal.signalId,
      symbol: signalSymbolUpper || 'UNKNOWN',
      timeframe: signal.timeframe,
      nowUtcMs: safeNowUtcMs,
    });
  }

  // Build tightened RiskEngineConfig: Turbo can ONLY tighten Phase 8 limits, never weaken them.
  const baseSymbolSet = new Set(baseRiskConfig.allowedSymbols.map((s) => s.trim().toUpperCase()));
  const effectiveAllowedSymbols = baseRiskConfig.requireWhitelistedSymbol
    ? normalizedAllowedSymbols.filter((s) => baseSymbolSet.has(s))
    : normalizedAllowedSymbols;

  const effectiveRiskConfig: RiskEngineConfig = {
    ...baseRiskConfig,
    maxRiskPerTradePct: parsedPolicy.success
      ? Math.min(baseRiskConfig.maxRiskPerTradePct, policy.maxRiskPerTradePct)
      : baseRiskConfig.maxRiskPerTradePct,
    maxDailyLossPct: parsedPolicy.success
      ? Math.min(baseRiskConfig.maxDailyLossPct, policy.maxDailyLossPct)
      : baseRiskConfig.maxDailyLossPct,
    maxDailyTrades: parsedPolicy.success
      ? Math.min(baseRiskConfig.maxDailyTrades, policy.maxOrdersPerDay)
      : baseRiskConfig.maxDailyTrades,
    tiltConsecutiveLosses: parsedPolicy.success
      ? Math.min(baseRiskConfig.tiltConsecutiveLosses, policy.maxConsecutiveLosses)
      : baseRiskConfig.tiltConsecutiveLosses,
    requireWhitelistedSymbol: true,
    allowedSymbols: effectiveAllowedSymbols,
  };

  const intentForRisk: RiskOrderIntent =
    resolvedClientOrderId !== null &&
    explicitKey === undefined &&
    intent &&
    typeof intent === 'object'
      ? { ...intent, idempotencyKey: resolvedClientOrderId }
      : intent;

  const riskVerdict: RiskEvaluationVerdict = evaluateRisk({
    intent: intentForRisk,
    account,
    market,
    config: effectiveRiskConfig,
    emergencyStop: input.emergencyStop,
    nowUtcMs: safeNowUtcMs,
    ...(input.knownIdempotencyKeys !== undefined
      ? { knownIdempotencyKeys: input.knownIdempotencyKeys }
      : {}),
  });

  // 1. E-Stop invariant (auto-disarms if armed)
  const eStopActive = !input.emergencyStop || isEmergencyStopEngaged(input.emergencyStop);
  if (eStopActive) {
    addBlockReason(blockReasons, 'E_STOP_ACTIVE');
    addDisarmReason(disarmReasons, 'E_STOP_ACTIVE');
  }
  checks.push({
    rule: 'TURBO_E_STOP',
    passed: !eStopActive,
    reasonCode: eStopActive ? 'E_STOP_ACTIVE' : null,
    autoDisarm: eStopActive,
    actual: eStopActive ? 'ENGAGED' : 'DISARMED',
    limit: 'DISARMED',
  });

  // 2. Execution target & LIVE_TRADING_ENABLED gate (auto-disarms if armed)
  const targetForGate = parsedPolicy.success ? policy.executionTarget : intent?.executionTarget;
  const targetLocked =
    (targetForGate === 'live' &&
      (!baseRiskConfig.liveTradingEnabled || !baseRiskConfig.autoTradingGate)) ||
    (targetForGate === 'testnet' && !baseRiskConfig.testnetTradingEnabled) ||
    (intent?.executionTarget === 'live' &&
      (!baseRiskConfig.liveTradingEnabled || !baseRiskConfig.autoTradingGate));
  if (targetLocked) {
    addBlockReason(blockReasons, 'LIVE_LOCKED');
    addDisarmReason(disarmReasons, 'LIVE_LOCKED');
  }
  checks.push({
    rule: 'TURBO_EXECUTION_GATE',
    passed: !targetLocked,
    reasonCode: targetLocked ? 'LIVE_LOCKED' : null,
    autoDisarm: targetLocked,
    actual: targetLocked ? 'LOCKED' : String(targetForGate ?? 'UNKNOWN').toUpperCase(),
    limit: targetForGate === 'live' ? 'LIVE_ENABLED_AND_ARMED' : 'TESTNET_ENABLED',
  });

  // 3. Unresolved UNKNOWN broker order lock (auto-disarms if armed)
  const unknownLock = baseRiskConfig.unknownOrderLockActive;
  if (unknownLock) {
    addBlockReason(blockReasons, 'UNKNOWN_ORDER_LOCK');
    addDisarmReason(disarmReasons, 'UNKNOWN_ORDER_LOCK');
  }
  checks.push({
    rule: 'TURBO_UNKNOWN_ORDER_LOCK',
    passed: !unknownLock,
    reasonCode: unknownLock ? 'UNKNOWN_ORDER_LOCK' : null,
    autoDisarm: unknownLock,
    actual: unknownLock ? 'LOCKED' : 'CLEAR',
    limit: 'CLEAR',
  });

  // 4. Phase 8 -> Phase 9 Soak-Gate attestation (auto-disarms if armed)
  const soakSatisfied = parsedPolicy.success && isTurboSoakGateSatisfied(policy.soakGate);
  if (!soakSatisfied) {
    addBlockReason(blockReasons, 'SOAK_GATE_UNMET');
    addDisarmReason(disarmReasons, 'SOAK_GATE_UNMET');
  }
  checks.push({
    rule: 'TURBO_SOAK_GATE',
    passed: soakSatisfied,
    reasonCode: soakSatisfied ? null : 'SOAK_GATE_UNMET',
    autoDisarm: !soakSatisfied,
    actual: soakSatisfied
      ? `SATISFIED (${policy.soakGate.soakDaysCompleted}d/${policy.soakGate.completedApprovalTrades}t)`
      : 'UNMET',
    limit: `>=${MIN_TURBO_SOAK_DAYS}d & >=${MIN_TURBO_SOAK_APPROVAL_TRADES} approval trades & 0 anomalies`,
  });

  // 5. Strategy hash drift & policy hash pin check (auto-disarms if armed)
  const policyHashMismatch =
    armingState.pinnedPolicyHash !== null && armingState.pinnedPolicyHash !== policyHash;
  const strategyDrifted =
    !parsedPolicy.success ||
    !parsedStrategy.success ||
    !parsedSignal.success ||
    !parsedIntent.success ||
    !activeStrategy.isEnabled ||
    activeStrategy.strategyId !== policy.pinnedStrategyId.trim() ||
    activeStrategy.strategyVersion !== policy.pinnedStrategyVersion ||
    activeStrategy.strategyHash !== policy.pinnedStrategyHash ||
    signal.strategyId !== policy.pinnedStrategyId.trim() ||
    signal.strategyVersion !== policy.pinnedStrategyVersion ||
    signal.strategyHash !== policy.pinnedStrategyHash ||
    intent.strategyId.trim() !== policy.pinnedStrategyId.trim() ||
    policyHashMismatch;
  if (strategyDrifted) {
    addBlockReason(blockReasons, 'STRATEGY_HASH_DRIFT');
    addDisarmReason(disarmReasons, 'STRATEGY_HASH_DRIFT');
  }
  checks.push({
    rule: 'TURBO_STRATEGY_PIN',
    passed: !strategyDrifted,
    reasonCode: strategyDrifted ? 'STRATEGY_HASH_DRIFT' : null,
    autoDisarm: strategyDrifted,
    actual: strategyDrifted
      ? 'DRIFT_DETECTED'
      : `${activeStrategy.strategyId}@v${activeStrategy.strategyVersion}`,
    limit: parsedPolicy.success
      ? `${policy.pinnedStrategyId.trim()}@v${policy.pinnedStrategyVersion}`
      : 'PINNED_STRATEGY',
  });

  // 6. Feed health, clock drift, and mock-feed mismatch check (auto-disarms if armed)
  const feedAgeMs =
    parsedMarket.success && nowValid
      ? safeNowUtcMs - market.lastFeedUpdateUtcMs
      : Number.POSITIVE_INFINITY;
  const mockMismatch =
    !parsedProvenance.success ||
    (provenance.isMock && (targetForGate === 'live' || !provenance.allowMockForTestnet));
  const feedDegraded =
    !parsedMarket.success ||
    !nowValid ||
    market.feedState !== 'HEALTHY' ||
    marketSymbolUpper !== signalSymbolUpper ||
    feedAgeMs < 0 ||
    feedAgeMs > baseRiskConfig.maxFeedStalenessMs ||
    !Number.isFinite(market.clockDriftMs) ||
    market.clockDriftMs > baseRiskConfig.maxClockDriftMs ||
    mockMismatch ||
    riskVerdict.vetoReasons.includes('STALE_MARKET_DATA');
  if (feedDegraded) {
    addBlockReason(blockReasons, 'FEED_DEGRADED');
    addDisarmReason(disarmReasons, 'FEED_DEGRADED');
  }
  checks.push({
    rule: 'TURBO_FEED_INTEGRITY',
    passed: !feedDegraded,
    reasonCode: feedDegraded ? 'FEED_DEGRADED' : null,
    autoDisarm: feedDegraded,
    actual: !parsedMarket.success
      ? 'INVALID'
      : `${market.feedState} (mock=${String(provenance?.isMock)}, age=${Number.isFinite(feedAgeMs) ? feedAgeMs : 'INF'}ms)`,
    limit: `HEALTHY & non-mock (age<=${baseRiskConfig.maxFeedStalenessMs}ms)`,
  });

  // 7. Arming TTL expiration (auto-disarms if armed)
  const ttlExpired =
    armingState.status === 'ARMED' &&
    (!nowValid ||
      armingState.armedAtUtc === null ||
      armingState.expiresAtUtc === null ||
      safeNowUtcMs < armingState.armedAtUtc ||
      safeNowUtcMs >= armingState.expiresAtUtc);
  if (ttlExpired) {
    addBlockReason(blockReasons, 'TTL_EXPIRED');
    addDisarmReason(disarmReasons, 'TTL_EXPIRED');
  }
  checks.push({
    rule: 'TURBO_ARM_TTL',
    passed: !ttlExpired,
    reasonCode: ttlExpired ? 'TTL_EXPIRED' : null,
    autoDisarm: ttlExpired,
    actual: ttlExpired ? 'EXPIRED' : 'WITHIN_TTL',
    limit: armingState.expiresAtUtc !== null ? `< ${armingState.expiresAtUtc}` : 'ARMED_TTL',
  });

  // 8. Daily loss & drawdown breaker (auto-disarms if armed)
  const effectiveMaxDailyLossPct = parsedPolicy.success
    ? Math.min(baseRiskConfig.maxDailyLossPct, policy.maxDailyLossPct)
    : baseRiskConfig.maxDailyLossPct;
  const dailyLossBreached =
    !parsedAccount.success ||
    !Number.isFinite(account.dailyLossPct) ||
    pctToPpm(account.dailyLossPct) >= pctToPpm(effectiveMaxDailyLossPct) ||
    riskVerdict.vetoReasons.includes('MAX_DRAWDOWN');
  if (dailyLossBreached) {
    addBlockReason(blockReasons, 'DAILY_LOSS_CAP');
    addDisarmReason(disarmReasons, 'DAILY_LOSS_CAP');
  }
  checks.push({
    rule: 'TURBO_DAILY_LOSS_CAP',
    passed: !dailyLossBreached,
    reasonCode: dailyLossBreached ? 'DAILY_LOSS_CAP' : null,
    autoDisarm: dailyLossBreached,
    actual: `${parsedAccount.success ? account.dailyLossPct : 'INVALID'}%`,
    limit: `< ${effectiveMaxDailyLossPct}%`,
  });

  // 9. Consecutive loss / Tilt breaker (auto-disarms if armed)
  const effectiveMaxConsecutiveLosses = parsedPolicy.success
    ? Math.min(baseRiskConfig.tiltConsecutiveLosses, policy.maxConsecutiveLosses)
    : baseRiskConfig.tiltConsecutiveLosses;
  const tiltCooldownActive =
    parsedAccount.success &&
    account.tiltCooldownUntilUtcMs !== null &&
    nowValid &&
    safeNowUtcMs < account.tiltCooldownUntilUtcMs;
  const consecutiveLossBreached =
    !parsedAccount.success ||
    account.tiltLocked ||
    tiltCooldownActive ||
    account.consecutiveLosses >= effectiveMaxConsecutiveLosses ||
    riskVerdict.vetoReasons.includes('TILT_LOCKOUT');
  if (consecutiveLossBreached) {
    addBlockReason(blockReasons, 'CONSECUTIVE_LOSS_BREAKER');
    addDisarmReason(disarmReasons, 'CONSECUTIVE_LOSS_BREAKER');
  }
  checks.push({
    rule: 'TURBO_CONSECUTIVE_LOSS_BREAKER',
    passed: !consecutiveLossBreached,
    reasonCode: consecutiveLossBreached ? 'CONSECUTIVE_LOSS_BREAKER' : null,
    autoDisarm: consecutiveLossBreached,
    actual: parsedAccount.success
      ? `losses=${account.consecutiveLosses}, tilt=${String(account.tiltLocked)}`
      : 'INVALID',
    limit: `< ${effectiveMaxConsecutiveLosses} consecutive losses`,
  });

  // 10. Daily order count cap (auto-disarms if armed)
  const turboOrdersToday = nowValid ? resolveDailyTurboOrders(armingState, safeNowUtcMs) : 0;
  const ordersToday = parsedAccount.success
    ? Math.max(turboOrdersToday, account.dailyTradeCount)
    : turboOrdersToday;
  const effectiveMaxOrdersPerDay = parsedPolicy.success
    ? Math.min(baseRiskConfig.maxDailyTrades, policy.maxOrdersPerDay)
    : baseRiskConfig.maxDailyTrades;
  const dailyOrderCapReached = ordersToday >= effectiveMaxOrdersPerDay;
  if (dailyOrderCapReached) {
    addBlockReason(blockReasons, 'DAILY_ORDER_CAP');
    addDisarmReason(disarmReasons, 'DAILY_ORDER_CAP');
  }
  checks.push({
    rule: 'TURBO_DAILY_ORDER_CAP',
    passed: !dailyOrderCapReached,
    reasonCode: dailyOrderCapReached ? 'DAILY_ORDER_CAP' : null,
    autoDisarm: dailyOrderCapReached,
    actual: String(ordersToday),
    limit: `< ${effectiveMaxOrdersPerDay}`,
  });

  // 11. Arming state check (non-disarming: must be ARMED)
  const isArmed = parsedArming.success && armingState.status === 'ARMED';
  if (!isArmed) {
    addBlockReason(blockReasons, 'TURBO_NOT_ARMED');
  }
  checks.push({
    rule: 'TURBO_ARMED_STATUS',
    passed: isArmed,
    reasonCode: isArmed ? null : 'TURBO_NOT_ARMED',
    autoDisarm: false,
    actual: armingState.status,
    limit: 'ARMED',
  });

  // 12. Symbol allowlist check (non-disarming)
  const symbolAllowed =
    parsedPolicy.success &&
    parsedSignal.success &&
    parsedIntent.success &&
    signalSymbolUpper.length > 0 &&
    signalSymbolUpper === intentSymbolUpper &&
    normalizedAllowedSymbols.includes(signalSymbolUpper);
  if (!symbolAllowed) {
    addBlockReason(blockReasons, 'SYMBOL_NOT_ALLOWED');
  }
  checks.push({
    rule: 'TURBO_ALLOWED_SYMBOL',
    passed: symbolAllowed,
    reasonCode: symbolAllowed ? null : 'SYMBOL_NOT_ALLOWED',
    autoDisarm: false,
    actual: signalSymbolUpper || 'UNKNOWN',
    limit: normalizedAllowedSymbols.join(', ') || 'NON_EMPTY',
  });

  // 13. Timeframe allowlist check (non-disarming)
  const timeframeAllowed =
    parsedPolicy.success &&
    parsedSignal.success &&
    policy.allowedTimeframes.includes(signal.timeframe);
  if (!timeframeAllowed) {
    addBlockReason(blockReasons, 'TIMEFRAME_NOT_ALLOWED');
  }
  checks.push({
    rule: 'TURBO_ALLOWED_TIMEFRAME',
    passed: timeframeAllowed,
    reasonCode: timeframeAllowed ? null : 'TIMEFRAME_NOT_ALLOWED',
    autoDisarm: false,
    actual: parsedSignal.success ? signal.timeframe : 'INVALID',
    limit: parsedPolicy.success ? policy.allowedTimeframes.join(', ') : 'VALID',
  });

  // 14. Setup minimum grade check (non-disarming; SKIP always fails)
  const gradeAllowed =
    parsedPolicy.success &&
    parsedSignal.success &&
    GRADE_RANK[signal.grade] >= minGradeRank(policy.minGrade);
  if (!gradeAllowed) {
    addBlockReason(blockReasons, 'GRADE_BELOW_MIN');
  }
  checks.push({
    rule: 'TURBO_MIN_GRADE',
    passed: gradeAllowed,
    reasonCode: gradeAllowed ? null : 'GRADE_BELOW_MIN',
    autoDisarm: false,
    actual: parsedSignal.success ? signal.grade : 'INVALID',
    limit: `>= ${parsedPolicy.success ? policy.minGrade : 'A'}`,
  });

  // 15. Per-symbol cooldown check (non-disarming)
  const lastSymbolOrderAtUtc = signalSymbolUpper
    ? armingState.lastOrderAtUtcBySymbol[signalSymbolUpper]
    : undefined;
  const cooldownMs = parsedPolicy.success ? policy.cooldownMinutes * MS_PER_MINUTE : 0;
  const cooldownViolated =
    lastSymbolOrderAtUtc !== undefined &&
    (!nowValid ||
      safeNowUtcMs < lastSymbolOrderAtUtc ||
      safeNowUtcMs - lastSymbolOrderAtUtc < cooldownMs);
  if (cooldownViolated) {
    addBlockReason(blockReasons, 'SYMBOL_COOLDOWN_ACTIVE');
  }
  checks.push({
    rule: 'TURBO_SYMBOL_COOLDOWN',
    passed: !cooldownViolated,
    reasonCode: cooldownViolated ? 'SYMBOL_COOLDOWN_ACTIVE' : null,
    autoDisarm: false,
    actual:
      lastSymbolOrderAtUtc !== undefined && nowValid
        ? `${safeNowUtcMs - lastSymbolOrderAtUtc}ms`
        : 'NONE',
    limit: `>= ${cooldownMs}ms`,
  });

  // 16. Input integrity, target alignment & zero-lookahead check
  const targetMismatch =
    parsedPolicy.success &&
    parsedIntent.success &&
    intent.executionTarget !== policy.executionTarget;
  const lookaheadDetected =
    parsedSignal.success && nowValid && signal.confirmedAtUtc > safeNowUtcMs;
  const explicitKeyMalformed =
    explicitKey !== undefined && !ClientOrderIdSchema.safeParse(explicitKey).success;
  const inputInvalid = !schemaValid || targetMismatch || lookaheadDetected || explicitKeyMalformed;
  if (inputInvalid) {
    addBlockReason(blockReasons, 'INVALID_INPUT');
  }
  checks.push({
    rule: 'TURBO_INPUT_INTEGRITY',
    passed: !inputInvalid,
    reasonCode: inputInvalid ? 'INVALID_INPUT' : null,
    autoDisarm: false,
    actual: inputInvalid ? 'INVALID' : 'VALID',
    limit: 'VALID_ZERO_LOOKAHEAD',
  });

  // 17. Phase 8 Risk Engine composition (Turbo can NEVER weaken a Phase 8 veto)
  const riskAllowed = riskVerdict.verdict === 'ALLOWED';
  if (!riskAllowed) {
    addBlockReason(blockReasons, 'RISK_ENGINE_VETO');
  }
  checks.push({
    rule: 'PHASE_8_RISK_ENGINE',
    passed: riskAllowed,
    reasonCode: riskAllowed ? null : 'RISK_ENGINE_VETO',
    autoDisarm: false,
    actual: riskAllowed ? 'ALLOWED' : `VETOED (${riskVerdict.vetoReasons.join(', ')})`,
    limit: 'ALLOWED',
  });

  const shouldAutoDisarm =
    parsedArming.success && armingState.status === 'ARMED' && disarmReasons.length > 0;
  const primaryDisarmReason: TurboDisarmReason | null = shouldAutoDisarm
    ? (disarmReasons[0] ?? null)
    : null;

  const nextArmingState: TurboArmingState = shouldAutoDisarm
    ? TurboArmingStateSchema.parse({
        ...armingState,
        status: 'AUTO_DISARMED',
        disarmedAtUtc: safeNowUtcMs,
        disarmReason: primaryDisarmReason,
        sequence: armingState.sequence + 1,
      })
    : armingState;

  const verdict =
    blockReasons.length === 0 && riskAllowed && !shouldAutoDisarm ? 'ALLOW_AUTO_DISPATCH' : 'BLOCK';

  return TurboEvaluationVerdictSchema.parse({
    verdict,
    autoDisarm: shouldAutoDisarm,
    disarmReason: primaryDisarmReason,
    blockReasons,
    riskVetoes: riskVerdict.vetoReasons,
    policyHash,
    clientOrderId: resolvedClientOrderId,
    checks,
    riskVerdict,
    nextArmingState,
    evaluatedAtUtc: safeNowUtcMs,
  });
}
