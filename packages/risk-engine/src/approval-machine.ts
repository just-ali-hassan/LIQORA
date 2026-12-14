import {
  ApprovalTicketSchema,
  ClientOrderIdSchema,
  DEFAULT_RISK_ENGINE_CONFIG,
  UlidSchema,
  type ApprovalTicket,
  type ApprovalTicketStatus,
  type ClientOrderId,
  type DecimalString,
  type EmergencyStopState,
  type ExecutionOrderSide,
  type ExecutionOrderType,
  type ExecutionTarget,
  type RiskAccountSnapshot,
  type RiskEngineConfig,
  type RiskEvaluationVerdict,
  type RiskMarketSnapshot,
  type RiskOrderIntent,
  type RiskVetoCode,
  type Ulid,
} from '@liqora/contracts';
import {
  INTERNAL_RISK_SCALE,
  canonicalizeJson,
  formatScaledBigInt,
  sha256Hex,
  tryParseDecimalToScaledBigInt,
} from './decimal.js';
import { isEmergencyStopEngaged } from './estop.js';
import { evaluateRisk } from './risk-evaluator.js';

export const DEFAULT_APPROVAL_TTL_MS = 30_000;

export interface ApprovalHashPayload {
  readonly idempotencyKey: ClientOrderId;
  readonly signalId: string | null;
  readonly strategyId: string;
  readonly symbol: string;
  readonly side: ExecutionOrderSide;
  readonly orderType: ExecutionOrderType;
  readonly entryPrice: DecimalString;
  readonly stopLoss: DecimalString;
  readonly takeProfit: DecimalString;
  readonly quantity: DecimalString;
  readonly executionTarget: ExecutionTarget;
}

/**
 * Computes the immutable SHA-256 `approvalHash` over canonical order & target fields.
 * Any modification to price, SL, TP, quantity, symbol, side, target, or idempotencyKey invalidates the hash.
 */
export function computeApprovalHash(payload: ApprovalHashPayload): string {
  const canonical = canonicalizeJson({
    idempotencyKey: payload.idempotencyKey,
    signalId: payload.signalId ?? null,
    strategyId: payload.strategyId.trim(),
    symbol: payload.symbol.trim().toUpperCase(),
    side: payload.side,
    orderType: payload.orderType,
    entryPrice: payload.entryPrice.trim(),
    stopLoss: payload.stopLoss.trim(),
    takeProfit: payload.takeProfit.trim(),
    quantity: payload.quantity.trim(),
    executionTarget: payload.executionTarget,
  });
  return sha256Hex(canonical);
}

export function verifyTicketApprovalHash(
  ticket: ApprovalTicket,
  expectedHash?: string,
): { readonly valid: boolean; readonly recomputedHash: string; readonly reason: string | null } {
  const recomputedHash = computeApprovalHash({
    idempotencyKey: ticket.idempotencyKey,
    signalId: ticket.signalId,
    strategyId: ticket.strategyId,
    symbol: ticket.symbol,
    side: ticket.side,
    orderType: ticket.orderType,
    entryPrice: ticket.entryPrice,
    stopLoss: ticket.stopLoss,
    takeProfit: ticket.takeProfit,
    quantity: ticket.quantity,
    executionTarget: ticket.executionTarget,
  });

  if (ticket.approvalHash !== recomputedHash) {
    return {
      valid: false,
      recomputedHash,
      reason: 'Ticket fields tampered: approvalHash does not match ticket payload.',
    };
  }
  if (expectedHash !== undefined && expectedHash !== recomputedHash) {
    return {
      valid: false,
      recomputedHash,
      reason: 'Provided approvalHash does not match canonical ticket hash.',
    };
  }
  return { valid: true, recomputedHash, reason: null };
}

