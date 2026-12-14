import type Database from 'better-sqlite3';
import { ulid } from 'ulid';
import {
  BacktestConfigSchema,
  BacktestEquityPointSchema,
  BacktestGradeBreakdownSchema,
  BacktestMetricsSchema,
  BacktestRunDetailSchema,
  BacktestRunSummarySchema,
  BacktestTradeRecordSchema,
  DataProvenanceSchema,
  TimeframeSchema,
  type BacktestConfig,
  type BacktestResult,
  type BacktestRunDetail,
  type BacktestRunSummary,
  type BacktestTradeRecord,
  type Clock,
  type FeedState,
  type SetupGrade,
  type Timeframe,
} from '@liqora/contracts';
import { canonicalJsonStringify } from '../audit-redactor.js';
import type { AuditRepo } from './audit-repo.js';

export type BacktestRepoErrorCode = 'NOT_FOUND' | 'VALIDATION_ERROR';

export class BacktestRepoError extends Error {
  readonly code: BacktestRepoErrorCode;

  constructor(code: BacktestRepoErrorCode, message: string) {
    super(message);
    this.name = 'BacktestRepoError';
    this.code = code;
  }
}

export interface BacktestAuditMeta {
  readonly source: string;
  readonly correlationId?: string | null;
}

export interface SaveBacktestRunInput {
  readonly strategyId: string;
  readonly strategyVersionId: string;
  readonly strategyVersion: number;
  readonly strategyHash: string;
  readonly provider: string;
  readonly isMock: boolean;
  readonly feedState: FeedState;
  readonly config: BacktestConfig;
  readonly result: BacktestResult;
  readonly audit: BacktestAuditMeta;
}

export interface ListBacktestRunsOptions {
  readonly cursor?: string;
  readonly limit?: number;
  readonly symbol?: string;
  readonly tf?: Timeframe;
  readonly strategyVersionId?: string;
}

export interface ListBacktestRunsResult {
  readonly items: BacktestRunSummary[];
  readonly nextCursor: string | null;
}

export interface ListBacktestTradesOptions {
  readonly cursor?: string;
  readonly limit?: number;
  readonly grade?: SetupGrade;
}

export interface ListBacktestTradesResult {
  readonly items: BacktestTradeRecord[];
  readonly nextCursor: string | null;
}

interface RawBacktestRunRow {
  id: string;
  strategy_id: string;
  strategy_version_id: string;
  strategy_version: number;
  strategy_hash: string;
  provider: string;
  is_mock: number;
  symbol: string;
  tf: string;
  start_utc_ms: number;
  end_utc_ms: number;
  dataset_hash: string;
  run_hash: string;
  config_json: string;
  cost_model_json: string;
  initial_balance: string;
  engine_version: string;
  trade_count: number;
  net_pnl: string;
  net_pnl_pct: number;
  win_rate: number;
  profit_factor: number;
  max_drawdown_pct: number;
  avg_win: string;
  avg_loss: string;
  avg_rr: number;
  grade_breakdown_json: string;
  metrics_json: string;
  equity_curve_json: string;
  trade_log_json: string;
  status: string;
  created_utc_ms: number;
  completed_utc_ms: number | null;
}

interface RawBacktestTradeRow {
  id: string;
  backtest_run_id: string;
  trade_number: number;
  side: string;
  grade: string;
  signal_confirmed_at_utc: number;
  entry_utc_ms: number;
  exit_utc_ms: number;
  entry_price: string;
  effective_entry_price: string;
  sl_price: string;
  tp_price: string;
  exit_price: string;
  effective_exit_price: string;
  qty: string;
  risk_amount: string;
  fees: string;
  slippage: string;
  gross_pnl: string;
  pnl: string;
  realized_rr: number;
  exit_reason: string;
  evidence_json: string;
}

function parseCursorPair(cursor: string): { createdUtcMs: number; id: string } {
  const parts = cursor.split(':');
  if (parts.length !== 2) {
    throw new BacktestRepoError('VALIDATION_ERROR', 'Invalid pagination cursor.');
  }
  const createdUtcMs = Number(parts[0]);
  const id = parts[1];
  if (!Number.isSafeInteger(createdUtcMs) || !id) {
    throw new BacktestRepoError('VALIDATION_ERROR', 'Invalid pagination cursor.');
  }
  return { createdUtcMs, id };
}

