import type Database from 'better-sqlite3';
import type {
  AlertEvent,
  AnalysisSnapshotPayload,
  AuditVerifyResult,
  BacktestRunDetail,
  Clock,
  JournalEntry,
  PaperAccount,
  PaperOrder,
  PaperPosition,
  RiskState,
  SignalRecord,
  StrategySummary,
  Timeframe,
} from '@liqora/contracts';
import { openReadOnlySqliteConnection, runQuickCheck } from './connection.js';
import { AlertsRepo, type ListAlertsOptions, type ListAlertsResult } from './repos/alerts-repo.js';
import {
  AnalysisRepo,
  type ListSignalsOptions,
  type ListSignalsResult,
} from './repos/analysis-repo.js';
import { AuditRepo } from './repos/audit-repo.js';
import {
  BacktestRepo,
  type ListBacktestRunsOptions,
  type ListBacktestRunsResult,
} from './repos/backtest-repo.js';
import {
  JournalRepo,
  type ListJournalEntriesOptions,
  type ListJournalEntriesResult,
} from './repos/journal-repo.js';
import { DEFAULT_PAPER_ACCOUNT_ID, PaperTradingRepo } from './repos/paper-trading-repo.js';
import { RiskStateRepo } from './repos/risk-state-repo.js';
import { StrategyRepo } from './repos/strategy-repo.js';

export interface ReadOnlyPaperLedgerSnapshot {
  readonly account: PaperAccount | null;
  readonly openPositions: PaperPosition[];
  readonly closedPositions: PaperPosition[];
  readonly recentOrders: PaperOrder[];
}

export interface ReadOnlySystemSummary {
  readonly sqliteQuickCheck: string;
  readonly auditVerification: AuditVerifyResult;
  readonly riskState: {
    readonly paper: RiskState | null;
    readonly live: RiskState | null;
  };
  readonly latestMarketProvenance: ReadonlyArray<{
    readonly symbol: string;
    readonly tf: string;
    readonly source: string;
    readonly isMock: boolean;
    readonly feedState: string;
    readonly asOfUtcMs: number;
  }>;
}

export interface ReadOnlyStorageReaderOptions {
  readonly ownsConnection?: boolean;
  readonly clock?: Clock;
}

/**
 * Strictly read-only storage facade for `apps/mcp-server` (`MCP_CONNECTION.md §5.2`).
 * Never invokes any `INSERT`, `UPDATE`, `DELETE`, or default-seeding mutations.
 */
export class ReadOnlyStorageReader {
  readonly #sqlite: Database.Database;
  readonly #ownsConnection: boolean;
  readonly #auditRepo: AuditRepo;
  readonly #riskStateRepo: RiskStateRepo;
  readonly #analysisRepo: AnalysisRepo;
  readonly #strategyRepo: StrategyRepo;
  readonly #backtestRepo: BacktestRepo;
  readonly #paperRepo: PaperTradingRepo;
  readonly #journalRepo: JournalRepo;
  readonly #alertsRepo: AlertsRepo;

  constructor(sqlite: Database.Database, options: ReadOnlyStorageReaderOptions = {}) {
    const clock: Clock = options.clock ?? { nowUtcMs: () => 0 };
    this.#sqlite = sqlite;
    this.#ownsConnection = options.ownsConnection ?? false;
    this.#auditRepo = new AuditRepo(sqlite);
    this.#riskStateRepo = new RiskStateRepo(sqlite, clock);
    this.#analysisRepo = new AnalysisRepo(sqlite, clock);
    this.#strategyRepo = new StrategyRepo(sqlite, this.#auditRepo, clock);
    this.#backtestRepo = new BacktestRepo(sqlite, this.#auditRepo, clock);
    this.#paperRepo = new PaperTradingRepo(sqlite, this.#auditRepo, clock);
    this.#journalRepo = new JournalRepo(sqlite, this.#auditRepo, clock);
    this.#alertsRepo = new AlertsRepo(sqlite, this.#auditRepo, clock);
  }

