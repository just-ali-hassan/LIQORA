import type Database from 'better-sqlite3';
import { ulid } from 'ulid';
import {
  ApprovalRiskSnapshotSchema,
  ApprovalTicketSchema,
  ExecutionAccountSchema,
  ExecutionFillSchema,
  ExecutionOrderSchema,
  ExecutionPositionSchema,
  RiskAccountSnapshotSchema,
  type ApprovalTicket,
  type ApprovalTicketStatus,
  type ClientOrderId,
  type Clock,
  type ExecutionAccount,
  type ExecutionFill,
  type ExecutionMode,
  type ExecutionOrder,
  type ExecutionOrderStatus,
  type ExecutionPosition,
  type ExecutionTarget,
  type RiskAccountSnapshot,
} from '@liqora/contracts';
import type { AuditRepo } from './audit-repo.js';
import type { RiskStateRepo } from './risk-state-repo.js';

export const DEFAULT_TESTNET_ACCOUNT_ID = '01J0000000000000000000TN01';
export const DEFAULT_LIVE_ACCOUNT_ID = '01J0000000000000000000LV01';

export type LiveTradingRepoErrorCode = 'NOT_FOUND' | 'CONFLICT' | 'VALIDATION_ERROR';

export class LiveTradingRepoError extends Error {
  readonly code: LiveTradingRepoErrorCode;

  constructor(code: LiveTradingRepoErrorCode, message: string) {
    super(message);
    this.name = 'LiveTradingRepoError';
    this.code = code;
  }
}

export interface LiveAuditMeta {
  readonly source: string;
  readonly correlationId?: string | null;
}

interface RawLiveAccountRow {
  id: string;
  provider: string;
  execution_target: string;
  account_label: string;
  base_currency: string;
  last_synced_balance: string;
  last_synced_equity: string;
  peak_equity: string;
  last_synced_utc_ms: number;
  created_utc_ms: number;
}

interface RawApprovalRequestRow {
  id: string;
  client_order_id: string;
  signal_id: string | null;
  strategy_id: string;
  provider: string;
  execution_target: string;
  symbol: string;
  side: string;
  order_type: string;
  entry_price: string;
  stop_loss: string;
  take_profit: string;
  quantity: string;
  risk_amount: string;
  risk_percent: number;
  filled_quantity: string;
  broker_order_id: string | null;
  risk_snapshot_json: string;
  approval_hash: string;
  status: string;
  decision_reason: string | null;
  created_at_utc_ms: number;
  expires_at_utc_ms: number;
  approved_at_utc_ms: number | null;
  dispatched_at_utc_ms: number | null;
  terminal_at_utc_ms: number | null;
}

interface RawLiveOrderRow {
  id: string;
  account_id: string;
  approval_request_id: string | null;
  client_order_id: string;
  broker_order_id: string | null;
  execution_target: string;
  provider: string;
  strategy_id: string;
  symbol: string;
  side: string;
  order_type: string;
  qty: string;
  entry_price: string;
  sl_price: string;
  tp_price: string;
  filled_qty: string;
  avg_fill_price: string | null;
  payload_hash: string;
  mode: string;
  status: string;
  reject_reason: string | null;
  reconciliation_note: string | null;
  created_utc_ms: number;
  updated_utc_ms: number;
}

interface RawLivePositionRow {
  id: string;
  account_id: string;
  entry_order_id: string;
  execution_target: string;
  symbol: string;
  side: string;
  qty: string;
  avg_entry_price: string;
  sl_price: string;
  tp_price: string;
  risk_amount: string;
  risk_pct: number;
  status: string;
  realized_pnl: string;
  opened_utc_ms: number;
  closed_utc_ms: number | null;
}

interface RawLiveFillRow {
  id: string;
  order_id: string;
  broker_fill_id: string;
  execution_target: string;
  symbol: string;
  side: string;
  price: string;
  qty: string;
  fee: string;
  fee_asset: string;
  filled_utc_ms: number;
}

const MATH_SCALE = 8;
const MATH_FACTOR = 10n ** BigInt(MATH_SCALE);

function parseScaled(value: string): bigint {
  const trimmed = value.trim();
  const match = /^(-)?(\d+)(?:\.(\d+))?$/.exec(trimmed);
  if (!match) {
    return 0n;
  }
  const neg = match[1] === '-';
  const intPart = BigInt(match[2] ?? '0');
  const fracRaw = (match[3] ?? '').slice(0, MATH_SCALE).padEnd(MATH_SCALE, '0');
  const fracPart = BigInt(fracRaw || '0');
  const abs = intPart * MATH_FACTOR + fracPart;
  return neg ? -abs : abs;
}

function formatScaled(scaled: bigint, decimals = 2): string {
  const neg = scaled < 0n;
  const abs = neg ? -scaled : scaled;
  const divisor = 10n ** BigInt(MATH_SCALE - decimals);
  const rounded = abs / divisor;
  const factor = 10n ** BigInt(decimals);
  const intPart = rounded / factor;
  const fracPart = (rounded % factor).toString().padStart(decimals, '0');
  return `${neg && rounded > 0n ? '-' : ''}${intPart.toString()}.${fracPart}`;
}