export interface CreateApprovalTicketInput {
  readonly id: Ulid;
  readonly intent: RiskOrderIntent & { readonly idempotencyKey: ClientOrderId };
  readonly account: RiskAccountSnapshot;
  readonly market: RiskMarketSnapshot;
  readonly config?: Partial<RiskEngineConfig>;
  readonly emergencyStop: EmergencyStopState;
  readonly nowUtcMs: number;
  readonly ttlMs?: number;
  readonly existingTicketsByIdempotencyKey?: ReadonlyMap<string, ApprovalTicket>;
}

export type CreateApprovalTicketResult =
  | {
      readonly ok: true;
      readonly idempotentReplay: boolean;
      readonly ticket: ApprovalTicket;
      readonly verdict: RiskEvaluationVerdict;
    }
  | {
      readonly ok: false;
      readonly idempotentReplay: false;
      readonly errorCode: RiskVetoCode | 'VALIDATION_ERROR';
      readonly message: string;
      readonly vetoReasons: readonly RiskVetoCode[];
      readonly verdict: RiskEvaluationVerdict | null;
      readonly ticket: null;
    };

function sameIntentCore(existing: ApprovalTicket, intent: RiskOrderIntent): boolean {
  return (
    existing.signalId === (intent.signalId ?? null) &&
    existing.strategyId === intent.strategyId.trim() &&
    existing.symbol === intent.symbol.trim().toUpperCase() &&
    existing.side === intent.side &&
    existing.orderType === intent.orderType &&
    existing.entryPrice === intent.entryPrice.trim() &&
    existing.stopLoss === intent.stopLoss.trim() &&
    existing.takeProfit === intent.takeProfit.trim() &&
    existing.executionTarget === intent.executionTarget
  );
}

/**
 * Evaluates deterministic risk and, if `ALLOWED`, creates a `PENDING` human-approval ticket
 * bound to an immutable `approvalHash` and strict TTL.
 */
