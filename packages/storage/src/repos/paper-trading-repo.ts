import type Database from 'better-sqlite3';
import { ulid } from 'ulid';
import {
  BacktestConfigSchema,
  PaperAccountDetailSchema,
  PaperAccountResetRecordSchema,
  PaperAccountSchema,
  PaperFillSchema,
  PaperOrderSchema,
  PaperPositionSchema,
  ReplaySessionStateSchema,
  ReplayStepSnapshotSchema,
  type BacktestConfig,
  type Clock,
  type DataProvenance,
  type PaperAccount,
  type PaperAccountDetail,
  type PaperAccountResetRecord,
  type PaperFill,
  type PaperOrder,
  type PaperPosition,
  type ReplaySessionState,
  type ReplayStepSnapshot,
} from '@liqora/contracts';
import { canonicalJsonStringify } from '../audit-redactor.js';
import type { AuditRepo } from './audit-repo.js';

export const DEFAULT_PAPER_ACCOUNT_ID = '01J0000000000000000000PA01';

export type PaperTradingRepoErrorCode = 'NOT_FOUND' | 'CONFLICT' | 'VALIDATION_ERROR';

export class PaperTradingRepoError extends Error {
  readonly code: PaperTradingRepoErrorCode;

  constructor(code: PaperTradingRepoErrorCode, message: string) {
    super(message);
    this.name = 'PaperTradingRepoError';
    this.code = code;
  }
}

export interface PaperAuditMeta {
  readonly source: string;
  readonly correlationId?: string | null;
}

interface RawPaperAccountRow {
  id: string;
  name: string;
  mode: string;
  base_currency: string;
  initial_balance: string;
  current_balance: string;
  equity: string;
  unrealized_pnl: string;
  realized_pnl: string;
  used_margin: string;
  free_margin: string;
  open_risk_amount: string;
  open_risk_pct: number;
  consecutive_losses: number;
  daily_realized_pnl: string;
  daily_loss_pct: number;
  daily_trade_count: number;
  daily_window_date_utc: string;
  tilt_locked: number;
  tilt_lock_reason: string | null;
  is_replay: number;
  reset_epoch: number;
  created_utc_ms: number;
  updated_utc_ms: number;
}

interface RawPaperResetRow {
  id: string;
  account_id: string;
  previous_balance: string;
  previous_equity: string;
  new_initial_balance: string;
  reason: string;
  reset_utc_ms: number;
}

interface RawPaperOrderRow {
  id: string;
  account_id: string;
  reset_epoch: number;
  client_order_id: string;
  signal_id: string | null;
  strategy_version_id: string;
  symbol: string;
  side: string;
  order_type: string;
  qty: string;
  entry_price: string;
  sl_price: string;
  tp_price: string;
  invalidation_price: string | null;
  status: string;
  source_context: string;
  filled_qty: string;
  avg_fill_price: string | null;
  reject_reason: string | null;
  payload_hash: string;
  created_utc_ms: number;
  updated_utc_ms: number;
}

export interface RawPaperPositionRow {
  id: string;
  account_id: string;
  reset_epoch: number;
  entry_order_id: string;
  symbol: string;
  side: string;
  qty: string;
  raw_entry_price: string;
  avg_entry_price: string;
  sl_price: string;
  tp_price: string;
  invalidation_price: string | null;
  risk_amount: string;
  risk_pct: number;
  margin_used: string;
  entry_fee: string;
  entry_slippage: string;
  unrealized_pnl: string;
  realized_pnl: string;
  fees_paid: string;
  slippage_paid: string;
  status: string;
  close_reason: string | null;
  exit_price: string | null;
  effective_exit_price: string | null;
  realized_rr: number | null;
  opened_utc_ms: number;
  closed_utc_ms: number | null;
}

interface RawPaperFillRow {
  id: string;
  account_id: string;
  reset_epoch: number;
  order_id: string;
  position_id: string;
  symbol: string;
  side: string;
  price: string;
  qty: string;
  fee: string;
  slippage: string;
  is_exit: number;
  filled_utc_ms: number;
}

interface RawReplaySessionRow {
  id: string;
  paper_account_id: string;
  strategy_version_id: string;
  provider: string;
  is_mock: number;
  symbol: string;
  tf: string;
  start_utc_ms: number;
  end_utc_ms: number;
  current_bar_index: number;
  total_bars: number;
  status: string;
  config_json: string;
  run_hash: string;
  last_snapshot_json: string | null;
  created_utc_ms: number;
  updated_utc_ms: number;
}

export interface PersistedPaperPositionMeta extends PaperPosition {
  readonly rawEntryPrice: string;
  readonly entryFee: string;
  readonly entrySlippage: string;
  readonly effectiveExitPrice: string | null;
}

export interface HydratedPaperLedgerSnapshot {
  readonly account: PaperAccount;
  readonly resetEpoch: number;
  readonly orders: PaperOrder[];
  readonly positions: PersistedPaperPositionMeta[];
  readonly fills: PaperFill[];
}

export interface CommitPaperOrderPlacementInput {
  readonly account: PaperAccount;
  readonly order: PaperOrder;
  readonly payloadHash: string;
  readonly position: PersistedPaperPositionMeta | null;
  readonly fill: PaperFill | null;
  readonly riskSummary: {
    readonly decision: 'APPROVED';
    readonly riskAmount: string;
    readonly riskPct: number;
    readonly projectedOpenRiskPct: number;
    readonly rrRatio: number;
  };
  readonly audit: PaperAuditMeta;
}

export interface CommitPaperOrderCancelInput {
  readonly accountId: string;
  readonly order: PaperOrder;
  readonly audit: PaperAuditMeta;
}

export interface CommitPaperLedgerTickInput {
  readonly account: PaperAccount;
  readonly updatedOrders: readonly PaperOrder[];
  readonly newPositions: readonly PersistedPaperPositionMeta[];
  readonly updatedPositions: readonly PersistedPaperPositionMeta[];
  readonly newFills: readonly PaperFill[];
  readonly triggeredTilt: boolean;
  readonly audit: PaperAuditMeta;
}

export interface CreateReplaySessionRecordInput {
  readonly sessionId: string;
  readonly paperAccount: PaperAccount;
  readonly strategyVersionId: string;
  readonly provider: string;
  readonly isMock: boolean;
  readonly config: BacktestConfig;
  readonly totalBars: number;
  readonly runHash: string;
  readonly audit: PaperAuditMeta;
}