function mapRunSummary(row: RawBacktestRunRow): BacktestRunSummary {
  const asOfUtcMs = row.completed_utc_ms ?? row.end_utc_ms;
  return BacktestRunSummarySchema.parse({
    id: row.id,
    mode: 'PAPER_SIMULATED',
    strategyId: row.strategy_id,
    strategyVersionId: row.strategy_version_id,
    strategyVersion: row.strategy_version,
    strategyHash: row.strategy_hash,
    provider: row.provider,
    isMock: row.is_mock === 1,
    provenance: DataProvenanceSchema.parse({
      source: row.provider,
      isMock: row.is_mock === 1,
      feedState: 'HEALTHY',
      asOfUtcMs,
    }),
    symbol: row.symbol,
    tf: row.tf,
    startUtcMs: row.start_utc_ms,
    endUtcMs: row.end_utc_ms,
    datasetHash: row.dataset_hash,
    runHash: row.run_hash,
    costModel: JSON.parse(row.cost_model_json) as unknown,
    initialBalance: row.initial_balance,
    engineVersion: row.engine_version,
    tradeCount: row.trade_count,
    netPnl: row.net_pnl,
    netPnlPct: row.net_pnl_pct,
    winRate: row.win_rate,
    profitFactor: row.profit_factor,
    maxDrawdownPct: row.max_drawdown_pct,
    avgWin: row.avg_win,
    avgLoss: row.avg_loss,
    avgRr: row.avg_rr,
    gradeBreakdown: BacktestGradeBreakdownSchema.parse(
      JSON.parse(row.grade_breakdown_json) as unknown,
    ),
    status: row.status,
    createdUtcMs: row.created_utc_ms,
    completedUtcMs: row.completed_utc_ms,
  });
}

function mapRunDetail(
  row: RawBacktestRunRow,
  tradeRows: readonly RawBacktestTradeRow[],
): BacktestRunDetail {
  const summary = mapRunSummary(row);
  const trades =
    tradeRows.length > 0
      ? tradeRows.map(mapTradeRow)
      : (JSON.parse(row.trade_log_json) as unknown[]).map((item) =>
          BacktestTradeRecordSchema.parse(item),
        );

  return BacktestRunDetailSchema.parse({
    ...summary,
    config: BacktestConfigSchema.parse(JSON.parse(row.config_json) as unknown),
    metrics: BacktestMetricsSchema.parse(JSON.parse(row.metrics_json) as unknown),
    equityCurve: (JSON.parse(row.equity_curve_json) as unknown[]).map((p) =>
      BacktestEquityPointSchema.parse(p),
    ),
    trades,
  });
}

function mapTradeRow(row: RawBacktestTradeRow): BacktestTradeRecord {
  return BacktestTradeRecordSchema.parse({
    id: row.id,
    tradeNumber: row.trade_number,
    backtestRunId: row.backtest_run_id,
    side: row.side,
    grade: row.grade,
    signalConfirmedAtUtc: row.signal_confirmed_at_utc,
    entryUtcMs: row.entry_utc_ms,
    exitUtcMs: row.exit_utc_ms,
    entryPrice: row.entry_price,
    effectiveEntryPrice: row.effective_entry_price,
    slPrice: row.sl_price,
    tpPrice: row.tp_price,
    exitPrice: row.exit_price,
    effectiveExitPrice: row.effective_exit_price,
    qty: row.qty,
    riskAmount: row.risk_amount,
    fees: row.fees,
    slippage: row.slippage,
    grossPnl: row.gross_pnl,
    pnl: row.pnl,
    realizedRr: row.realized_rr,
    exitReason: row.exit_reason,
    evidence: JSON.parse(row.evidence_json) as unknown,
  });
}

/**
 * Persisted historical backtest runs and trades repository (`DATABASE.md §6.3, §8`).
 * Physically isolated from live execution tables.
 */
export class BacktestRepo {
  readonly #sqlite: Database.Database;
  readonly #auditRepo: AuditRepo;
  readonly #clock: Clock;