export function createApprovalTicket(input: CreateApprovalTicketInput): CreateApprovalTicketResult {
  if (!UlidSchema.safeParse(input.id).success) {
    return {
      ok: false,
      idempotentReplay: false,
      errorCode: 'VALIDATION_ERROR',
      message: 'Approval ticket id must be a valid ULID.',
      vetoReasons: [],
      verdict: null,
      ticket: null,
    };
  }

  if (!ClientOrderIdSchema.safeParse(input.intent.idempotencyKey).success) {
    return {
      ok: false,
      idempotentReplay: false,
      errorCode: 'DUPLICATE_IDEMPOTENCY_KEY',
      message: 'idempotencyKey must match lq-<ULID>.',
      vetoReasons: ['DUPLICATE_IDEMPOTENCY_KEY'],
      verdict: null,
      ticket: null,
    };
  }

  if (!Number.isInteger(input.nowUtcMs) || input.nowUtcMs < 0) {
    return {
      ok: false,
      idempotentReplay: false,
      errorCode: 'STALE_MARKET_DATA',
      message: 'nowUtcMs must be a valid non-negative UTC integer.',
      vetoReasons: ['STALE_MARKET_DATA'],
      verdict: null,
      ticket: null,
    };
  }

  const existing = input.existingTicketsByIdempotencyKey?.get(input.intent.idempotencyKey);
  if (existing) {
    if (sameIntentCore(existing, input.intent)) {
      const replayVerdict = evaluateRisk({
        intent: {
          ...input.intent,
          requestedQty: existing.quantity,
        },
        account: input.account,
        market: input.market,
        ...(input.config !== undefined ? { config: input.config } : {}),
        emergencyStop: input.emergencyStop,
        nowUtcMs: input.nowUtcMs,
      });
      return {
        ok: true,
        idempotentReplay: true,
        ticket: existing,
        verdict: replayVerdict,
      };
    }
    return {
      ok: false,
      idempotentReplay: false,
      errorCode: 'DUPLICATE_IDEMPOTENCY_KEY',
      message: 'Idempotency key already bound to a different order payload.',
      vetoReasons: ['DUPLICATE_IDEMPOTENCY_KEY'],
      verdict: null,
      ticket: null,
    };
  }

  const verdict = evaluateRisk({
    intent: input.intent,
    account: input.account,
    market: input.market,
    ...(input.config !== undefined ? { config: input.config } : {}),
    emergencyStop: input.emergencyStop,
    nowUtcMs: input.nowUtcMs,
  });

  if (verdict.verdict !== 'ALLOWED') {
    return {
      ok: false,
      idempotentReplay: false,
      errorCode: verdict.vetoReasons[0] ?? 'INVALID_SL_TP',
      message: `Risk Engine vetoed approval ticket creation: ${verdict.vetoReasons.join(', ')}`,
      vetoReasons: verdict.vetoReasons,
      verdict,
      ticket: null,
    };
  }

  const defaultTtl = input.config?.approvalTtlMs ?? DEFAULT_APPROVAL_TTL_MS;
  const ttlMs = input.ttlMs ?? defaultTtl;
  if (!Number.isInteger(ttlMs) || ttlMs <= 0 || ttlMs > 300_000) {
    return {
      ok: false,
      idempotentReplay: false,
      errorCode: 'VALIDATION_ERROR',
      message: 'Approval TTL must be a positive integer <= 300000ms.',
      vetoReasons: [],
      verdict,
      ticket: null,
    };
  }

  const normalizedSymbol = input.intent.symbol.trim().toUpperCase();
  const normalizedEntry = input.intent.entryPrice.trim();
  const normalizedSl = input.intent.stopLoss.trim();
  const normalizedTp = input.intent.takeProfit.trim();

  const approvalHash = computeApprovalHash({
    idempotencyKey: input.intent.idempotencyKey,
    signalId: input.intent.signalId ?? null,
    strategyId: input.intent.strategyId.trim(),
    symbol: normalizedSymbol,
    side: input.intent.side,
    orderType: input.intent.orderType,
    entryPrice: normalizedEntry,
    stopLoss: normalizedSl,
    takeProfit: normalizedTp,
    quantity: verdict.recommendedQty,
    executionTarget: input.intent.executionTarget,
  });

  const ticket = ApprovalTicketSchema.parse({
    id: input.id,
    idempotencyKey: input.intent.idempotencyKey,
    signalId: input.intent.signalId ?? null,
    strategyId: input.intent.strategyId.trim(),
    symbol: normalizedSymbol,
    side: input.intent.side,
    orderType: input.intent.orderType,
    entryPrice: normalizedEntry,
    stopLoss: normalizedSl,
    takeProfit: normalizedTp,
    quantity: verdict.recommendedQty,
    riskAmount: verdict.riskAmount,
    riskPercent: verdict.riskPercent,
    executionTarget: input.intent.executionTarget,
    status: 'PENDING',
    createdAtUtc: input.nowUtcMs,
    expiresAtUtc: input.nowUtcMs + ttlMs,
    approvedAtUtc: null,
    dispatchedAtUtc: null,
    terminalAtUtc: null,
    decisionReason: null,
    filledQuantity: '0',
    brokerOrderId: null,
    riskSnapshot: verdict.riskSnapshot,
    approvalHash,
  });

  return {
    ok: true,
    idempotentReplay: false,
    ticket,
    verdict,
  };
}

export type ApprovalTransitionCommand =
  | {
      readonly action: 'APPROVE';
      readonly expectedApprovalHash: string;
      readonly idempotencyKey: ClientOrderId;
      readonly nowUtcMs: number;
      readonly account: RiskAccountSnapshot;
      readonly market: RiskMarketSnapshot;
      readonly config?: Partial<RiskEngineConfig>;
      readonly emergencyStop: EmergencyStopState;
      readonly priceScale?: number;
      readonly qtyScale?: number;
      readonly moneyScale?: number;
    }
  | {
      readonly action: 'DISPATCH';
      readonly expectedApprovalHash: string;
      readonly idempotencyKey: ClientOrderId;
      readonly nowUtcMs: number;
      readonly config?: Partial<RiskEngineConfig>;
      readonly emergencyStop: EmergencyStopState;
    }
  | {
      readonly action: 'RECORD_FILL';
      readonly filledQuantity: DecimalString;
      readonly brokerOrderId?: string | null;
      readonly nowUtcMs: number;
      readonly isFinal: boolean;
      readonly qtyScale?: number;
    }
  | {
      readonly action: 'REJECT';
      readonly reason: string;
      readonly nowUtcMs: number;
    }
  | {
      readonly action: 'CANCEL';
      readonly reason: string;
      readonly nowUtcMs: number;
    }
  | {
      readonly action: 'EXPIRE';
      readonly nowUtcMs: number;
    };