export interface UpdateReplaySessionStepInput {
  readonly sessionId: string;
  readonly paperAccount: PaperAccount;
  readonly currentBarIndex: number;
  readonly status: ReplaySessionState['status'];
  readonly runHash: string;
  readonly lastSnapshot: ReplayStepSnapshot;
  readonly audit: PaperAuditMeta;
}

export interface PersistedReplaySessionRecord {
  readonly state: ReplaySessionState;
  readonly config: BacktestConfig;
  readonly provider: string;
  readonly isMock: boolean;
}

function formatUtcDate(utcMs: number): string {
  return new Date(utcMs).toISOString().slice(0, 10);
}

function parseTimeIdCursor(cursor: string): { ts: number; id: string } {
  const parts = cursor.split(':');
  if (parts.length !== 2) {
    throw new PaperTradingRepoError('VALIDATION_ERROR', 'Invalid pagination cursor.');
  }
  const ts = Number(parts[0]);
  const id = parts[1];
  if (!Number.isSafeInteger(ts) || !id) {
    throw new PaperTradingRepoError('VALIDATION_ERROR', 'Invalid pagination cursor.');
  }
  return { ts, id };
}

function mapPaperAccountRow(row: RawPaperAccountRow): PaperAccount {
  return PaperAccountSchema.parse({
    id: row.id,
    name: row.name,
    mode: row.mode,
    baseCurrency: row.base_currency,
    initialBalance: row.initial_balance,
    currentBalance: row.current_balance,
    equity: row.equity,
    unrealizedPnl: row.unrealized_pnl,
    realizedPnl: row.realized_pnl,
    usedMargin: row.used_margin,
    freeMargin: row.free_margin,
    openRiskAmount: row.open_risk_amount,
    openRiskPct: row.open_risk_pct,
    consecutiveLosses: row.consecutive_losses,
    dailyRealizedPnl: row.daily_realized_pnl,
    dailyLossPct: row.daily_loss_pct,
    dailyTradeCount: row.daily_trade_count,
    dailyWindowDateUtc: row.daily_window_date_utc,
    tiltLocked: row.tilt_locked === 1,
    tiltLockReason: row.tilt_lock_reason,
    isReplay: row.is_replay === 1,
    createdUtcMs: row.created_utc_ms,
    updatedUtcMs: row.updated_utc_ms,
  });
}

function mapResetRow(row: RawPaperResetRow): PaperAccountResetRecord {
  return PaperAccountResetRecordSchema.parse({
    id: row.id,
    accountId: row.account_id,
    mode: 'PAPER_SIMULATED',
    previousBalance: row.previous_balance,
    previousEquity: row.previous_equity,
    newInitialBalance: row.new_initial_balance,
    reason: row.reason,
    resetUtcMs: row.reset_utc_ms,
  });
}

function mapOrderRow(row: RawPaperOrderRow): PaperOrder {
  return PaperOrderSchema.parse({
    id: row.id,
    accountId: row.account_id,
    clientOrderId: row.client_order_id,
    signalId: row.signal_id,
    strategyVersionId: row.strategy_version_id,
    symbol: row.symbol,
    side: row.side,
    orderType: row.order_type,
    qty: row.qty,
    entryPrice: row.entry_price,
    slPrice: row.sl_price,
    tpPrice: row.tp_price,
    invalidationPrice: row.invalidation_price,
    status: row.status,
    sourceContext: row.source_context,
    filledQty: row.filled_qty,
    avgFillPrice: row.avg_fill_price,
    rejectReason: row.reject_reason,
    createdUtcMs: row.created_utc_ms,
    updatedUtcMs: row.updated_utc_ms,
  });
}

function mapPositionRow(row: RawPaperPositionRow): PersistedPaperPositionMeta {
  const base = PaperPositionSchema.parse({
    id: row.id,
    accountId: row.account_id,
    entryOrderId: row.entry_order_id,
    symbol: row.symbol,
    side: row.side,
    qty: row.qty,
    avgEntryPrice: row.avg_entry_price,
    slPrice: row.sl_price,
    tpPrice: row.tp_price,
    invalidationPrice: row.invalidation_price,
    riskAmount: row.risk_amount,
    riskPct: row.risk_pct,
    marginUsed: row.margin_used,
    unrealizedPnl: row.unrealized_pnl,
    realizedPnl: row.realized_pnl,
    feesPaid: row.fees_paid,
    slippagePaid: row.slippage_paid,
    status: row.status,
    closeReason: row.close_reason,
    exitPrice: row.effective_exit_price ?? row.exit_price,
    realizedRr: row.realized_rr,
    openedUtcMs: row.opened_utc_ms,
    closedUtcMs: row.closed_utc_ms,
  });
  return {
    ...base,
    rawEntryPrice: row.raw_entry_price,
    entryFee: row.entry_fee,
    entrySlippage: row.entry_slippage,
    effectiveExitPrice: row.effective_exit_price,
  };
}

function mapFillRow(row: RawPaperFillRow): PaperFill {
  return PaperFillSchema.parse({
    id: row.id,
    orderId: row.order_id,
    positionId: row.position_id,
    symbol: row.symbol,
    side: row.side,
    price: row.price,
    qty: row.qty,
    fee: row.fee,
    slippage: row.slippage,
    isExit: row.is_exit === 1,
    filledUtcMs: row.filled_utc_ms,
  });
}

/**
 * Physically isolated `PAPER_SIMULATED` & Bar-by-Bar Replay repository (`DATABASE.md §6.4, §8`).
 * Zero access to `live_*` or `approval_requests` tables.
 */
export class PaperTradingRepo {
  readonly #sqlite: Database.Database;
  readonly #auditRepo: AuditRepo;
  readonly #clock: Clock;

  constructor(sqlite: Database.Database, auditRepo: AuditRepo, clock: Clock) {
    this.#sqlite = sqlite;
    this.#auditRepo = auditRepo;
    this.#clock = clock;
  }

