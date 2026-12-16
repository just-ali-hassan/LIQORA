import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import type {
  AuditVerifyResult,
  Clock,
  ErrorCode,
  RiskState,
  SqliteWalStatus,
} from '@liqora/contracts';
import {
  BackupIntegrityManager,
  type CreateVerifiedBackupOptions,
  type CreateVerifiedBackupResult,
} from './backup-manager.js';
import {
  checkpointWal,
  createOnlineBackup,
  getWalFileStatus,
  openSqliteConnection,
  resolveDataDir,
  runQuickCheck,
  type WalCheckpointMode,
  type WalCheckpointResult,
} from './connection.js';
import { AttachmentStore } from './attachment-store.js';
import { AiExplanationRepo } from './repos/ai-explanation-repo.js';
import { AlertsRepo } from './repos/alerts-repo.js';
import { AnalysisRepo } from './repos/analysis-repo.js';
import { AuditRepo } from './repos/audit-repo.js';
import { BacktestRepo } from './repos/backtest-repo.js';
import { CandlesRepo } from './repos/candles-repo.js';
import { InstrumentsRepo } from './repos/instruments-repo.js';
import { JournalRepo } from './repos/journal-repo.js';
import { LiveTradingRepo } from './repos/live-trading-repo.js';
import { PaperTradingRepo } from './repos/paper-trading-repo.js';
import { RiskStateRepo } from './repos/risk-state-repo.js';
import { SettingsRepo } from './repos/settings-repo.js';
import { StrategyRepo } from './repos/strategy-repo.js';
import { TurboRepo } from './repos/turbo-repo.js';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_MIGRATIONS_DIR = path.join(PACKAGE_ROOT, 'drizzle');

export class StorageBootError extends Error {
  readonly code: ErrorCode = 'STORAGE_CRITICAL';
  readonly step: string;

  constructor(step: string, message: string) {
    super(message);
    this.name = 'StorageBootError';
    this.step = step;
  }
}

export interface BootStorageOptions {
  dbPath?: string;
  migrationsDir?: string;
  backupDir?: string;
  attachmentsDir?: string;
  clock?: Clock;
  seedPhase1?: boolean;
}

export interface StorageRuntime {
  readonly dbPath: string;
  readonly isMemory: boolean;
  readonly journalMode: string;
  readonly bootStatus: {
    readonly quickCheck: string;
    readonly auditVerification: AuditVerifyResult;
    readonly preMigrationBackupPath: string | null;
    readonly riskState: { paper: RiskState; live: RiskState };
  };
  readonly repos: {
    readonly audit: AuditRepo;
    readonly settings: SettingsRepo;
    readonly riskState: RiskStateRepo;
    readonly instruments: InstrumentsRepo;
    readonly candles: CandlesRepo;
    readonly analysis: AnalysisRepo;
    readonly strategies: StrategyRepo;
    readonly aiExplanations: AiExplanationRepo;
    readonly backtests: BacktestRepo;
    readonly paper: PaperTradingRepo;
    readonly live: LiveTradingRepo;
    readonly journal: JournalRepo;
    readonly alerts: AlertsRepo;
    readonly turbo: TurboRepo;
  };
  readonly attachmentStore: AttachmentStore | undefined;
  readonly backupManager: BackupIntegrityManager | undefined;
  readonly schemaVersion: number;
  quickCheck(): string;
  getWalStatus(): SqliteWalStatus;
  checkpointWal(mode?: WalCheckpointMode): WalCheckpointResult;
  createBackup(destPath: string): Promise<string>;
  createVerifiedBackup(options?: CreateVerifiedBackupOptions): Promise<CreateVerifiedBackupResult>;
  close(): void;
}

interface JournalMeta {
  entries: Array<{ idx: number; tag: string; when: number }>;
}

function readPendingMigrationCount(
  sqlite: ReturnType<typeof openSqliteConnection>['sqlite'],
  migrationsDir: string,
): number {
  const journalPath = path.join(migrationsDir, 'meta', '_journal.json');
  if (!fs.existsSync(journalPath)) {
    throw new StorageBootError('migrations', `Missing Drizzle migration journal at ${journalPath}`);
  }
  const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8')) as JournalMeta;
  const totalDefined = journal.entries.length;

  const tableExists = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
    .get() as { name: string } | undefined;

  if (!tableExists) {
    return totalDefined;
  }

  const row = sqlite.prepare('SELECT COUNT(*) AS count FROM schema_migrations').get() as {
    count: number;
  };
  return Math.max(0, totalDefined - row.count);
}