export type ApprovalTransitionErrorCode =
  | 'E_STOP_ACTIVE'
  | 'LIVE_LOCKED'
  | 'APPROVAL_REQUIRED'
  | 'APPROVAL_EXPIRED'
  | 'APPROVAL_HASH_MISMATCH'
  | 'DUPLICATE_IDEMPOTENCY_KEY'
  | 'INVALID_TRANSITION'
  | 'RISK_VETOED'
  | 'VALIDATION_ERROR';

export type ApprovalTransitionResult =
  | {
      readonly ok: true;
      readonly idempotentReplay: boolean;
      readonly ticket: ApprovalTicket;
      readonly verdict?: RiskEvaluationVerdict;
    }
  | {
      readonly ok: false;
      readonly idempotentReplay: false;
      readonly errorCode: ApprovalTransitionErrorCode;
      readonly message: string;
      readonly vetoReasons: readonly RiskVetoCode[];
      readonly ticket: ApprovalTicket;
      readonly verdict?: RiskEvaluationVerdict;
    };

const TERMINAL_STATUSES: ReadonlySet<ApprovalTicketStatus> = new Set([
  'FILLED',
  'REJECTED',
  'EXPIRED',
  'CANCELLED',
]);

function checkTargetGate(
  ticket: ApprovalTicket,
  rawConfig: Partial<RiskEngineConfig> | undefined,
): boolean {
  const cfg = {
    ...DEFAULT_RISK_ENGINE_CONFIG,
    ...(rawConfig ?? {}),
  };
  if (cfg.unknownOrderLockActive) {
    return false;
  }
  if (ticket.executionTarget === 'live') {
    return cfg.liveTradingEnabled && cfg.autoTradingGate;
  }
  return cfg.testnetTradingEnabled;
}

/**
 * Pure monotonic Approval State Machine (`PENDING -> APPROVED -> DISPATCHED -> FILLED / PARTIAL / REJECTED / EXPIRED / CANCELLED`).
 * Enforces mandatory human approval, immutable `approvalHash` verification, TTL expiry,
 * `lq-<ULID>` idempotency, `LIVE_LOCKED` isolation, and unbypassable E-Stop preemption.
 */