  ensureDefaultAccount(initialBalance = '10000.00'): PaperAccount {
    const nowUtcMs = this.#clock.nowUtcMs();
    const dailyDate = formatUtcDate(nowUtcMs);

    this.#sqlite
      .prepare(
        `INSERT OR IGNORE INTO paper_accounts (
          id, name, mode, base_currency, initial_balance, current_balance, equity,
          unrealized_pnl, realized_pnl, used_margin, free_margin, open_risk_amount, open_risk_pct,
          consecutive_losses, daily_realized_pnl, daily_loss_pct, daily_trade_count, daily_window_date_utc,
          tilt_locked, tilt_lock_reason, is_replay, reset_epoch, created_utc_ms, updated_utc_ms
        ) VALUES (?, 'Default Paper', 'PAPER_SIMULATED', 'USDT', ?, ?, ?, '0.00', '0.00', '0.00', ?, '0.00', 0, 0, '0.00', 0, 0, ?, 0, NULL, 0, 0, ?, ?)`,
      )
      .run(
        DEFAULT_PAPER_ACCOUNT_ID,
        initialBalance,
        initialBalance,
        initialBalance,
        initialBalance,
        dailyDate,
        nowUtcMs,
        nowUtcMs,
      );

    return this.getAccountById(DEFAULT_PAPER_ACCOUNT_ID)!;
  }

  getAccountById(accountId: string): PaperAccount | null {
    const row = this.#sqlite.prepare('SELECT * FROM paper_accounts WHERE id = ?').get(accountId) as
      RawPaperAccountRow | undefined;
    return row ? mapPaperAccountRow(row) : null;
  }

  getDefaultAccount(): PaperAccount {
    return this.ensureDefaultAccount();
  }

  getDefaultAccountDetail(): PaperAccountDetail {
    const account = this.ensureDefaultAccount();
    const resetRows = this.#sqlite
      .prepare(
        'SELECT * FROM paper_account_resets WHERE account_id = ? ORDER BY reset_utc_ms DESC, id DESC',
      )
      .all(account.id) as RawPaperResetRow[];

    return PaperAccountDetailSchema.parse({
      ...account,
      resetHistory: resetRows.map(mapResetRow),
    });
  }

  getHydratedDefaultLedger(): HydratedPaperLedgerSnapshot {
    const account = this.ensureDefaultAccount();
    const accRow = this.#sqlite
      .prepare('SELECT reset_epoch FROM paper_accounts WHERE id = ?')
      .get(account.id) as { reset_epoch: number };
    const resetEpoch = accRow.reset_epoch;

    const orderRows = this.#sqlite
      .prepare(
        `SELECT * FROM paper_orders
         WHERE account_id = ? AND reset_epoch = ?
         ORDER BY created_utc_ms ASC, id ASC`,
      )
      .all(account.id, resetEpoch) as RawPaperOrderRow[];

    const positionRows = this.#sqlite
      .prepare(
        `SELECT * FROM paper_positions
         WHERE account_id = ? AND reset_epoch = ?
         ORDER BY opened_utc_ms ASC, id ASC`,
      )
      .all(account.id, resetEpoch) as RawPaperPositionRow[];

    const fillRows = this.#sqlite
      .prepare(
        `SELECT * FROM paper_fills
         WHERE account_id = ? AND reset_epoch = ?
         ORDER BY filled_utc_ms ASC, id ASC`,
      )
      .all(account.id, resetEpoch) as RawPaperFillRow[];

    return {
      account,
      resetEpoch,
      orders: orderRows.map(mapOrderRow),
      positions: positionRows.map(mapPositionRow),
      fills: fillRows.map(mapFillRow),
    };
  }

  hasActiveOrdersOrPositionsForSymbol(
    symbol: string,
    accountId = DEFAULT_PAPER_ACCOUNT_ID,
  ): boolean {
    const upper = symbol.trim().toUpperCase();
    const acc = this.#sqlite
      .prepare('SELECT reset_epoch FROM paper_accounts WHERE id = ?')
      .get(accountId) as { reset_epoch: number } | undefined;
    if (!acc) {
      return false;
    }

    const pending = this.#sqlite
      .prepare(
        `SELECT 1 FROM paper_orders
         WHERE account_id = ? AND reset_epoch = ? AND symbol = ? AND status = 'PENDING' LIMIT 1`,
      )
      .get(accountId, acc.reset_epoch, upper);
    if (pending) {
      return true;
    }

    const openPos = this.#sqlite
      .prepare(
        `SELECT 1 FROM paper_positions
         WHERE account_id = ? AND reset_epoch = ? AND symbol = ? AND status = 'OPEN' LIMIT 1`,
      )
      .get(accountId, acc.reset_epoch, upper);
    return openPos !== undefined;
  }

  findOrderByClientOrderId(clientOrderId: string): {
    order: PaperOrder;
    payloadHash: string;
    position: PaperPosition | null;
    fill: PaperFill | null;
  } | null {
    const row = this.#sqlite
      .prepare('SELECT * FROM paper_orders WHERE client_order_id = ? LIMIT 1')
      .get(clientOrderId) as RawPaperOrderRow | undefined;
    if (!row) {
      return null;
    }

    const posRow = this.#sqlite
      .prepare('SELECT * FROM paper_positions WHERE entry_order_id = ? LIMIT 1')
      .get(row.id) as RawPaperPositionRow | undefined;

    const fillRow = this.#sqlite
      .prepare('SELECT * FROM paper_fills WHERE order_id = ? AND is_exit = 0 LIMIT 1')
      .get(row.id) as RawPaperFillRow | undefined;

    return {
      order: mapOrderRow(row),
      payloadHash: row.payload_hash,
      position: posRow ? mapPositionRow(posRow) : null,
      fill: fillRow ? mapFillRow(fillRow) : null,
    };
  }

  getOrderById(id: string): PaperOrder | null {
    const row = this.#sqlite.prepare('SELECT * FROM paper_orders WHERE id = ?').get(id) as
      RawPaperOrderRow | undefined;
    return row ? mapOrderRow(row) : null;
  }

  getPositionById(id: string): PersistedPaperPositionMeta | null {
    const row = this.#sqlite.prepare('SELECT * FROM paper_positions WHERE id = ?').get(id) as
      RawPaperPositionRow | undefined;
    return row ? mapPositionRow(row) : null;
  }