function mulScaled(a: bigint, b: bigint): bigint {
  return (a * b) / MATH_FACTOR;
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

function mapAccountRow(row: RawLiveAccountRow): ExecutionAccount {
  return ExecutionAccountSchema.parse({
    id: row.id,
    provider: row.provider,
    executionTarget: row.execution_target,
    accountLabel: row.account_label,
    baseCurrency: row.base_currency,
    lastSyncedBalance: row.last_synced_balance,
    lastSyncedEquity: row.last_synced_equity,
    peakEquity: row.peak_equity,
    lastSyncedUtcMs: row.last_synced_utc_ms,
    createdUtcMs: row.created_utc_ms,
  });
}

function mapApprovalRow(row: RawApprovalRequestRow): ApprovalTicket {
  const riskSnapshot = ApprovalRiskSnapshotSchema.parse(JSON.parse(row.risk_snapshot_json));
  return ApprovalTicketSchema.parse({
    id: row.id,
    idempotencyKey: row.client_order_id,
    signalId: row.signal_id,
    strategyId: row.strategy_id,
    symbol: row.symbol,
    side: row.side,
    orderType: row.order_type,
    entryPrice: row.entry_price,
    stopLoss: row.stop_loss,
    takeProfit: row.take_profit,
    quantity: row.quantity,
    riskAmount: row.risk_amount,
    riskPercent: row.risk_percent,
    executionTarget: row.execution_target,
    status: row.status,
    createdAtUtc: row.created_at_utc_ms,
    expiresAtUtc: row.expires_at_utc_ms,
    approvedAtUtc: row.approved_at_utc_ms,
    dispatchedAtUtc: row.dispatched_at_utc_ms,
    terminalAtUtc: row.terminal_at_utc_ms,
    decisionReason: row.decision_reason,
    filledQuantity: row.filled_quantity,
    brokerOrderId: row.broker_order_id,
    riskSnapshot,
    approvalHash: row.approval_hash,
  });
}

function mapOrderRow(row: RawLiveOrderRow): ExecutionOrder {
  return ExecutionOrderSchema.parse({
    id: row.id,
    accountId: row.account_id,
    approvalRequestId: row.approval_request_id,
    clientOrderId: row.client_order_id,
    brokerOrderId: row.broker_order_id,
    executionTarget: row.execution_target,
    provider: row.provider,
    strategyId: row.strategy_id,
    symbol: row.symbol,
    side: row.side,
    orderType: row.order_type,
    qty: row.qty,
    entryPrice: row.entry_price,
    slPrice: row.sl_price,
    tpPrice: row.tp_price,
    filledQty: row.filled_qty,
    avgFillPrice: row.avg_fill_price,
    payloadHash: row.payload_hash,
    mode: row.mode,
    status: row.status,
    rejectReason: row.reject_reason,
    reconciliationNote: row.reconciliation_note,
    createdUtcMs: row.created_utc_ms,
    updatedUtcMs: row.updated_utc_ms,
  });
}

function mapPositionRow(row: RawLivePositionRow): ExecutionPosition {
  return ExecutionPositionSchema.parse({
    id: row.id,
    accountId: row.account_id,
    entryOrderId: row.entry_order_id,
    executionTarget: row.execution_target,
    symbol: row.symbol,
    side: row.side,
    qty: row.qty,
    avgEntryPrice: row.avg_entry_price,
    slPrice: row.sl_price,
    tpPrice: row.tp_price,
    riskAmount: row.risk_amount,
    riskPct: row.risk_pct,
    status: row.status,
    realizedPnl: row.realized_pnl,
    openedUtcMs: row.opened_utc_ms,
    closedUtcMs: row.closed_utc_ms,
  });
}

function mapFillRow(row: RawLiveFillRow): ExecutionFill {
  return ExecutionFillSchema.parse({
    id: row.id,
    orderId: row.order_id,
    brokerFillId: row.broker_fill_id,
    executionTarget: row.execution_target,
    symbol: row.symbol,
    side: row.side,
    price: row.price,
    qty: row.qty,
    fee: row.fee,
    feeAsset: row.fee_asset,
    filledUtcMs: row.filled_utc_ms,
  });
}

export interface CreateApprovalRecordInput {
  readonly ticket: ApprovalTicket;
  readonly provider: string;
  readonly riskVerdictSummary: {
    readonly verdict: 'ALLOWED' | 'VETOED';
    readonly vetoReasons: readonly string[];
    readonly rrRatio: number;
    readonly riskPercent: number;
  };
  readonly audit: LiveAuditMeta;
}

export interface ListApprovalsOptions {
  readonly cursor?: string;
  readonly limit?: number;
  readonly status?: ApprovalTicketStatus;
  readonly executionTarget?: ExecutionTarget;
  readonly symbol?: string;
}

export interface ListApprovalsResult {
  readonly items: ApprovalTicket[];
  readonly nextCursor: string | null;
}

export interface ListExecutionOrdersOptions {
  readonly cursor?: string;
  readonly limit?: number;
  readonly status?: ExecutionOrderStatus;
  readonly executionTarget?: ExecutionTarget;
  readonly symbol?: string;
}

export interface ListExecutionOrdersResult {
  readonly items: ExecutionOrder[];
  readonly nextCursor: string | null;
}

export interface ListExecutionFillsOptions {
  readonly cursor?: string;
  readonly limit?: number;
  readonly orderId?: string;
  readonly executionTarget?: ExecutionTarget;
  readonly symbol?: string;
}

export interface ListExecutionFillsResult {
  readonly items: ExecutionFill[];
  readonly nextCursor: string | null;
}

export interface CommitApprovalAndOrderInput {
  readonly approvedTicket: ApprovalTicket;
  readonly orderId: string;
  readonly accountId: string;
  readonly provider: string;
  readonly mode: ExecutionMode;
  readonly audit: LiveAuditMeta;
}

export interface BrokerFillInsertInput {
  readonly id?: string;
  readonly brokerFillId: string;
  readonly price: string;
  readonly qty: string;
  readonly fee: string;
  readonly feeAsset: string;
  readonly filledUtcMs: number;
}

export interface RecordBrokerOutcomeInput {
  readonly orderId: string;
  readonly approvalRequestId: string | null;
  readonly brokerOrderId: string | null;
  readonly orderStatus: ExecutionOrderStatus;
  readonly ticketStatus?: ApprovalTicketStatus;
  readonly filledQty?: string;
  readonly avgFillPrice?: string | null;
  readonly rejectReason?: string | null;
  readonly reconciliationNote?: string | null;
  readonly fills?: readonly BrokerFillInsertInput[];
  readonly openPositionRiskAmount?: string;
  readonly openPositionRiskPct?: number;
  readonly audit: LiveAuditMeta;
}

/**
 * Physically isolated Execution & Approval Repository (`approval_requests`, `live_accounts`,
 * `live_orders`, `live_positions`, `live_fills`, `risk_state (scope='LIVE')`, `DATABASE.md §6.5 & §8`).
 * Never accessible from paper trading, backtest, or replay modules.
 */
export class LiveTradingRepo {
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

  ensureAccount(target: ExecutionTarget, provider = 'binance-spot-testnet'): ExecutionAccount {
    const existing = this.#sqlite
      .prepare('SELECT * FROM live_accounts WHERE execution_target = ? AND provider = ?')
      .get(target, provider) as RawLiveAccountRow | undefined;
    if (existing) {
      return mapAccountRow(existing);
    }

    const nowUtcMs = this.#clock.nowUtcMs();
    const id = target === 'testnet' ? DEFAULT_TESTNET_ACCOUNT_ID : DEFAULT_LIVE_ACCOUNT_ID;
    const label = target === 'testnet' ? 'Binance Spot Testnet' : 'Binance Spot Live';
    const initialBalance = target === 'testnet' ? '10000.00' : '0.00';

    this.#sqlite
      .prepare(
        `INSERT OR IGNORE INTO live_accounts (
          id, provider, execution_target, account_label, base_currency,
          last_synced_balance, last_synced_equity, peak_equity, last_synced_utc_ms, created_utc_ms
        ) VALUES (?, ?, ?, ?, 'USDT', ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        provider,
        target,
        label,
        initialBalance,
        initialBalance,
        initialBalance,
        nowUtcMs,
        nowUtcMs,
      );

    const row = this.#sqlite
      .prepare('SELECT * FROM live_accounts WHERE execution_target = ? AND provider = ?')
      .get(target, provider) as RawLiveAccountRow | undefined;
    if (!row) {
      throw new LiveTradingRepoError(
        'NOT_FOUND',
        `Failed to ensure account for ${target}/${provider}`,
      );
    }
    return mapAccountRow(row);
  }

  syncAccountBalances(
    target: ExecutionTarget,
    provider: string,
    balances: {
      readonly balance: string;
      readonly equity: string;
      readonly syncedUtcMs?: number;
    },
  ): ExecutionAccount {
    const acc = this.ensureAccount(target, provider);
    const nowUtcMs = balances.syncedUtcMs ?? this.#clock.nowUtcMs();
    const currentPeakScaled = parseScaled(acc.peakEquity);
    const nextEquityScaled = parseScaled(balances.equity);
    const peakEquity = nextEquityScaled > currentPeakScaled ? balances.equity : acc.peakEquity;

    this.#sqlite
      .prepare(
        `UPDATE live_accounts
         SET last_synced_balance = ?,
             last_synced_equity = ?,
             peak_equity = ?,
             last_synced_utc_ms = ?
         WHERE id = ?`,
      )
      .run(balances.balance, balances.equity, peakEquity, nowUtcMs, acc.id);

    const updated = this.#sqlite
      .prepare('SELECT * FROM live_accounts WHERE id = ?')
      .get(acc.id) as RawLiveAccountRow;
    return mapAccountRow(updated);
  }

  buildRiskAccountSnapshot(
    target: ExecutionTarget,
    provider = 'binance-spot-testnet',
    nowUtcMs = this.#clock.nowUtcMs(),
  ): RiskAccountSnapshot {
    const account = this.ensureAccount(target, provider);
    const riskState = this.#riskStateRepo.rolloverWindowsIfNeeded('LIVE', nowUtcMs);
    const openPositions = this.listPositions({ executionTarget: target, status: 'OPEN' });

    const equityScaled = parseScaled(account.lastSyncedEquity);
    let openRiskScaled = 0n;
    const exposureBySymbol = new Map<string, bigint>();

    for (const pos of openPositions) {
      openRiskScaled += parseScaled(pos.riskAmount);
      const notional = mulScaled(parseScaled(pos.qty), parseScaled(pos.avgEntryPrice));
      const sym = pos.symbol.toUpperCase();
      exposureBySymbol.set(sym, (exposureBySymbol.get(sym) ?? 0n) + notional);
    }

    const openRiskPct =
      equityScaled > 0n ? Number((openRiskScaled * 10_000n) / equityScaled) / 100 : 0;

    const symbolNotionalExposureBySymbol: Record<string, string> = {};
    for (const [sym, val] of exposureBySymbol.entries()) {
      symbolNotionalExposureBySymbol[sym] = formatScaled(val, 2);
    }

    const freeMarginScaled = equityScaled > openRiskScaled ? equityScaled - openRiskScaled : 0n;

    return RiskAccountSnapshotSchema.parse({
      equity: account.lastSyncedEquity,
      balance: account.lastSyncedBalance,
      freeMargin: formatScaled(freeMarginScaled, 2),
      peakEquity: account.peakEquity,
      openPositionsCount: openPositions.length,
      openRiskAmount: formatScaled(openRiskScaled, 2),
      openRiskPct,
      symbolNotionalExposureBySymbol,
      dailyLossPct: riskState.dailyLossPct,
      weeklyLossPct: riskState.weeklyLossPct,
      dailyTradeCount: riskState.dailyTradeCount,
      consecutiveLosses: riskState.consecutiveLosses,
      tiltLocked: riskState.tiltLocked,
      tiltCooldownUntilUtcMs: riskState.tiltCooldownUntilUtcMs,
    });
  }

  createApprovalTicket(input: CreateApprovalRecordInput): ApprovalTicket {
    const t = input.ticket;
    const txn = this.#sqlite.transaction(() => {
      const existing = this.#sqlite
        .prepare('SELECT * FROM approval_requests WHERE client_order_id = ?')
        .get(t.idempotencyKey) as RawApprovalRequestRow | undefined;
      if (existing) {
        throw new LiveTradingRepoError(
          'CONFLICT',
          `Approval ticket with idempotencyKey '${t.idempotencyKey}' already exists.`,
        );
      }

      this.#sqlite
        .prepare(
          `INSERT INTO approval_requests (
            id, client_order_id, signal_id, strategy_id, provider, execution_target,
            symbol, side, order_type, entry_price, stop_loss, take_profit, quantity,
            risk_amount, risk_percent, filled_quantity, broker_order_id,
            risk_snapshot_json, approval_hash, status, decision_reason,
            created_at_utc_ms, expires_at_utc_ms, approved_at_utc_ms,
            dispatched_at_utc_ms, terminal_at_utc_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          t.id,
          t.idempotencyKey,
          t.signalId,
          t.strategyId,
          input.provider,
          t.executionTarget,
          t.symbol,
          t.side,
          t.orderType,
          t.entryPrice,
          t.stopLoss,
          t.takeProfit,
          t.quantity,
          t.riskAmount,
          t.riskPercent,
          t.filledQuantity,
          t.brokerOrderId,
          JSON.stringify(t.riskSnapshot),
          t.approvalHash,
          t.status,
          t.decisionReason,
          t.createdAtUtc,
          t.expiresAtUtc,
          t.approvedAtUtc,
          t.dispatchedAtUtc,
          t.terminalAtUtc,
        );

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'OrderIntentCreated',
        occurredUtcMs: t.createdAtUtc,
        source: input.audit.source,
        correlationId: input.audit.correlationId ?? t.idempotencyKey,
        payload: {
          ticketId: t.id,
          idempotencyKey: t.idempotencyKey,
          executionTarget: t.executionTarget,
          symbol: t.symbol,
          side: t.side,
          orderType: t.orderType,
          quantity: t.quantity,
          entryPrice: t.entryPrice,
          stopLoss: t.stopLoss,
          takeProfit: t.takeProfit,
          approvalHash: t.approvalHash,
        },
      });

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'RiskEvaluated',
        occurredUtcMs: t.createdAtUtc,
        source: input.audit.source,
        correlationId: input.audit.correlationId ?? t.idempotencyKey,
        payload: {
          ticketId: t.id,
          idempotencyKey: t.idempotencyKey,
          verdict: input.riskVerdictSummary.verdict,
          vetoReasons: input.riskVerdictSummary.vetoReasons,
          rrRatio: input.riskVerdictSummary.rrRatio,
          riskPercent: input.riskVerdictSummary.riskPercent,
        },
      });

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'OrderAwaitingApproval',
        occurredUtcMs: t.createdAtUtc,
        source: input.audit.source,
        correlationId: input.audit.correlationId ?? t.idempotencyKey,
        payload: {
          ticketId: t.id,
          idempotencyKey: t.idempotencyKey,
          executionTarget: t.executionTarget,
          symbol: t.symbol,
          expiresAtUtc: t.expiresAtUtc,
          approvalHash: t.approvalHash,
        },
      });
    });

    txn.immediate();
    return this.getApprovalTicketById(t.id);
  }

  getApprovalTicketById(id: string): ApprovalTicket {
    const row = this.#sqlite.prepare('SELECT * FROM approval_requests WHERE id = ?').get(id) as
      RawApprovalRequestRow | undefined;
    if (!row) {
      throw new LiveTradingRepoError('NOT_FOUND', `Approval ticket '${id}' not found.`);
    }
    return mapApprovalRow(row);
  }

  getApprovalTicketByIdempotencyKey(idempotencyKey: ClientOrderId): ApprovalTicket | null {
    const row = this.#sqlite
      .prepare('SELECT * FROM approval_requests WHERE client_order_id = ?')
      .get(idempotencyKey) as RawApprovalRequestRow | undefined;
    return row ? mapApprovalRow(row) : null;
  }

  listApprovalTickets(options: ListApprovalsOptions = {}): ListApprovalsResult {
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (options.status) {
      conditions.push('status = ?');
      params.push(options.status);
    }
    if (options.executionTarget) {
      conditions.push('execution_target = ?');
      params.push(options.executionTarget);
    }
    if (options.symbol) {
      conditions.push('symbol = ?');
      params.push(options.symbol.toUpperCase());
    }
    if (options.cursor) {
      const decoded = decodeCursor(options.cursor);
      if (decoded) {
        conditions.push('(created_at_utc_ms < ? OR (created_at_utc_ms = ? AND id < ?))');
        params.push(decoded.t, decoded.t, decoded.id);
      }
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.#sqlite
      .prepare(
        `SELECT * FROM approval_requests
         ${whereClause}
         ORDER BY created_at_utc_ms DESC, id DESC
         LIMIT ?`,
      )
      .all(...params, limit + 1) as RawApprovalRequestRow[];

    const hasMore = rows.length > limit;
    const sliced = hasMore ? rows.slice(0, limit) : rows;
    const last = sliced[sliced.length - 1];
    return {
      items: sliced.map(mapApprovalRow),
      nextCursor: hasMore && last ? encodeCursor(last.created_at_utc_ms, last.id) : null,
    };
  }

  countPendingApprovals(): number {
    const row = this.#sqlite
      .prepare("SELECT COUNT(*) AS count FROM approval_requests WHERE status = 'PENDING'")
      .get() as { count: number };
    return row.count;
  }

  markApprovalExpired(expiredTicket: ApprovalTicket, audit: LiveAuditMeta): ApprovalTicket {
    const nowUtcMs = expiredTicket.terminalAtUtc ?? this.#clock.nowUtcMs();
    const txn = this.#sqlite.transaction(() => {
      this.#sqlite
        .prepare(
          `UPDATE approval_requests
           SET status = 'EXPIRED',
               terminal_at_utc_ms = ?,
               decision_reason = ?
           WHERE id = ?`,
        )
        .run(
          nowUtcMs,
          expiredTicket.decisionReason ?? 'Approval ticket TTL expired.',
          expiredTicket.id,
        );

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'OrderApprovalExpired',
        occurredUtcMs: nowUtcMs,
        source: audit.source,
        correlationId: audit.correlationId ?? expiredTicket.idempotencyKey,
        payload: {
          ticketId: expiredTicket.id,
          idempotencyKey: expiredTicket.idempotencyKey,
          symbol: expiredTicket.symbol,
          expiresAtUtc: expiredTicket.expiresAtUtc,
        },
      });
    });

    txn.immediate();
    return this.getApprovalTicketById(expiredTicket.id);
  }

  markApprovalRejected(rejectedTicket: ApprovalTicket, audit: LiveAuditMeta): ApprovalTicket {
    const nowUtcMs = rejectedTicket.terminalAtUtc ?? this.#clock.nowUtcMs();
    const txn = this.#sqlite.transaction(() => {
      this.#sqlite
        .prepare(
          `UPDATE approval_requests
           SET status = 'REJECTED',
               terminal_at_utc_ms = ?,
               decision_reason = ?
           WHERE id = ?`,
        )
        .run(nowUtcMs, rejectedTicket.decisionReason ?? 'Rejected by owner', rejectedTicket.id);

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'OrderUserRejected',
        occurredUtcMs: nowUtcMs,
        source: audit.source,
        correlationId: audit.correlationId ?? rejectedTicket.idempotencyKey,
        payload: {
          ticketId: rejectedTicket.id,
          idempotencyKey: rejectedTicket.idempotencyKey,
          symbol: rejectedTicket.symbol,
          reason: rejectedTicket.decisionReason,
        },
      });
    });

    txn.immediate();
    return this.getApprovalTicketById(rejectedTicket.id);
  }

  /**
   * Atomically persists `APPROVED` status, inserts the `SUBMITTING` order record, and writes the
   * mandatory write-ahead `OrderRequested` + `OrderUserApproved` audit events BEFORE broker HTTP dispatch.
   */
  commitApprovalWriteAheadOrder(input: CommitApprovalAndOrderInput): {
    readonly ticket: ApprovalTicket;
    readonly order: ExecutionOrder;
  } {
    const t = input.approvedTicket;
    const nowUtcMs = t.approvedAtUtc ?? this.#clock.nowUtcMs();

    const txn = this.#sqlite.transaction(() => {
      this.#sqlite
        .prepare(
          `UPDATE approval_requests
           SET status = 'APPROVED',
               approved_at_utc_ms = ?,
               risk_snapshot_json = ?
           WHERE id = ?`,
        )
        .run(nowUtcMs, JSON.stringify(t.riskSnapshot), t.id);

      this.#sqlite
        .prepare(
          `INSERT INTO live_orders (
            id, account_id, approval_request_id, client_order_id, broker_order_id,
            execution_target, provider, strategy_id, symbol, side, order_type,
            qty, entry_price, sl_price, tp_price, filled_qty, avg_fill_price,
            payload_hash, mode, status, reject_reason, reconciliation_note,
            created_utc_ms, updated_utc_ms
          ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '0', NULL, ?, ?, 'SUBMITTING', NULL, NULL, ?, ?)`,
        )
        .run(
          input.orderId,
          input.accountId,
          t.id,
          t.idempotencyKey,
          t.executionTarget,
          input.provider,
          t.strategyId,
          t.symbol,
          t.side,
          t.orderType,
          t.quantity,
          t.entryPrice,
          t.stopLoss,
          t.takeProfit,
          t.approvalHash,
          input.mode,
          nowUtcMs,
          nowUtcMs,
        );

      this.#riskStateRepo.incrementDailyTradeCount('LIVE', nowUtcMs);

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'OrderUserApproved',
        occurredUtcMs: nowUtcMs,
        source: input.audit.source,
        correlationId: input.audit.correlationId ?? t.idempotencyKey,
        payload: {
          ticketId: t.id,
          idempotencyKey: t.idempotencyKey,
          executionTarget: t.executionTarget,
          symbol: t.symbol,
          approvalHash: t.approvalHash,
        },
      });

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'OrderRequested',
        occurredUtcMs: nowUtcMs,
        source: input.audit.source,
        correlationId: input.audit.correlationId ?? t.idempotencyKey,
        payload: {
          orderId: input.orderId,
          ticketId: t.id,
          clientOrderId: t.idempotencyKey,
          executionTarget: t.executionTarget,
          provider: input.provider,
          symbol: t.symbol,
          side: t.side,
          orderType: t.orderType,
          qty: t.quantity,
          entryPrice: t.entryPrice,
          payloadHash: t.approvalHash,
        },
      });
    });

    txn.immediate();
    return {
      ticket: this.getApprovalTicketById(t.id),
      order: this.getOrderById(input.orderId),
    };
  }

  recordBrokerOutcome(input: RecordBrokerOutcomeInput): {
    readonly order: ExecutionOrder;
    readonly ticket: ApprovalTicket | null;
    readonly fills: ExecutionFill[];
  } {
    const nowUtcMs = this.#clock.nowUtcMs();

    const txn = this.#sqlite.transaction(() => {
      const orderRow = this.#sqlite
        .prepare('SELECT * FROM live_orders WHERE id = ?')
        .get(input.orderId) as RawLiveOrderRow | undefined;
      if (!orderRow) {
        throw new LiveTradingRepoError(
          'NOT_FOUND',
          `Execution order '${input.orderId}' not found.`,
        );
      }

      const nextFilledQty = input.filledQty ?? orderRow.filled_qty;
      const nextBrokerOrderId = input.brokerOrderId ?? orderRow.broker_order_id;
      const nextAvgFillPrice =
        input.avgFillPrice !== undefined ? input.avgFillPrice : orderRow.avg_fill_price;
      const nextRejectReason =
        input.rejectReason !== undefined ? input.rejectReason : orderRow.reject_reason;
      const nextReconciliationNote =
        input.reconciliationNote !== undefined
          ? input.reconciliationNote
          : orderRow.reconciliation_note;

      this.#sqlite
        .prepare(
          `UPDATE live_orders
           SET broker_order_id = ?,
               filled_qty = ?,
               avg_fill_price = ?,
               status = ?,
               reject_reason = ?,
               reconciliation_note = ?,
               updated_utc_ms = ?
           WHERE id = ?`,
        )
        .run(
          nextBrokerOrderId,
          nextFilledQty,
          nextAvgFillPrice,
          input.orderStatus,
          nextRejectReason,
          nextReconciliationNote,
          nowUtcMs,
          orderRow.id,
        );

      if (input.approvalRequestId && input.ticketStatus) {
        const isTerminal =
          input.ticketStatus === 'FILLED' ||
          input.ticketStatus === 'REJECTED' ||
          input.ticketStatus === 'CANCELLED' ||
          input.ticketStatus === 'EXPIRED';
        const isDispatched =
          input.ticketStatus === 'DISPATCHED' ||
          input.ticketStatus === 'PARTIAL' ||
          input.ticketStatus === 'FILLED';
        this.#sqlite
          .prepare(
            `UPDATE approval_requests
             SET status = ?,
                 broker_order_id = COALESCE(?, broker_order_id),
                 filled_quantity = ?,
                 dispatched_at_utc_ms = CASE WHEN ? = 1 AND dispatched_at_utc_ms IS NULL THEN ? ELSE dispatched_at_utc_ms END,
                 terminal_at_utc_ms = CASE WHEN ? = 1 AND terminal_at_utc_ms IS NULL THEN ? ELSE terminal_at_utc_ms END,
                 decision_reason = COALESCE(?, decision_reason)
             WHERE id = ?`,
          )
          .run(
            input.ticketStatus,
            nextBrokerOrderId,
            nextFilledQty,
            isDispatched ? 1 : 0,
            nowUtcMs,
            isTerminal ? 1 : 0,
            nowUtcMs,
            nextRejectReason ?? nextReconciliationNote ?? null,
            input.approvalRequestId,
          );
      }

      if (input.fills && input.fills.length > 0) {
        const insertFill = this.#sqlite.prepare(
          `INSERT OR IGNORE INTO live_fills (
            id, order_id, broker_fill_id, execution_target, symbol, side,
            price, qty, fee, fee_asset, filled_utc_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const fill of input.fills) {
          insertFill.run(
            fill.id ?? ulid(fill.filledUtcMs),
            orderRow.id,
            fill.brokerFillId,
            orderRow.execution_target,
            orderRow.symbol,
            orderRow.side,
            fill.price,
            fill.qty,
            fill.fee,
            fill.feeAsset,
            fill.filledUtcMs,
          );
        }
      }

      if (
        (input.orderStatus === 'FILLED' || input.orderStatus === 'PARTIALLY_FILLED') &&
        parseScaled(nextFilledQty) > 0n
      ) {
        const existingPos = this.#sqlite
          .prepare('SELECT id FROM live_positions WHERE entry_order_id = ?')
          .get(orderRow.id) as { id: string } | undefined;
        const posSide = orderRow.side === 'BUY' ? 'LONG' : 'SHORT';
        const effectiveEntry = nextAvgFillPrice ?? orderRow.entry_price;

        if (!existingPos) {
          this.#sqlite
            .prepare(
              `INSERT INTO live_positions (
                id, account_id, entry_order_id, execution_target, symbol, side,
                qty, avg_entry_price, sl_price, tp_price, risk_amount, risk_pct,
                status, realized_pnl, opened_utc_ms, closed_utc_ms
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', '0', ?, NULL)`,
            )
            .run(
              ulid(nowUtcMs),
              orderRow.account_id,
              orderRow.id,
              orderRow.execution_target,
              orderRow.symbol,
              posSide,
              nextFilledQty,
              effectiveEntry,
              orderRow.sl_price,
              orderRow.tp_price,
              input.openPositionRiskAmount ?? '0',
              input.openPositionRiskPct ?? 0,
              nowUtcMs,
            );
        } else {
          this.#sqlite
            .prepare(
              `UPDATE live_positions
               SET qty = ?,
                   avg_entry_price = ?
               WHERE id = ?`,
            )
            .run(nextFilledQty, effectiveEntry, existingPos.id);
        }
      }

      const auditEventType =
        input.orderStatus === 'FILLED' || input.orderStatus === 'PARTIALLY_FILLED'
          ? 'OrderFilled'
          : input.orderStatus === 'ACKNOWLEDGED'
            ? 'OrderAcknowledged'
            : input.orderStatus === 'CANCELLED'
              ? 'OrderCancelled'
              : input.orderStatus === 'UNKNOWN'
                ? 'OrderStateUnknown'
                : 'OrderRejectedByBroker';

      this.#auditRepo.appendInCurrentTransaction({
        eventType: auditEventType,
        occurredUtcMs: nowUtcMs,
        source: input.audit.source,
        correlationId: input.audit.correlationId ?? orderRow.client_order_id,
        payload: {
          orderId: orderRow.id,
          approvalRequestId: orderRow.approval_request_id,
          clientOrderId: orderRow.client_order_id,
          brokerOrderId: nextBrokerOrderId,
          executionTarget: orderRow.execution_target,
          symbol: orderRow.symbol,
          status: input.orderStatus,
          filledQty: nextFilledQty,
          avgFillPrice: nextAvgFillPrice,
          rejectReason: nextRejectReason,
          reconciliationNote: nextReconciliationNote,
        },
      });
    });

    txn.immediate();

    const order = this.getOrderById(input.orderId);
    const ticket = order.approvalRequestId
      ? this.getApprovalTicketById(order.approvalRequestId)
      : null;
    const fills = this.listFills({ orderId: order.id }).items;
    return { order, ticket, fills };
  }

  cancelPendingApprovalsOnEStop(
    reason: string,
    audit: LiveAuditMeta,
    nowUtcMs = this.#clock.nowUtcMs(),
  ): ApprovalTicket[] {
    const cancelledIds: string[] = [];

    const txn = this.#sqlite.transaction(() => {
      const pendingRows = this.#sqlite
        .prepare("SELECT * FROM approval_requests WHERE status IN ('PENDING', 'APPROVED')")
        .all() as RawApprovalRequestRow[];

      const updateStmt = this.#sqlite.prepare(
        `UPDATE approval_requests
         SET status = 'CANCELLED',
             terminal_at_utc_ms = ?,
             decision_reason = ?
         WHERE id = ?`,
      );

      for (const row of pendingRows) {
        updateStmt.run(nowUtcMs, reason, row.id);
        cancelledIds.push(row.id);

        this.#auditRepo.appendInCurrentTransaction({
          eventType: 'OrderApprovalCancelled',
          occurredUtcMs: nowUtcMs,
          source: audit.source,
          correlationId: audit.correlationId ?? row.client_order_id,
          payload: {
            ticketId: row.id,
            idempotencyKey: row.client_order_id,
            executionTarget: row.execution_target,
            symbol: row.symbol,
            previousStatus: row.status,
            reason,
          },
        });
      }
    });

    txn.immediate();
    return cancelledIds.map((id) => this.getApprovalTicketById(id));
  }

  getOrderById(id: string): ExecutionOrder {
    const row = this.#sqlite.prepare('SELECT * FROM live_orders WHERE id = ?').get(id) as
      RawLiveOrderRow | undefined;
    if (!row) {
      throw new LiveTradingRepoError('NOT_FOUND', `Execution order '${id}' not found.`);
    }
    return mapOrderRow(row);
  }

  getOrderByClientOrderId(clientOrderId: ClientOrderId): ExecutionOrder | null {
    const row = this.#sqlite
      .prepare('SELECT * FROM live_orders WHERE client_order_id = ?')
      .get(clientOrderId) as RawLiveOrderRow | undefined;
    return row ? mapOrderRow(row) : null;
  }

  getOrderByApprovalRequestId(approvalRequestId: string): ExecutionOrder | null {
    const row = this.#sqlite
      .prepare('SELECT * FROM live_orders WHERE approval_request_id = ?')
      .get(approvalRequestId) as RawLiveOrderRow | undefined;
    return row ? mapOrderRow(row) : null;
  }

  listOrders(options: ListExecutionOrdersOptions = {}): ListExecutionOrdersResult {
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (options.status) {
      conditions.push('status = ?');
      params.push(options.status);
    }
    if (options.executionTarget) {
      conditions.push('execution_target = ?');
      params.push(options.executionTarget);
    }
    if (options.symbol) {
      conditions.push('symbol = ?');
      params.push(options.symbol.toUpperCase());
    }
    if (options.cursor) {
      const decoded = decodeCursor(options.cursor);
      if (decoded) {
        conditions.push('(created_utc_ms < ? OR (created_utc_ms = ? AND id < ?))');
        params.push(decoded.t, decoded.t, decoded.id);
      }
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.#sqlite
      .prepare(
        `SELECT * FROM live_orders
         ${whereClause}
         ORDER BY created_utc_ms DESC, id DESC
         LIMIT ?`,
      )
      .all(...params, limit + 1) as RawLiveOrderRow[];

    const hasMore = rows.length > limit;
    const sliced = hasMore ? rows.slice(0, limit) : rows;
    const last = sliced[sliced.length - 1];
    return {
      items: sliced.map(mapOrderRow),
      nextCursor: hasMore && last ? encodeCursor(last.created_utc_ms, last.id) : null,
    };
  }

  listOpenOrders(executionTarget?: ExecutionTarget): ExecutionOrder[] {
    const params: unknown[] = [];
    let filter = "status IN ('SUBMITTING','ACKNOWLEDGED','PARTIALLY_FILLED')";
    if (executionTarget) {
      filter += ' AND execution_target = ?';
      params.push(executionTarget);
    }
    const rows = this.#sqlite
      .prepare(`SELECT * FROM live_orders WHERE ${filter} ORDER BY created_utc_ms DESC, id DESC`)
      .all(...params) as RawLiveOrderRow[];
    return rows.map(mapOrderRow);
  }

  hasUnknownOrders(executionTarget?: ExecutionTarget): boolean {
    const params: unknown[] = [];
    let sqlStr = "SELECT COUNT(*) AS count FROM live_orders WHERE status = 'UNKNOWN'";
    if (executionTarget) {
      sqlStr += ' AND execution_target = ?';
      params.push(executionTarget);
    }
    const row = this.#sqlite.prepare(sqlStr).get(...params) as { count: number };
    return row.count > 0;
  }

  listFills(options: ListExecutionFillsOptions = {}): ListExecutionFillsResult {
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (options.orderId) {
      conditions.push('order_id = ?');
      params.push(options.orderId);
    }
    if (options.executionTarget) {
      conditions.push('execution_target = ?');
      params.push(options.executionTarget);
    }
    if (options.symbol) {
      conditions.push('symbol = ?');
      params.push(options.symbol.toUpperCase());
    }
    if (options.cursor) {
      const decoded = decodeCursor(options.cursor);
      if (decoded) {
        conditions.push('(filled_utc_ms < ? OR (filled_utc_ms = ? AND id < ?))');
        params.push(decoded.t, decoded.t, decoded.id);
      }
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.#sqlite
      .prepare(
        `SELECT * FROM live_fills
         ${whereClause}
         ORDER BY filled_utc_ms DESC, id DESC
         LIMIT ?`,
      )
      .all(...params, limit + 1) as RawLiveFillRow[];

    const hasMore = rows.length > limit;
    const sliced = hasMore ? rows.slice(0, limit) : rows;
    const last = sliced[sliced.length - 1];
    return {
      items: sliced.map(mapFillRow),
      nextCursor: hasMore && last ? encodeCursor(last.filled_utc_ms, last.id) : null,
    };
  }

  listPositions(
    options: {
      readonly executionTarget?: ExecutionTarget;
      readonly status?: 'OPEN' | 'CLOSED';
      readonly symbol?: string;
    } = {},
  ): ExecutionPosition[] {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (options.executionTarget) {
      conditions.push('execution_target = ?');
      params.push(options.executionTarget);
    }
    if (options.status) {
      conditions.push('status = ?');
      params.push(options.status);
    }
    if (options.symbol) {
      conditions.push('symbol = ?');
      params.push(options.symbol.toUpperCase());
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.#sqlite
      .prepare(
        `SELECT * FROM live_positions
         ${whereClause}
         ORDER BY opened_utc_ms DESC, id DESC`,
      )
      .all(...params) as RawLivePositionRow[];
    return rows.map(mapPositionRow);
  }

  closePositionRecord(
    positionId: string,
    realizedPnl: string,
    accountEquity: string,
    audit: LiveAuditMeta,
    options: {
      readonly tiltConsecutiveLosses?: number;
      readonly maxDailyLossPct?: number;
      readonly nowUtcMs?: number;
    } = {},
  ): ExecutionPosition {
    const nowUtcMs = options.nowUtcMs ?? this.#clock.nowUtcMs();
    const txn = this.#sqlite.transaction(() => {
      const posRow = this.#sqlite
        .prepare('SELECT * FROM live_positions WHERE id = ?')
        .get(positionId) as RawLivePositionRow | undefined;
      if (!posRow) {
        throw new LiveTradingRepoError(
          'NOT_FOUND',
          `Execution position '${positionId}' not found.`,
        );
      }
      if (posRow.status === 'CLOSED') {
        throw new LiveTradingRepoError(
          'CONFLICT',
          `Execution position '${positionId}' is already CLOSED.`,
        );
      }

      this.#sqlite
        .prepare(
          `UPDATE live_positions
           SET status = 'CLOSED',
               realized_pnl = ?,
               closed_utc_ms = ?
           WHERE id = ?`,
        )
        .run(realizedPnl, nowUtcMs, positionId);

      const updatedRisk = this.#riskStateRepo.recordClosedTradeOutcome('LIVE', {
        realizedPnl,
        accountEquity,
        ...(options.tiltConsecutiveLosses !== undefined
          ? { tiltConsecutiveLosses: options.tiltConsecutiveLosses }
          : {}),
        ...(options.maxDailyLossPct !== undefined
          ? { maxDailyLossPct: options.maxDailyLossPct }
          : {}),
        nowUtcMs,
      });

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'PositionClosed',
        occurredUtcMs: nowUtcMs,
        source: audit.source,
        correlationId: audit.correlationId ?? posRow.id,
        payload: {
          positionId: posRow.id,
          executionTarget: posRow.execution_target,
          symbol: posRow.symbol,
          side: posRow.side,
          realizedPnl,
        },
      });

      if (updatedRisk.tiltLocked) {
        this.#auditRepo.appendInCurrentTransaction({
          eventType: 'TiltLockEngaged',
          occurredUtcMs: nowUtcMs,
          source: audit.source,
          correlationId: audit.correlationId ?? posRow.id,
          payload: {
            scope: 'LIVE',
            reason: updatedRisk.tiltLockReason,
            consecutiveLosses: updatedRisk.consecutiveLosses,
            dailyLossPct: updatedRisk.dailyLossPct,
          },
        });
      }
    });

    txn.immediate();
    const updated = this.#sqlite
      .prepare('SELECT * FROM live_positions WHERE id = ?')
      .get(positionId) as RawLivePositionRow;
    return mapPositionRow(updated);
  }

  overrideLiveTilt(input: { readonly reason: string; readonly audit: LiveAuditMeta }): void {
    const nowUtcMs = this.#clock.nowUtcMs();
    const txn = this.#sqlite.transaction(() => {
      this.#riskStateRepo.setTiltLock('LIVE', false, {
        reason: null,
        cooldownUntilUtcMs: null,
        consecutiveLosses: 0,
      });

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'TiltOverrideUsed',
        occurredUtcMs: nowUtcMs,
        source: input.audit.source,
        correlationId: input.audit.correlationId ?? null,
        payload: {
          scope: 'LIVE',
          reason: input.reason,
        },
      });
    });

    txn.immediate();
  }
}