  constructor(sqlite: Database.Database, auditRepo: AuditRepo, clock: Clock) {
    this.#sqlite = sqlite;
    this.#auditRepo = auditRepo;
    this.#clock = clock;
  }

  saveBacktestRun(input: SaveBacktestRunInput): BacktestRunDetail {
    const nowUtcMs = this.#clock.nowUtcMs();
    const runId = ulid(nowUtcMs);
    const { result, config } = input;

    const persistedTrades: BacktestTradeRecord[] = result.trades.map((trade) => ({
      ...trade,
      id: ulid(nowUtcMs),
      backtestRunId: runId,
    }));

    const configJson = canonicalJsonStringify(config);
    const costModelJson = canonicalJsonStringify(result.costModel);
    const gradeBreakdownJson = canonicalJsonStringify(result.metrics.gradeBreakdown);
    const metricsJson = canonicalJsonStringify(result.metrics);
    const equityCurveJson = JSON.stringify(result.equityCurve);
    const tradeLogJson = JSON.stringify(persistedTrades);

    const insertRun = this.#sqlite.prepare(`
      INSERT INTO backtest_runs (
        id, strategy_id, strategy_version_id, strategy_version, strategy_hash,
        provider, is_mock, symbol, tf, start_utc_ms, end_utc_ms,
        dataset_hash, run_hash, config_json, cost_model_json, initial_balance,
        engine_version, trade_count, net_pnl, net_pnl_pct, win_rate,
        profit_factor, max_drawdown_pct, avg_win, avg_loss, avg_rr,
        grade_breakdown_json, metrics_json, equity_curve_json, trade_log_json,
        status, created_utc_ms, completed_utc_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertTrade = this.#sqlite.prepare(`
      INSERT INTO backtest_trades (
        id, backtest_run_id, trade_number, side, grade, signal_confirmed_at_utc,
        entry_utc_ms, exit_utc_ms, entry_price, effective_entry_price,
        sl_price, tp_price, exit_price, effective_exit_price,
        qty, risk_amount, fees, slippage, gross_pnl, pnl,
        realized_rr, exit_reason, evidence_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const txn = this.#sqlite.transaction(() => {
      insertRun.run(
        runId,
        input.strategyId,
        input.strategyVersionId,
        input.strategyVersion,
        input.strategyHash,
        input.provider,
        input.isMock ? 1 : 0,
        result.symbol,
        result.tf,
        result.startUtcMs,
        result.endUtcMs,
        result.datasetHash,
        result.runHash,
        configJson,
        costModelJson,
        result.initialBalance,
        result.engineVersion,
        result.metrics.tradeCount,
        result.metrics.netPnl,
        result.metrics.netPnlPct,
        result.metrics.winRate,
        result.metrics.profitFactor,
        result.metrics.maxDrawdownPct,
        result.metrics.avgWin,
        result.metrics.avgLoss,
        result.metrics.avgRealizedRr,
        gradeBreakdownJson,
        metricsJson,
        equityCurveJson,
        tradeLogJson,
        'COMPLETED',
        nowUtcMs,
        nowUtcMs,
      );

      for (const trade of persistedTrades) {
        insertTrade.run(
          trade.id,
          runId,
          trade.tradeNumber,
          trade.side,
          trade.grade,
          trade.signalConfirmedAtUtc,
          trade.entryUtcMs,
          trade.exitUtcMs,
          trade.entryPrice,
          trade.effectiveEntryPrice,
          trade.slPrice,
          trade.tpPrice,
          trade.exitPrice,
          trade.effectiveExitPrice,
          trade.qty,
          trade.riskAmount,
          trade.fees,
          trade.slippage,
          trade.grossPnl,
          trade.pnl,
          trade.realizedRr,
          trade.exitReason,
          canonicalJsonStringify(trade.evidence),
        );
      }

      this.#auditRepo.appendInCurrentTransaction({
        eventType: 'BacktestRunCompleted',
        occurredUtcMs: nowUtcMs,
        source: input.audit.source,
        correlationId: input.audit.correlationId ?? null,
        payload: {
          mode: 'PAPER_SIMULATED',
          backtestRunId: runId,
          strategyId: input.strategyId,
          strategyVersionId: input.strategyVersionId,
          strategyVersion: input.strategyVersion,
          strategyHash: input.strategyHash,
          datasetHash: result.datasetHash,
          runHash: result.runHash,
          provider: input.provider,
          isMock: input.isMock,
          feedState: input.feedState,
          symbol: result.symbol,
          tf: result.tf,
          tradeCount: result.metrics.tradeCount,
          netPnl: result.metrics.netPnl,
          winRate: result.metrics.winRate,
          maxDrawdownPct: result.metrics.maxDrawdownPct,
        },
      });
    });

    txn.immediate();

    const saved = this.getBacktestRunById(runId);
    if (!saved) {
      throw new Error(`Failed to reload persisted backtest run ${runId}`);
    }
    return saved;
  }

  listBacktestRuns(options: ListBacktestRunsOptions = {}): ListBacktestRunsResult {
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
    const conditions: string[] = [];
    const params: Array<string | number> = [];

    if (options.symbol !== undefined) {
      conditions.push('symbol = ?');
      params.push(options.symbol.trim().toUpperCase());
    }
    if (options.tf !== undefined) {
      conditions.push('tf = ?');
      params.push(TimeframeSchema.parse(options.tf));
    }
    if (options.strategyVersionId !== undefined) {
      conditions.push('strategy_version_id = ?');
      params.push(options.strategyVersionId);
    }
    if (options.cursor !== undefined) {
      const { createdUtcMs, id } = parseCursorPair(options.cursor);
      conditions.push('(created_utc_ms < ? OR (created_utc_ms = ? AND id < ?))');
      params.push(createdUtcMs, createdUtcMs, id);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.#sqlite
      .prepare(
        `SELECT * FROM backtest_runs
         ${whereClause}
         ORDER BY created_utc_ms DESC, id DESC
         LIMIT ?`,
      )
      .all(...params, limit + 1) as RawBacktestRunRow[];

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const items = pageRows.map(mapRunSummary);
    const last = pageRows.at(-1);
    const nextCursor = hasMore && last ? `${last.created_utc_ms}:${last.id}` : null;

    return { items, nextCursor };
  }

  getBacktestRunById(id: string): BacktestRunDetail | null {
    const row = this.#sqlite.prepare('SELECT * FROM backtest_runs WHERE id = ?').get(id) as
      RawBacktestRunRow | undefined;
    if (!row) {
      return null;
    }

    const tradeRows = this.#sqlite
      .prepare('SELECT * FROM backtest_trades WHERE backtest_run_id = ? ORDER BY trade_number ASC')
      .all(id) as RawBacktestTradeRow[];

    return mapRunDetail(row, tradeRows);
  }

  listBacktestTrades(
    backtestRunId: string,
    options: ListBacktestTradesOptions = {},
  ): ListBacktestTradesResult | null {
    const runExists = this.#sqlite
      .prepare('SELECT id FROM backtest_runs WHERE id = ? LIMIT 1')
      .get(backtestRunId) as { id: string } | undefined;
    if (!runExists) {
      return null;
    }

    const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
    const conditions = ['backtest_run_id = ?'];
    const params: Array<string | number> = [backtestRunId];

    if (options.grade !== undefined) {
      conditions.push('grade = ?');
      params.push(options.grade);
    }
    if (options.cursor !== undefined) {
      const lastTradeNumber = Number(options.cursor);
      if (!Number.isSafeInteger(lastTradeNumber) || lastTradeNumber < 0) {
        throw new BacktestRepoError('VALIDATION_ERROR', 'Invalid trade pagination cursor.');
      }
      conditions.push('trade_number > ?');
      params.push(lastTradeNumber);
    }

    const rows = this.#sqlite
      .prepare(
        `SELECT * FROM backtest_trades
         WHERE ${conditions.join(' AND ')}
         ORDER BY trade_number ASC
         LIMIT ?`,
      )
      .all(...params, limit + 1) as RawBacktestTradeRow[];

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const items = pageRows.map(mapTradeRow);
    const last = pageRows.at(-1);
    const nextCursor = hasMore && last ? String(last.trade_number) : null;

    return { items, nextCursor };
  }
}