  listOrders(
    options: {
      accountId?: string;
      cursor?: string;
      limit?: number;
      status?: PaperOrder['status'];
      symbol?: string;
      activeEpochOnly?: boolean;
    } = {},
  ): { items: PaperOrder[]; nextCursor: string | null } {
    const accountId = options.accountId ?? DEFAULT_PAPER_ACCOUNT_ID;
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
    const conditions = ['account_id = ?'];
    const params: Array<string | number> = [accountId];

    if (options.activeEpochOnly) {
      const acc = this.#sqlite
        .prepare('SELECT reset_epoch FROM paper_accounts WHERE id = ?')
        .get(accountId) as { reset_epoch: number } | undefined;
      if (acc) {
        conditions.push('reset_epoch = ?');
        params.push(acc.reset_epoch);
      }
    }
    if (options.status !== undefined) {
      conditions.push('status = ?');
      params.push(options.status);
    }
    if (options.symbol !== undefined) {
      conditions.push('symbol = ?');
      params.push(options.symbol.trim().toUpperCase());
    }
    if (options.cursor !== undefined) {
      const { ts, id } = parseTimeIdCursor(options.cursor);
      conditions.push('(created_utc_ms < ? OR (created_utc_ms = ? AND id < ?))');
      params.push(ts, ts, id);
    }

    const rows = this.#sqlite
      .prepare(
        `SELECT * FROM paper_orders
         WHERE ${conditions.join(' AND ')}
         ORDER BY created_utc_ms DESC, id DESC
         LIMIT ?`,
      )
      .all(...params, limit + 1) as RawPaperOrderRow[];

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const last = pageRows.at(-1);

    return {
      items: pageRows.map(mapOrderRow),
      nextCursor: hasMore && last ? `${last.created_utc_ms}:${last.id}` : null,
    };
  }

  listPositions(
    options: {
      accountId?: string;
      status?: PaperPosition['status'];
      symbol?: string;
      activeEpochOnly?: boolean;
    } = {},
  ): PaperPosition[] {
    const accountId = options.accountId ?? DEFAULT_PAPER_ACCOUNT_ID;
    const conditions = ['account_id = ?'];
    const params: Array<string | number> = [accountId];

    if (options.activeEpochOnly) {
      const acc = this.#sqlite
        .prepare('SELECT reset_epoch FROM paper_accounts WHERE id = ?')
        .get(accountId) as { reset_epoch: number } | undefined;
      if (acc) {
        conditions.push('reset_epoch = ?');
        params.push(acc.reset_epoch);
      }
    }
    if (options.status !== undefined) {
      conditions.push('status = ?');
      params.push(options.status);
    }
    if (options.symbol !== undefined) {
      conditions.push('symbol = ?');
      params.push(options.symbol.trim().toUpperCase());
    }

    const rows = this.#sqlite
      .prepare(
        `SELECT * FROM paper_positions
         WHERE ${conditions.join(' AND ')}
         ORDER BY opened_utc_ms DESC, id DESC`,
      )
      .all(...params) as RawPaperPositionRow[];

    return rows.map((row) => PaperPositionSchema.parse(mapPositionRow(row)));
  }

  listFills(
    options: {
      accountId?: string;
      cursor?: string;
      limit?: number;
      symbol?: string;
      orderId?: string;
      activeEpochOnly?: boolean;
    } = {},
  ): { items: PaperFill[]; nextCursor: string | null } {
    const accountId = options.accountId ?? DEFAULT_PAPER_ACCOUNT_ID;
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
    const conditions = ['account_id = ?'];
    const params: Array<string | number> = [accountId];

    if (options.activeEpochOnly) {
      const acc = this.#sqlite
        .prepare('SELECT reset_epoch FROM paper_accounts WHERE id = ?')
        .get(accountId) as { reset_epoch: number } | undefined;
      if (acc) {
        conditions.push('reset_epoch = ?');
        params.push(acc.reset_epoch);
      }
    }
    if (options.symbol !== undefined) {
      conditions.push('symbol = ?');
      params.push(options.symbol.trim().toUpperCase());
    }
    if (options.orderId !== undefined) {
      conditions.push('order_id = ?');
      params.push(options.orderId);
    }
    if (options.cursor !== undefined) {
      const { ts, id } = parseTimeIdCursor(options.cursor);
      conditions.push('(filled_utc_ms < ? OR (filled_utc_ms = ? AND id < ?))');
      params.push(ts, ts, id);
    }

    const rows = this.#sqlite
      .prepare(
        `SELECT * FROM paper_fills
         WHERE ${conditions.join(' AND ')}
         ORDER BY filled_utc_ms DESC, id DESC
         LIMIT ?`,
      )
      .all(...params, limit + 1) as RawPaperFillRow[];

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const last = pageRows.at(-1);

    return {
      items: pageRows.map(mapFillRow),
      nextCursor: hasMore && last ? `${last.filled_utc_ms}:${last.id}` : null,
    };
  }