function assertMigrationsApplied(
  sqlite: ReturnType<typeof openSqliteConnection>['sqlite'],
  migrationsDir: string,
): void {
  const journalPath = path.join(migrationsDir, 'meta', '_journal.json');
  const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8')) as JournalMeta;
  const expectedTags = new Set(journal.entries.map((entry) => entry.tag));

  const rows = sqlite
    .prepare('SELECT id, hash, created_at FROM schema_migrations ORDER BY id ASC')
    .all() as Array<{ id: number; hash: string; created_at: number }>;

  if (rows.length !== journal.entries.length) {
    throw new StorageBootError(
      'schema_version',
      `Expected ${journal.entries.length} applied migrations in schema_migrations, found ${rows.length}`,
    );
  }

  // Verify each SQL file hash is non-empty and matches recorded hash
  for (let i = 0; i < journal.entries.length; i += 1) {
    const entry = journal.entries[i];
    const row = rows[i];
    if (!entry || !row || !expectedTags.has(entry.tag)) {
      throw new StorageBootError('schema_version', 'Migration journal mismatch detected.');
    }
    const sqlPath = path.join(migrationsDir, `${entry.tag}.sql`);
    const sqlContent = fs.readFileSync(sqlPath, 'utf8');
    const expectedHash = crypto.createHash('sha256').update(sqlContent).digest('hex');
    if (row.hash !== expectedHash) {
      throw new StorageBootError(
        'schema_version',
        `Migration hash mismatch for ${entry.tag}.sql (expected ${expectedHash}, got ${row.hash})`,
      );
    }
  }
}

/**
 * 5-Step Storage Boot Integrity Verification Sequence (`DATABASE.md §10`):
 *   1. Open & Apply Pragmas (`WAL`, `foreign_keys=ON`, `synchronous=FULL`, `busy_timeout=5000`)
 *   2. Execute `PRAGMA quick_check;` (fail-closed if !== `'ok'`)
 *   3. Create pre-migration online backup (when file-backed & pending migrations exist) + Drizzle migrate
 *   4. Verify `audit_events` SHA-256 hash chain (fail-closed on any mismatch)
 *   5. Hydrate `risk_state` (`PAPER` / `LIVE`) & seed Phase 1 `instruments`
 */