export function transitionApprovalTicket(
  ticket: ApprovalTicket,
  command: ApprovalTransitionCommand,
): ApprovalTransitionResult {
  if (!Number.isInteger(command.nowUtcMs) || command.nowUtcMs < 0) {
    return {
      ok: false,
      idempotentReplay: false,
      errorCode: 'VALIDATION_ERROR',
      message: 'nowUtcMs must be a non-negative UTC integer.',
      vetoReasons: [],
      ticket,
    };
  }

  // Always check ticket integrity first
  const hashCheck = verifyTicketApprovalHash(
    ticket,
    command.action === 'APPROVE' || command.action === 'DISPATCH'
      ? command.expectedApprovalHash
      : undefined,
  );
  if (!hashCheck.valid) {
    return {
      ok: false,
      idempotentReplay: false,
      errorCode: 'APPROVAL_HASH_MISMATCH',
      message: hashCheck.reason ?? 'Approval hash verification failed.',
      vetoReasons: ['INVALID_SL_TP'],
      ticket,
    };
  }

  switch (command.action) {
    case 'APPROVE': {
      // Unbypassable E-Stop veto
      if (isEmergencyStopEngaged(command.emergencyStop)) {
        return {
          ok: false,
          idempotentReplay: false,
          errorCode: 'E_STOP_ACTIVE',
          message: 'Emergency Stop is engaged; approval vetoed.',
          vetoReasons: ['E_STOP_ACTIVE'],
          ticket,
        };
      }

      // Idempotency key validation
      if (
        !ClientOrderIdSchema.safeParse(command.idempotencyKey).success ||
        command.idempotencyKey !== ticket.idempotencyKey
      ) {
        return {
          ok: false,
          idempotentReplay: false,
          errorCode: 'DUPLICATE_IDEMPOTENCY_KEY',
          message: 'Idempotency key mismatch for approval request.',
          vetoReasons: ['DUPLICATE_IDEMPOTENCY_KEY'],
          ticket,
        };
      }

      // Live/Testnet lock check
      if (!checkTargetGate(ticket, command.config)) {
        return {
          ok: false,
          idempotentReplay: false,
          errorCode: 'LIVE_LOCKED',
          message: `Execution target '${ticket.executionTarget}' is locked.`,
          vetoReasons: ['LIVE_LOCKED'],
          ticket,
        };
      }

      // Exact idempotent replay if already APPROVED (and still within TTL)
      if (ticket.status === 'APPROVED') {
        if (command.nowUtcMs > ticket.expiresAtUtc) {
          const expiredTicket = ApprovalTicketSchema.parse({
            ...ticket,
            status: 'EXPIRED',
            terminalAtUtc: command.nowUtcMs,
            decisionReason: 'Approval ticket TTL expired.',
          });
          return {
            ok: false,
            idempotentReplay: false,
            errorCode: 'APPROVAL_EXPIRED',
            message: 'Approval ticket expired before dispatch.',
            vetoReasons: ['STALE_MARKET_DATA'],
            ticket: expiredTicket,
          };
        }
        return {
          ok: true,
          idempotentReplay: true,
          ticket,
        };
      }

      if (ticket.status !== 'PENDING') {
        return {
          ok: false,
          idempotentReplay: false,
          errorCode: 'INVALID_TRANSITION',
          message: `Cannot approve ticket in '${ticket.status}' status.`,
          vetoReasons: [],
          ticket,
        };
      }

      // Strict TTL expiration check
      if (command.nowUtcMs > ticket.expiresAtUtc) {
        const expiredTicket = ApprovalTicketSchema.parse({
          ...ticket,
          status: 'EXPIRED',
          terminalAtUtc: command.nowUtcMs,
          decisionReason: 'Approval ticket TTL expired.',
        });
        return {
          ok: false,
          idempotentReplay: false,
          errorCode: 'APPROVAL_EXPIRED',
          message: 'Approval ticket TTL expired; approval rejected.',
          vetoReasons: ['STALE_MARKET_DATA'],
          ticket: expiredTicket,
        };
      }

      // Re-run deterministic Risk Engine against live state at human approval time
      const verdict = evaluateRisk({
        intent: {
          signalId: ticket.signalId,
          strategyId: ticket.strategyId,
          symbol: ticket.symbol,
          side: ticket.side,
          orderType: ticket.orderType,
          entryPrice: ticket.entryPrice,
          stopLoss: ticket.stopLoss,
          takeProfit: ticket.takeProfit,
          requestedQty: ticket.quantity,
          executionTarget: ticket.executionTarget,
          priceScale: command.priceScale ?? 2,
          qtyScale: command.qtyScale ?? 4,
          moneyScale: command.moneyScale ?? 2,
        },
        account: command.account,
        market: command.market,
        ...(command.config !== undefined ? { config: command.config } : {}),
        emergencyStop: command.emergencyStop,
        nowUtcMs: command.nowUtcMs,
      });

      if (verdict.verdict !== 'ALLOWED') {
        return {
          ok: false,
          idempotentReplay: false,
          errorCode: 'RISK_VETOED',
          message: `Final risk re-check vetoed approval: ${verdict.vetoReasons.join(', ')}`,
          vetoReasons: verdict.vetoReasons,
          ticket,
          verdict,
        };
      }

      const approvedTicket = ApprovalTicketSchema.parse({
        ...ticket,
        status: 'APPROVED',
        approvedAtUtc: command.nowUtcMs,
        riskSnapshot: verdict.riskSnapshot,
      });

      return {
        ok: true,
        idempotentReplay: false,
        ticket: approvedTicket,
        verdict,
      };
    }

    case 'DISPATCH': {
      // Unbypassable E-Stop veto at dispatch boundary
      if (isEmergencyStopEngaged(command.emergencyStop)) {
        return {
          ok: false,
          idempotentReplay: false,
          errorCode: 'E_STOP_ACTIVE',
          message: 'Emergency Stop is engaged; dispatch vetoed.',
          vetoReasons: ['E_STOP_ACTIVE'],
          ticket,
        };
      }

      if (
        !ClientOrderIdSchema.safeParse(command.idempotencyKey).success ||
        command.idempotencyKey !== ticket.idempotencyKey
      ) {
        return {
          ok: false,
          idempotentReplay: false,
          errorCode: 'DUPLICATE_IDEMPOTENCY_KEY',
          message: 'Idempotency key mismatch for dispatch request.',
          vetoReasons: ['DUPLICATE_IDEMPOTENCY_KEY'],
          ticket,
        };
      }

      if (!checkTargetGate(ticket, command.config)) {
        return {
          ok: false,
          idempotentReplay: false,
          errorCode: 'LIVE_LOCKED',
          message: `Execution target '${ticket.executionTarget}' is locked.`,
          vetoReasons: ['LIVE_LOCKED'],
          ticket,
        };
      }

      // Idempotent dispatch protection: never double-dispatch already dispatched/filled/partial tickets
      if (
        ticket.status === 'DISPATCHED' ||
        ticket.status === 'PARTIAL' ||
        ticket.status === 'FILLED'
      ) {
        return {
          ok: true,
          idempotentReplay: true,
          ticket,
        };
      }

      // Mandatory human approval gate: NEVER jump PENDING -> DISPATCHED
      if (ticket.status === 'PENDING' || ticket.approvedAtUtc === null) {
        return {
          ok: false,
          idempotentReplay: false,
          errorCode: 'APPROVAL_REQUIRED',
          message: 'Human approval is required before dispatching order.',
          vetoReasons: ['LIVE_LOCKED'],
          ticket,
        };
      }

      if (ticket.status !== 'APPROVED') {
        return {
          ok: false,
          idempotentReplay: false,
          errorCode: 'INVALID_TRANSITION',
          message: `Cannot dispatch ticket in '${ticket.status}' status.`,
          vetoReasons: [],
          ticket,
        };
      }

      // Strict TTL expiry check before dispatch
      if (command.nowUtcMs > ticket.expiresAtUtc) {
        const expiredTicket = ApprovalTicketSchema.parse({
          ...ticket,
          status: 'EXPIRED',
          terminalAtUtc: command.nowUtcMs,
          decisionReason: 'Approval ticket TTL expired prior to dispatch.',
        });
        return {
          ok: false,
          idempotentReplay: false,
          errorCode: 'APPROVAL_EXPIRED',
          message: 'Approval ticket TTL expired prior to dispatch.',
          vetoReasons: ['STALE_MARKET_DATA'],
          ticket: expiredTicket,
        };
      }

      const dispatchedTicket = ApprovalTicketSchema.parse({
        ...ticket,
        status: 'DISPATCHED',
        dispatchedAtUtc: command.nowUtcMs,
      });

      return {
        ok: true,
        idempotentReplay: false,
        ticket: dispatchedTicket,
      };
    }

    case 'RECORD_FILL': {
      if (ticket.status !== 'DISPATCHED' && ticket.status !== 'PARTIAL') {
        return {
          ok: false,
          idempotentReplay: false,
          errorCode: 'INVALID_TRANSITION',
          message: `Cannot record fill in '${ticket.status}' status.`,
          vetoReasons: [],
          ticket,
        };
      }

      const qtyScale = command.qtyScale ?? 4;
      const targetQtyScaled = tryParseDecimalToScaledBigInt(ticket.quantity, INTERNAL_RISK_SCALE);
      const fillQtyScaled = tryParseDecimalToScaledBigInt(
        command.filledQuantity,
        INTERNAL_RISK_SCALE,
      );
      if (
        targetQtyScaled === null ||
        fillQtyScaled === null ||
        fillQtyScaled <= 0n ||
        fillQtyScaled > targetQtyScaled
      ) {
        return {
          ok: false,
          idempotentReplay: false,
          errorCode: 'VALIDATION_ERROR',
          message: 'filledQuantity must be > 0 and <= ticket.quantity.',
          vetoReasons: [],
          ticket,
        };
      }

      const nextStatus: ApprovalTicketStatus =
        command.isFinal || fillQtyScaled === targetQtyScaled ? 'FILLED' : 'PARTIAL';

      const updatedTicket = ApprovalTicketSchema.parse({
        ...ticket,
        status: nextStatus,
        filledQuantity: formatScaledBigInt(fillQtyScaled, qtyScale),
        brokerOrderId: command.brokerOrderId ?? ticket.brokerOrderId,
        terminalAtUtc: nextStatus === 'FILLED' ? command.nowUtcMs : null,
      });

      return {
        ok: true,
        idempotentReplay: false,
        ticket: updatedTicket,
      };
    }

    case 'REJECT': {
      if (TERMINAL_STATUSES.has(ticket.status)) {
        return {
          ok: false,
          idempotentReplay: false,
          errorCode: 'INVALID_TRANSITION',
          message: `Cannot reject terminal ticket in '${ticket.status}' status.`,
          vetoReasons: [],
          ticket,
        };
      }

      const rejectedTicket = ApprovalTicketSchema.parse({
        ...ticket,
        status: 'REJECTED',
        terminalAtUtc: command.nowUtcMs,
        decisionReason: command.reason.trim() || 'Rejected',
      });
      return {
        ok: true,
        idempotentReplay: false,
        ticket: rejectedTicket,
      };
    }

    case 'CANCEL': {
      if (TERMINAL_STATUSES.has(ticket.status)) {
        return {
          ok: false,
          idempotentReplay: false,
          errorCode: 'INVALID_TRANSITION',
          message: `Cannot cancel terminal ticket in '${ticket.status}' status.`,
          vetoReasons: [],
          ticket,
        };
      }

      const cancelledTicket = ApprovalTicketSchema.parse({
        ...ticket,
        status: 'CANCELLED',
        terminalAtUtc: command.nowUtcMs,
        decisionReason: command.reason.trim() || 'Cancelled',
      });
      return {
        ok: true,
        idempotentReplay: false,
        ticket: cancelledTicket,
      };
    }

    case 'EXPIRE': {
      if (ticket.status !== 'PENDING' && ticket.status !== 'APPROVED') {
        return {
          ok: false,
          idempotentReplay: false,
          errorCode: 'INVALID_TRANSITION',
          message: `Cannot expire ticket in '${ticket.status}' status.`,
          vetoReasons: [],
          ticket,
        };
      }
      if (command.nowUtcMs <= ticket.expiresAtUtc) {
        return {
          ok: false,
          idempotentReplay: false,
          errorCode: 'INVALID_TRANSITION',
          message: 'Ticket TTL has not elapsed yet.',
          vetoReasons: [],
          ticket,
        };
      }

      const expiredTicket = ApprovalTicketSchema.parse({
        ...ticket,
        status: 'EXPIRED',
        terminalAtUtc: command.nowUtcMs,
        decisionReason: 'Approval ticket TTL expired.',
      });
      return {
        ok: true,
        idempotentReplay: false,
        ticket: expiredTicket,
      };
    }
  }
}