  getSystemSummary(): ReadOnlySystemSummary {
    const sqliteQuickCheck = runQuickCheck(this.#sqlite);
    const auditVerification = this.#auditRepo.verifyHashChain();

    let paperRisk: RiskState | null;
    let liveRisk: RiskState | null;
    try {
      paperRisk = this.#riskStateRepo.get('PAPER');
    } catch {
      paperRisk = null;
    }
    try {
      liveRisk = this.#riskStateRepo.get('LIVE');
    } catch {
      liveRisk = null;
    }

    const latestSnapRows = this.#sqlite
      .prepare(
        `SELECT symbol, tf, provider, is_mock, feed_state, evaluation_now_utc_ms
         FROM analysis_snapshots
         WHERE id IN (
           SELECT id FROM analysis_snapshots AS inner_s
           WHERE inner_s.symbol = analysis_snapshots.symbol
           ORDER BY evaluation_now_utc_ms DESC, created_utc_ms DESC
           LIMIT 1
         )
         ORDER BY symbol ASC`,
      )
      .all() as Array<{
      symbol: string;
      tf: string;
      provider: string;
      is_mock: number;
      feed_state: string;
      evaluation_now_utc_ms: number;
    }>;

    return {
      sqliteQuickCheck,
      auditVerification,
      riskState: {
        paper: paperRisk,
        live: liveRisk,
      },
      latestMarketProvenance: latestSnapRows.map((row) => ({
        symbol: row.symbol,
        tf: row.tf,
        source: row.provider,
        isMock: row.is_mock === 1,
        feedState: row.feed_state,
        asOfUtcMs: row.evaluation_now_utc_ms,
      })),
    };
  }

  getLatestAnalysisSnapshot(symbol: string, tf: Timeframe): AnalysisSnapshotPayload | null {
    return this.#analysisRepo.getLatestSnapshot({
      symbol: symbol.trim().toUpperCase(),
      tf,
    });
  }

  listSignals(options: ListSignalsOptions = {}): ListSignalsResult {
    return this.#analysisRepo.listSignals(options);
  }

  getSignalById(signalId: string): SignalRecord | null {
    return this.#analysisRepo.getSignalById(signalId);
  }

  listStrategies(options: { includeArchived?: boolean } = {}): StrategySummary[] {
    return this.#strategyRepo.listStrategies(options);
  }

  listBacktestRuns(options: ListBacktestRunsOptions = {}): ListBacktestRunsResult {
    return this.#backtestRepo.listBacktestRuns(options);
  }

  getBacktestRunById(backtestRunId: string): BacktestRunDetail | null {
    return this.#backtestRepo.getBacktestRunById(backtestRunId);
  }

  getPaperLedgerSnapshot(
    options: {
      includeClosedPositions?: boolean;
      ordersLimit?: number;
    } = {},
  ): ReadOnlyPaperLedgerSnapshot {
    const account = this.#paperRepo.getAccountById(DEFAULT_PAPER_ACCOUNT_ID);
    if (!account) {
      return {
        account: null,
        openPositions: [],
        closedPositions: [],
        recentOrders: [],
      };
    }

    const openPositions = this.#paperRepo.listPositions({
      accountId: account.id,
      status: 'OPEN',
      activeEpochOnly: true,
    });
    const closedPositions = options.includeClosedPositions
      ? this.#paperRepo.listPositions({
          accountId: account.id,
          status: 'CLOSED',
          activeEpochOnly: true,
        })
      : [];
    const ordersPage = this.#paperRepo.listOrders({
      accountId: account.id,
      limit: Math.min(Math.max(options.ordersLimit ?? 20, 1), 50),
      activeEpochOnly: true,
    });

    return {
      account,
      openPositions,
      closedPositions,
      recentOrders: ordersPage.items,
    };
  }

  listJournalEntries(options: ListJournalEntriesOptions = {}): ListJournalEntriesResult {
    return this.#journalRepo.listEntries(options);
  }

  getJournalEntryById(id: string): JournalEntry | null {
    return this.#journalRepo.getEntryById(id);
  }

  listAlerts(options: ListAlertsOptions = {}): ListAlertsResult {
    return this.#alertsRepo.listAlerts(options);
  }

  getAlertById(id: string): AlertEvent | null {
    return this.#alertsRepo.getAlertById(id);
  }

  verifyAuditHashChain(): AuditVerifyResult {
    return this.#auditRepo.verifyHashChain();
  }

  close(): void {
    if (this.#ownsConnection) {
      this.#sqlite.close();
    }
  }
}

/**
 * Opens a file-backed `liqora.db` strictly with `{ readonly: true, fileMustExist: true }`
 * and `PRAGMA query_only = ON` (`MCP_CONNECTION.md §5.2`).
 */
export function openReadOnlyStorageReader(
  dbPath: string,
  options: Omit<ReadOnlyStorageReaderOptions, 'ownsConnection'> = {},
): ReadOnlyStorageReader {
  const sqlite = openReadOnlySqliteConnection(dbPath);
  return new ReadOnlyStorageReader(sqlite, { ...options, ownsConnection: true });
}