export async function bootStorage(options: BootStorageOptions = {}): Promise<StorageRuntime> {
  const clock: Clock = options.clock ?? { nowUtcMs: () => Date.now() };
  const resolvedDbPath = options.dbPath ?? path.join(resolveDataDir(), 'liqora.db');
  const migrationsDir = options.migrationsDir ?? DEFAULT_MIGRATIONS_DIR;

  const conn = openSqliteConnection(resolvedDbPath);

  try {
    // Step 2: PRAGMA quick_check
    const quickCheck = runQuickCheck(conn.sqlite);
    if (quickCheck !== 'ok') {
      throw new StorageBootError('quick_check', `SQLite PRAGMA quick_check failed: ${quickCheck}`);
    }

    // Step 3: Pre-migration online backup + Drizzle migrate
    const pendingCount = readPendingMigrationCount(conn.sqlite, migrationsDir);
    let preMigrationBackupPath: string | null = null;

    if (pendingCount > 0 && !conn.isMemory && fs.existsSync(resolvedDbPath)) {
      const dbFileSize = fs.statSync(resolvedDbPath).size;
      if (dbFileSize > 0) {
        const backupRoot =
          options.backupDir ?? path.join(path.dirname(path.resolve(resolvedDbPath)), 'backups');
        const stamp = new Date(clock.nowUtcMs()).toISOString().replace(/[:.]/g, '-');
        const dest = path.join(backupRoot, 'pre-migration', `liqora-pre-${stamp}.db`);
        preMigrationBackupPath = await createOnlineBackup(conn.sqlite, dest);
      }
    }

    migrate(conn.db, {
      migrationsFolder: migrationsDir,
      migrationsTable: 'schema_migrations',
    });

    assertMigrationsApplied(conn.sqlite, migrationsDir);

    // Step 4: Audit Hash-Chain Verification
    const auditRepo = new AuditRepo(conn.sqlite);
    const auditVerification = auditRepo.verifyHashChain();
    if (!auditVerification.valid) {
      throw new StorageBootError(
        'audit_hash_chain',
        `Audit hash-chain verification failed at seq=${String(auditVerification.brokenAtSeq)}: ${auditVerification.reason ?? 'unknown'}`,
      );
    }

    // Step 5: Safety State Hydration & Phase 1 Instrument Seeding
    const riskStateRepo = new RiskStateRepo(conn.sqlite, clock);
    const hydratedRiskState = riskStateRepo.ensureDefaults();

    const instrumentsRepo = new InstrumentsRepo(conn.sqlite, clock);
    if (options.seedPhase1 !== false) {
      instrumentsRepo.seedPhase1Instruments();
    }

    const settingsRepo = new SettingsRepo(conn.sqlite, auditRepo, clock);
    const candlesRepo = new CandlesRepo(conn.sqlite, clock);
    const analysisRepo = new AnalysisRepo(conn.sqlite, clock);
    analysisRepo.ensureDefaultBaselineStrategy();
    const strategyRepo = new StrategyRepo(conn.sqlite, auditRepo, clock);
    const aiExplanationsRepo = new AiExplanationRepo(conn.sqlite, auditRepo, clock);
    const backtestRepo = new BacktestRepo(conn.sqlite, auditRepo, clock);
    const paperTradingRepo = new PaperTradingRepo(conn.sqlite, auditRepo, clock);
    paperTradingRepo.ensureDefaultAccount();
    const liveTradingRepo = new LiveTradingRepo(conn.sqlite, auditRepo, riskStateRepo, clock);
    liveTradingRepo.ensureAccount('testnet', 'binance-spot-testnet');

    const resolvedAttachmentsDir =
      options.attachmentsDir ??
      (conn.isMemory
        ? undefined
        : path.join(path.dirname(path.resolve(resolvedDbPath)), 'attachments'));
    const attachmentStore = resolvedAttachmentsDir
      ? new AttachmentStore({ attachmentsRootDir: resolvedAttachmentsDir })
      : undefined;
    const resolvedBackupRoot =
      options.backupDir ??
      (conn.isMemory
        ? undefined
        : path.join(path.dirname(path.resolve(resolvedDbPath)), 'backups'));
    const backupManager = resolvedBackupRoot
      ? new BackupIntegrityManager({
          backupRootDir: resolvedBackupRoot,
          clock,
          ...(attachmentStore ? { attachmentStore } : {}),
        })
      : undefined;
    const schemaVersionRow = conn.sqlite
      .prepare('SELECT COUNT(*) AS count FROM schema_migrations')
      .get() as { count: number };
    const journalRepo = new JournalRepo(conn.sqlite, auditRepo, clock, attachmentStore);
    const alertsRepo = new AlertsRepo(conn.sqlite, auditRepo, clock);
    const turboRepo = new TurboRepo(conn.sqlite, auditRepo, riskStateRepo, clock);
    turboRepo.ensureDefaults();

    return {
      dbPath: conn.dbPath,
      isMemory: conn.isMemory,
      journalMode: conn.journalMode,
      bootStatus: {
        quickCheck,
        auditVerification,
        preMigrationBackupPath,
        riskState: hydratedRiskState,
      },
      repos: {
        audit: auditRepo,
        settings: settingsRepo,
        riskState: riskStateRepo,
        instruments: instrumentsRepo,
        candles: candlesRepo,
        analysis: analysisRepo,
        strategies: strategyRepo,
        aiExplanations: aiExplanationsRepo,
        backtests: backtestRepo,
        paper: paperTradingRepo,
        live: liveTradingRepo,
        journal: journalRepo,
        alerts: alertsRepo,
        turbo: turboRepo,
      },
      attachmentStore,
      backupManager,
      schemaVersion: schemaVersionRow.count,
      quickCheck: () => runQuickCheck(conn.sqlite),
      getWalStatus: () => getWalFileStatus(conn.sqlite, conn.dbPath),
      checkpointWal: (mode?: WalCheckpointMode) => checkpointWal(conn.sqlite, mode),
      createBackup: (destPath: string) => createOnlineBackup(conn.sqlite, destPath),
      createVerifiedBackup: async (backupOptions?: CreateVerifiedBackupOptions) => {
        if (!backupManager) {
          throw new StorageBootError(
            'backup',
            'Verified backups require a file-backed database or configured backupDir.',
          );
        }
        return backupManager.createVerifiedBackup(conn.sqlite, backupOptions);
      },
      close: () => {
        if (!conn.isMemory) {
          try {
            checkpointWal(conn.sqlite, 'TRUNCATE');
          } catch {
            // Best-effort WAL checkpoint during shutdown
          }
        }
        conn.sqlite.close();
      },
    };
  } catch (error) {
    conn.sqlite.close();
    if (error instanceof StorageBootError) {
      throw error;
    }
    throw new StorageBootError('boot', error instanceof Error ? error.message : String(error));
  }
}