  commitOrderPlacement(input: CommitPaperOrderPlacementInput): {
    account: PaperAccount;
    order: PaperOrder;
    position: PaperPosition | null;
    fill: PaperFill | null;
  } {
    const nowUtcMs = this.#clock.nowUtcMs();
    const orderId = ulid(nowUtcMs);
    const posId = input.position ? ulid(nowUtcMs) : null;
    const fillId = input.fill ? ulid(nowUtcMs) : null;

    const order: PaperOrder = {
      ...input.order,
      id: orderId,
    };
    const position: PersistedPaperPositionMeta | null =
      input.position && posId
        ? {
            ...input.position,
            id: posId,
            entryOrderId: orderId,
          }
        : null;
    const fill: PaperFill | null =
      input.fill && fillId && posId
        ? {
            ...input.fill,
            id: fillId,
            orderId,
            positionId: posId,
          }
        : null;

    const txn = this.#sqlite.transaction(() => {
      const accRow = this.#sqlite
        .prepare('SELECT reset_epoch FROM paper_accounts WHERE id = ?')
        .get(input.account.id) as { reset_epoch: number } | undefined;
      if (!accRow) {
        throw new PaperTradingRepoError(
          'NOT_FOUND',
          `Paper account '${input.account.id}' not found.`,
        );
      }
      const epoch = accRow.reset_epoch;

      this.#sqlite
        .prepare(
          `INSERT INTO paper_orders (
            id, account_id, reset_epoch, client_order_id, signal_id, strategy_version_id,
            symbol, side, order_type, qty, entry_price, sl_price, tp_price, invalidation_price,
            status, source_context, filled_qty, avg_fill_price, reject_reason, payload_hash,
            created_utc_ms, updated_utc_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          order.id,
          order.accountId,
          epoch,
          order.clientOrderId,
          order.signalId,
          order.strategyVersionId,
          order.symbol,
          order.side,
          order.orderType,
          order.qty,
          order.entryPrice,
          order.slPrice,
          order.tpPrice,
          order.invalidationPrice,
          order.status,
          order.sourceContext,
          order.filledQty,
          order.avgFillPrice,
          order.rejectReason,
          input.payloadHash,
          order.createdUtcMs,
          order.updatedUtcMs,
        );

      if (position) {
        this.#insertPositionRow(position, epoch);
      }
      if (fill) {
        this.#insertFillRow(fill, input.account.id, epoch);
      }

      this.#updateAccountRow(input.account);
      this.#syncPaperRiskStateRow(input.account);

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'RiskEvaluated',
        occurredUtcMs: nowUtcMs,
        source: input.audit.source,
        correlationId: input.audit.correlationId ?? order.clientOrderId,
        payload: {
          mode: 'PAPER_SIMULATED',
          scope: 'PAPER',
          clientOrderId: order.clientOrderId,
          symbol: order.symbol,
          ...input.riskSummary,
        },
      });

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'OrderIntentCreated',
        occurredUtcMs: nowUtcMs,
        source: input.audit.source,
        correlationId: input.audit.correlationId ?? order.clientOrderId,
        payload: {
          mode: 'PAPER_SIMULATED',
          accountId: order.accountId,
          orderId: order.id,
          clientOrderId: order.clientOrderId,
          symbol: order.symbol,
          side: order.side,
          orderType: order.orderType,
          qty: order.qty,
          entryPrice: order.entryPrice,
          slPrice: order.slPrice,
          tpPrice: order.tpPrice,
          status: order.status,
        },
      });

      if (fill && position) {
        this.#auditRepo.appendInCurrentTransaction({
          eventType: 'OrderFilled',
          occurredUtcMs: fill.filledUtcMs,
          source: input.audit.source,
          correlationId: input.audit.correlationId ?? order.clientOrderId,
          payload: {
            mode: 'PAPER_SIMULATED',
            orderId: order.id,
            positionId: position.id,
            fillId: fill.id,
            symbol: fill.symbol,
            side: fill.side,
            price: fill.price,
            qty: fill.qty,
            fee: fill.fee,
            slippage: fill.slippage,
          },
        });
      }
    });

    txn.immediate();

    return {
      account: this.getAccountById(input.account.id)!,
      order: this.getOrderById(order.id)!,
      position: position ? PaperPositionSchema.parse(this.getPositionById(position.id)!) : null,
      fill: fill
        ? (this.listFills({ accountId: input.account.id, orderId: order.id, limit: 1 }).items[0] ??
          fill)
        : null,
    };
  }

  commitOrderCancel(input: CommitPaperOrderCancelInput): {
    account: PaperAccount;
    order: PaperOrder;
  } {
    const nowUtcMs = this.#clock.nowUtcMs();
    const txn = this.#sqlite.transaction(() => {
      const existing = this.#sqlite
        .prepare('SELECT status FROM paper_orders WHERE id = ? AND account_id = ?')
        .get(input.order.id, input.accountId) as { status: string } | undefined;

      if (!existing) {
        throw new PaperTradingRepoError('NOT_FOUND', `Paper order '${input.order.id}' not found.`);
      }
      if (existing.status !== 'PENDING') {
        throw new PaperTradingRepoError(
          'CONFLICT',
          `Cannot cancel paper order '${input.order.id}' in status '${existing.status}'.`,
        );
      }

      this.#sqlite
        .prepare('UPDATE paper_orders SET status = ?, updated_utc_ms = ? WHERE id = ?')
        .run('CANCELLED', input.order.updatedUtcMs, input.order.id);

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'PaperOrderCancelled',
        occurredUtcMs: nowUtcMs,
        source: input.audit.source,
        correlationId: input.audit.correlationId ?? input.order.clientOrderId,
        payload: {
          mode: 'PAPER_SIMULATED',
          accountId: input.accountId,
          orderId: input.order.id,
          clientOrderId: input.order.clientOrderId,
          symbol: input.order.symbol,
        },
      });
    });

    txn.immediate();

    return {
      account: this.getAccountById(input.accountId)!,
      order: this.getOrderById(input.order.id)!,
    };
  }

  commitLedgerTick(input: CommitPaperLedgerTickInput): {
    account: PaperAccount;
    newPositions: PaperPosition[];
    updatedPositions: PaperPosition[];
    newFills: PaperFill[];
  } {
    const nowUtcMs = this.#clock.nowUtcMs();
    const posIdRemap = new Map<string, string>();
    const persistedNewPositions: PersistedPaperPositionMeta[] = [];

    for (const pos of input.newPositions) {
      const dbPosId = ulid(nowUtcMs);
      posIdRemap.set(pos.id, dbPosId);
      persistedNewPositions.push({ ...pos, id: dbPosId });
    }

    const persistedNewFills: PaperFill[] = input.newFills.map((fill) => ({
      ...fill,
      id: ulid(nowUtcMs),
      positionId: posIdRemap.get(fill.positionId) ?? fill.positionId,
    }));

    const txn = this.#sqlite.transaction(() => {
      const accRow = this.#sqlite
        .prepare('SELECT reset_epoch FROM paper_accounts WHERE id = ?')
        .get(input.account.id) as { reset_epoch: number } | undefined;
      if (!accRow) {
        throw new PaperTradingRepoError(
          'NOT_FOUND',
          `Paper account '${input.account.id}' not found.`,
        );
      }
      const epoch = accRow.reset_epoch;

      for (const ord of input.updatedOrders) {
        this.#sqlite
          .prepare(
            `UPDATE paper_orders
             SET status = ?, filled_qty = ?, avg_fill_price = ?, reject_reason = ?, updated_utc_ms = ?
             WHERE id = ?`,
          )
          .run(
            ord.status,
            ord.filledQty,
            ord.avgFillPrice,
            ord.rejectReason,
            ord.updatedUtcMs,
            ord.id,
          );
      }

      for (const pos of persistedNewPositions) {
        this.#insertPositionRow(pos, epoch);
      }

      for (const pos of input.updatedPositions) {
        this.#sqlite
          .prepare(
            `UPDATE paper_positions
             SET unrealized_pnl = ?, realized_pnl = ?, fees_paid = ?, slippage_paid = ?,
                 status = ?, close_reason = ?, exit_price = ?, effective_exit_price = ?,
                 realized_rr = ?, closed_utc_ms = ?
             WHERE id = ?`,
          )
          .run(
            pos.unrealizedPnl,
            pos.realizedPnl,
            pos.feesPaid,
            pos.slippagePaid,
            pos.status,
            pos.closeReason,
            pos.exitPrice,
            pos.effectiveExitPrice,
            pos.realizedRr,
            pos.closedUtcMs,
            pos.id,
          );
      }

      for (const fill of persistedNewFills) {
        this.#insertFillRow(fill, input.account.id, epoch);
        if (!fill.isExit) {
          this.#auditRepo.appendInCurrentTransaction({
            eventType: 'OrderFilled',
            occurredUtcMs: fill.filledUtcMs,
            source: input.audit.source,
            correlationId: input.audit.correlationId ?? fill.orderId,
            payload: {
              mode: 'PAPER_SIMULATED',
              orderId: fill.orderId,
              positionId: fill.positionId,
              fillId: fill.id,
              symbol: fill.symbol,
              side: fill.side,
              price: fill.price,
              qty: fill.qty,
              fee: fill.fee,
              slippage: fill.slippage,
            },
          });
        }
      }

      for (const pos of [...persistedNewPositions, ...input.updatedPositions]) {
        if (pos.status === 'CLOSED') {
          this.#auditRepo.appendInCurrentTransaction({
            eventType: 'PositionClosed',
            occurredUtcMs: pos.closedUtcMs ?? nowUtcMs,
            source: input.audit.source,
            correlationId: input.audit.correlationId ?? pos.id,
            payload: {
              mode: 'PAPER_SIMULATED',
              accountId: pos.accountId,
              positionId: pos.id,
              symbol: pos.symbol,
              side: pos.side,
              closeReason: pos.closeReason,
              exitPrice: pos.exitPrice,
              realizedPnl: pos.realizedPnl,
              realizedRr: pos.realizedRr,
            },
          });
        }
      }

      if (input.triggeredTilt) {
        this.#auditRepo.appendInCurrentTransaction({
          eventType: 'TiltLockEngaged',
          occurredUtcMs: nowUtcMs,
          source: input.audit.source,
          correlationId: input.audit.correlationId ?? input.account.id,
          payload: {
            mode: 'PAPER_SIMULATED',
            scope: 'PAPER',
            accountId: input.account.id,
            reason: input.account.tiltLockReason,
            consecutiveLosses: input.account.consecutiveLosses,
            dailyLossPct: input.account.dailyLossPct,
          },
        });
      }

      this.#updateAccountRow(input.account);
      if (!input.account.isReplay) {
        this.#syncPaperRiskStateRow(input.account);
      }
    });

    txn.immediate();

    return {
      account: this.getAccountById(input.account.id)!,
      newPositions: persistedNewPositions.map((p) => PaperPositionSchema.parse(p)),
      updatedPositions: input.updatedPositions.map((p) => PaperPositionSchema.parse(p)),
      newFills: persistedNewFills,
    };
  }

  resetDefaultAccount(input: {
    readonly initialBalance: string;
    readonly reason: string;
    readonly audit: PaperAuditMeta;
  }): PaperAccountDetail {
    const nowUtcMs = this.#clock.nowUtcMs();
    const dailyDate = formatUtcDate(nowUtcMs);
    const resetId = ulid(nowUtcMs);

    const txn = this.#sqlite.transaction(() => {
      const current = this.ensureDefaultAccount(input.initialBalance);
      const row = this.#sqlite
        .prepare('SELECT reset_epoch FROM paper_accounts WHERE id = ?')
        .get(current.id) as { reset_epoch: number };

      const nextEpoch = row.reset_epoch + 1;

      this.#sqlite
        .prepare(
          `UPDATE paper_orders
           SET status = 'CANCELLED', updated_utc_ms = ?
           WHERE account_id = ? AND reset_epoch = ? AND status = 'PENDING'`,
        )
        .run(nowUtcMs, current.id, row.reset_epoch);

      this.#sqlite
        .prepare(
          `UPDATE paper_positions
           SET status = 'CLOSED', close_reason = 'MANUAL', closed_utc_ms = ?
           WHERE account_id = ? AND reset_epoch = ? AND status = 'OPEN'`,
        )
        .run(nowUtcMs, current.id, row.reset_epoch);

      this.#sqlite
        .prepare(
          `INSERT INTO paper_account_resets (
            id, account_id, previous_balance, previous_equity, new_initial_balance, reason, reset_utc_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          resetId,
          current.id,
          current.currentBalance,
          current.equity,
          input.initialBalance,
          input.reason,
          nowUtcMs,
        );

      this.#sqlite
        .prepare(
          `UPDATE paper_accounts
           SET initial_balance = ?,
               current_balance = ?,
               equity = ?,
               unrealized_pnl = '0.00',
               realized_pnl = '0.00',
               used_margin = '0.00',
               free_margin = ?,
               open_risk_amount = '0.00',
               open_risk_pct = 0,
               consecutive_losses = 0,
               daily_realized_pnl = '0.00',
               daily_loss_pct = 0,
               daily_trade_count = 0,
               daily_window_date_utc = ?,
               tilt_locked = 0,
               tilt_lock_reason = NULL,
               reset_epoch = ?,
               updated_utc_ms = ?
           WHERE id = ?`,
        )
        .run(
          input.initialBalance,
          input.initialBalance,
          input.initialBalance,
          input.initialBalance,
          dailyDate,
          nextEpoch,
          nowUtcMs,
          current.id,
        );

      // Reset PAPER risk_state counters cleanly while strictly preserving emergency_stop_engaged and LIVE scope
      this.#sqlite
        .prepare(
          `UPDATE risk_state
           SET daily_realized_pnl = '0',
               daily_loss_pct = 0.0,
               daily_trade_count = 0,
               daily_window_date_utc = ?,
               weekly_realized_pnl = '0',
               weekly_loss_pct = 0.0,
               consecutive_losses = 0,
               tilt_locked = 0,
               tilt_lock_reason = NULL,
               tilt_cooldown_until_utc_ms = NULL,
               updated_utc_ms = ?
           WHERE scope = 'PAPER'`,
        )
        .run(dailyDate, nowUtcMs);

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'PaperAccountReset',
        occurredUtcMs: nowUtcMs,
        source: input.audit.source,
        correlationId: input.audit.correlationId ?? resetId,
        payload: {
          mode: 'PAPER_SIMULATED',
          accountId: current.id,
          resetId,
          resetEpoch: nextEpoch,
          previousBalance: current.currentBalance,
          previousEquity: current.equity,
          newInitialBalance: input.initialBalance,
          reason: input.reason,
        },
      });
    });

    txn.immediate();

    return this.getDefaultAccountDetail();
  }

  overridePaperTilt(input: {
    readonly reason: string;
    readonly audit: PaperAuditMeta;
  }): PaperAccount {
    const nowUtcMs = this.#clock.nowUtcMs();
    const txn = this.#sqlite.transaction(() => {
      const account = this.ensureDefaultAccount();
      this.#sqlite
        .prepare(
          `UPDATE paper_accounts
           SET tilt_locked = 0, tilt_lock_reason = NULL, consecutive_losses = 0, updated_utc_ms = ?
           WHERE id = ?`,
        )
        .run(nowUtcMs, account.id);

      this.#sqlite
        .prepare(
          `UPDATE risk_state
           SET tilt_locked = 0, tilt_lock_reason = NULL, tilt_cooldown_until_utc_ms = NULL,
               consecutive_losses = 0, updated_utc_ms = ?
           WHERE scope = 'PAPER'`,
        )
        .run(nowUtcMs);

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'TiltOverrideUsed',
        occurredUtcMs: nowUtcMs,
        source: input.audit.source,
        correlationId: input.audit.correlationId ?? account.id,
        payload: {
          mode: 'PAPER_SIMULATED',
          scope: 'PAPER',
          accountId: account.id,
          reason: input.reason,
        },
      });
    });

    txn.immediate();
    return this.getDefaultAccount();
  }

  createReplaySessionRecord(input: CreateReplaySessionRecordInput): PersistedReplaySessionRecord {
    const nowUtcMs = this.#clock.nowUtcMs();
    const acc = input.paperAccount;
    if (!acc.isReplay) {
      throw new PaperTradingRepoError(
        'VALIDATION_ERROR',
        'Replay sessions must bind strictly to paper_accounts (is_replay = 1).',
      );
    }

    const configJson = canonicalJsonStringify(input.config);

    const txn = this.#sqlite.transaction(() => {
      this.#sqlite
        .prepare(
          `INSERT INTO paper_accounts (
            id, name, mode, base_currency, initial_balance, current_balance, equity,
            unrealized_pnl, realized_pnl, used_margin, free_margin, open_risk_amount, open_risk_pct,
            consecutive_losses, daily_realized_pnl, daily_loss_pct, daily_trade_count, daily_window_date_utc,
            tilt_locked, tilt_lock_reason, is_replay, reset_epoch, created_utc_ms, updated_utc_ms
          ) VALUES (?, ?, 'PAPER_SIMULATED', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)`,
        )
        .run(
          acc.id,
          acc.name,
          acc.baseCurrency,
          acc.initialBalance,
          acc.currentBalance,
          acc.equity,
          acc.unrealizedPnl,
          acc.realizedPnl,
          acc.usedMargin,
          acc.freeMargin,
          acc.openRiskAmount,
          acc.openRiskPct,
          acc.consecutiveLosses,
          acc.dailyRealizedPnl,
          acc.dailyLossPct,
          acc.dailyTradeCount,
          acc.dailyWindowDateUtc,
          acc.tiltLocked ? 1 : 0,
          acc.tiltLockReason,
          acc.createdUtcMs,
          acc.updatedUtcMs,
        );

      const status = input.totalBars === 0 ? 'COMPLETED' : 'PAUSED';
      this.#sqlite
        .prepare(
          `INSERT INTO replay_sessions (
            id, paper_account_id, strategy_version_id, provider, is_mock,
            symbol, tf, start_utc_ms, end_utc_ms, current_bar_index, total_bars,
            status, config_json, run_hash, last_snapshot_json, created_utc_ms, updated_utc_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, -1, ?, ?, ?, ?, NULL, ?, ?)`,
        )
        .run(
          input.sessionId,
          acc.id,
          input.strategyVersionId,
          input.provider,
          input.isMock ? 1 : 0,
          input.config.symbol,
          input.config.tf,
          input.config.startUtcMs,
          input.config.endUtcMs,
          input.totalBars,
          status,
          configJson,
          input.runHash,
          nowUtcMs,
          nowUtcMs,
        );

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'ReplaySessionCreated',
        occurredUtcMs: nowUtcMs,
        source: input.audit.source,
        correlationId: input.audit.correlationId ?? input.sessionId,
        payload: {
          mode: 'PAPER_SIMULATED',
          sessionId: input.sessionId,
          paperAccountId: acc.id,
          isReplay: true,
          strategyVersionId: input.strategyVersionId,
          provider: input.provider,
          isMock: input.isMock,
          symbol: input.config.symbol,
          tf: input.config.tf,
          totalBars: input.totalBars,
          runHash: input.runHash,
        },
      });
    });

    txn.immediate();
    return this.getReplaySessionRecord(input.sessionId)!;
  }

  updateReplaySessionStep(input: UpdateReplaySessionStepInput): PersistedReplaySessionRecord {
    const nowUtcMs = this.#clock.nowUtcMs();
    const lastSnapshotJson = JSON.stringify(input.lastSnapshot);

    const txn = this.#sqlite.transaction(() => {
      this.#updateAccountRow(input.paperAccount);
      this.#sqlite
        .prepare(
          `UPDATE replay_sessions
           SET current_bar_index = ?, status = ?, run_hash = ?, last_snapshot_json = ?, updated_utc_ms = ?
           WHERE id = ?`,
        )
        .run(
          input.currentBarIndex,
          input.status,
          input.runHash,
          lastSnapshotJson,
          nowUtcMs,
          input.sessionId,
        );

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'ReplaySessionStepped',
        occurredUtcMs: nowUtcMs,
        source: input.audit.source,
        correlationId: input.audit.correlationId ?? input.sessionId,
        payload: {
          mode: 'PAPER_SIMULATED',
          sessionId: input.sessionId,
          paperAccountId: input.paperAccount.id,
          barIndex: input.currentBarIndex,
          status: input.status,
          runHash: input.runHash,
          equity: input.paperAccount.equity,
        },
      });
    });

    txn.immediate();
    return this.getReplaySessionRecord(input.sessionId)!;
  }

  getReplaySessionRecord(sessionId: string): PersistedReplaySessionRecord | null {
    const row = this.#sqlite
      .prepare('SELECT * FROM replay_sessions WHERE id = ?')
      .get(sessionId) as RawReplaySessionRow | undefined;
    if (!row) {
      return null;
    }

    const lastSnapshot = row.last_snapshot_json
      ? ReplayStepSnapshotSchema.parse(JSON.parse(row.last_snapshot_json) as unknown)
      : null;

    const provenance: DataProvenance = {
      source: row.provider,
      isMock: row.is_mock === 1,
      feedState: 'HEALTHY',
      asOfUtcMs: lastSnapshot?.evaluationNowUtc ?? row.end_utc_ms,
    };

    const state = ReplaySessionStateSchema.parse({
      id: row.id,
      mode: 'PAPER_SIMULATED',
      provenance,
      paperAccountId: row.paper_account_id,
      symbol: row.symbol,
      tf: row.tf,
      strategyVersionId: row.strategy_version_id,
      startUtcMs: row.start_utc_ms,
      endUtcMs: row.end_utc_ms,
      currentBarIndex: row.current_bar_index,
      totalBars: row.total_bars,
      currentUtcMs: lastSnapshot?.evaluationNowUtc ?? null,
      status: row.status,
      lastSnapshot,
      runHash: row.run_hash,
    });

    return {
      state,
      config: BacktestConfigSchema.parse(JSON.parse(row.config_json) as unknown),
      provider: row.provider,
      isMock: row.is_mock === 1,
    };
  }

  #insertPositionRow(pos: PersistedPaperPositionMeta, epoch: number): void {
    this.#sqlite
      .prepare(
        `INSERT INTO paper_positions (
          id, account_id, reset_epoch, entry_order_id, symbol, side, qty,
          raw_entry_price, avg_entry_price, sl_price, tp_price, invalidation_price,
          risk_amount, risk_pct, margin_used, entry_fee, entry_slippage,
          unrealized_pnl, realized_pnl, fees_paid, slippage_paid,
          status, close_reason, exit_price, effective_exit_price, realized_rr,
          opened_utc_ms, closed_utc_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        pos.id,
        pos.accountId,
        epoch,
        pos.entryOrderId,
        pos.symbol,
        pos.side,
        pos.qty,
        pos.rawEntryPrice,
        pos.avgEntryPrice,
        pos.slPrice,
        pos.tpPrice,
        pos.invalidationPrice,
        pos.riskAmount,
        pos.riskPct,
        pos.marginUsed,
        pos.entryFee,
        pos.entrySlippage,
        pos.unrealizedPnl,
        pos.realizedPnl,
        pos.feesPaid,
        pos.slippagePaid,
        pos.status,
        pos.closeReason,
        pos.exitPrice,
        pos.effectiveExitPrice,
        pos.realizedRr,
        pos.openedUtcMs,
        pos.closedUtcMs,
      );
  }

  #insertFillRow(fill: PaperFill, accountId: string, epoch: number): void {
    this.#sqlite
      .prepare(
        `INSERT INTO paper_fills (
          id, account_id, reset_epoch, order_id, position_id, symbol, side,
          price, qty, fee, slippage, is_exit, filled_utc_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        fill.id,
        accountId,
        epoch,
        fill.orderId,
        fill.positionId,
        fill.symbol,
        fill.side,
        fill.price,
        fill.qty,
        fill.fee,
        fill.slippage,
        fill.isExit ? 1 : 0,
        fill.filledUtcMs,
      );
  }

  #updateAccountRow(account: PaperAccount): void {
    this.#sqlite
      .prepare(
        `UPDATE paper_accounts
         SET current_balance = ?, equity = ?, unrealized_pnl = ?, realized_pnl = ?,
             used_margin = ?, free_margin = ?, open_risk_amount = ?, open_risk_pct = ?,
             consecutive_losses = ?, daily_realized_pnl = ?, daily_loss_pct = ?,
             daily_trade_count = ?, daily_window_date_utc = ?,
             tilt_locked = ?, tilt_lock_reason = ?, updated_utc_ms = ?
         WHERE id = ?`,
      )
      .run(
        account.currentBalance,
        account.equity,
        account.unrealizedPnl,
        account.realizedPnl,
        account.usedMargin,
        account.freeMargin,
        account.openRiskAmount,
        account.openRiskPct,
        account.consecutiveLosses,
        account.dailyRealizedPnl,
        account.dailyLossPct,
        account.dailyTradeCount,
        account.dailyWindowDateUtc,
        account.tiltLocked ? 1 : 0,
        account.tiltLockReason,
        account.updatedUtcMs,
        account.id,
      );
  }

  #syncPaperRiskStateRow(account: PaperAccount): void {
    this.#sqlite
      .prepare(
        `UPDATE risk_state
         SET daily_realized_pnl = ?,
             daily_loss_pct = ?,
             daily_trade_count = ?,
             daily_window_date_utc = ?,
             consecutive_losses = ?,
             tilt_locked = ?,
             tilt_lock_reason = ?,
             updated_utc_ms = ?
         WHERE scope = 'PAPER'`,
      )
      .run(
        account.dailyRealizedPnl,
        account.dailyLossPct,
        account.dailyTradeCount,
        account.dailyWindowDateUtc,
        account.consecutiveLosses,
        account.tiltLocked ? 1 : 0,
        account.tiltLockReason,
        account.updatedUtcMs,
      );
  }
}
