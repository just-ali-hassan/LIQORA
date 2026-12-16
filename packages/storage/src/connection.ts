import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema.js';

export type LiqoraDrizzleDb = BetterSQLite3Database<typeof schema>;

export interface SqliteConnectionHandle {
  sqlite: Database.Database;
  db: LiqoraDrizzleDb;
  dbPath: string;
  isMemory: boolean;
  journalMode: string;
}

/**
 * Resolves runtime data directory outside the repository (`DATABASE.md §2`).
 */
export function resolveDataDir(overrideDir?: string): string {
  const configured = overrideDir?.trim() || process.env['LIQORA_DATA_DIR']?.trim();
  if (configured && configured.length > 0) {
    return path.resolve(configured);
  }
  if (process.platform === 'win32') {
    const localAppData = process.env['LOCALAPPDATA'] ?? path.join(os.homedir(), 'AppData', 'Local');
    return path.join(localAppData, 'LIQORA');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'LIQORA');
  }
  const xdgDataHome = process.env['XDG_DATA_HOME'] ?? path.join(os.homedir(), '.local', 'share');
  return path.join(xdgDataHome, 'liqora');
}

/**
 * Opens SQLite connection and enforces mandatory pragmas (`DATABASE.md §3`).
 */
export function openSqliteConnection(dbPath: string): SqliteConnectionHandle {
  const isMemory = dbPath === ':memory:';
  if (!isMemory) {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }

  const sqlite = new Database(dbPath);
  const journalModeResult = String(sqlite.pragma('journal_mode = WAL', { simple: true }));
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('synchronous = FULL');
  sqlite.pragma('busy_timeout = 5000');

  const foreignKeys = Number(sqlite.pragma('foreign_keys', { simple: true }));
  const synchronous = Number(sqlite.pragma('synchronous', { simple: true }));
  const busyTimeout = Number(sqlite.pragma('busy_timeout', { simple: true }));

  if (!isMemory && journalModeResult.toLowerCase() !== 'wal') {
    sqlite.close();
    throw new Error(`Expected SQLite journal_mode=wal, got ${journalModeResult}`);
  }
  if (foreignKeys !== 1) {
    sqlite.close();
    throw new Error(`Expected SQLite foreign_keys=1, got ${foreignKeys}`);
  }
  if (synchronous < 2) {
    sqlite.close();
    throw new Error(`Expected SQLite synchronous=FULL (>=2), got ${synchronous}`);
  }
  if (busyTimeout < 5000) {
    sqlite.close();
    throw new Error(`Expected SQLite busy_timeout>=5000, got ${busyTimeout}`);
  }

  const db = drizzle(sqlite, { schema });
  return {
    sqlite,
    db,
    dbPath,
    isMemory,
    journalMode: journalModeResult.toLowerCase(),
  };
}

/**
 * Opens a strictly read-only SQLite connection (`readonly: true`, `PRAGMA query_only = ON`)
 * safe for concurrent WAL reads by `apps/mcp-server` (`MCP_CONNECTION.md §5.2`).
 */
export function openReadOnlySqliteConnection(dbPath: string): Database.Database {
  if (dbPath === ':memory:') {
    throw new Error('openReadOnlySqliteConnection requires a file-backed SQLite database path.');
  }

  const resolvedPath = path.resolve(dbPath);
  const sqlite = new Database(resolvedPath, { readonly: true, fileMustExist: true });
  sqlite.pragma('query_only = ON');
  sqlite.pragma('busy_timeout = 5000');

  const queryOnly = Number(sqlite.pragma('query_only', { simple: true }));
  if (queryOnly !== 1) {
    sqlite.close();
    throw new Error(`Expected SQLite query_only=1, got ${queryOnly}`);
  }

  return sqlite;
}

/**
 * Executes `PRAGMA quick_check;` and returns `'ok'` when healthy (`DATABASE.md §10`).
 */
export function runQuickCheck(sqlite: Database.Database): string {
  const rows = sqlite.pragma('quick_check') as Array<Record<string, unknown>>;
  if (rows.length !== 1) {
    return rows.map((row) => Object.values(row).join(',')).join('; ');
  }
  const first = rows[0];
  if (!first) {
    return 'empty';
  }
  const value = Object.values(first)[0];
  return typeof value === 'string' ? value : String(value);
}

/**
 * Executes full `PRAGMA integrity_check;` and returns `'ok'` when healthy.
 */
export function runIntegrityCheck(sqlite: Database.Database): string {
  const rows = sqlite.pragma('integrity_check') as Array<Record<string, unknown>>;
  if (rows.length !== 1) {
    return rows.map((row) => Object.values(row).join(',')).join('; ');
  }
  const first = rows[0];
  if (!first) {
    return 'empty';
  }
  const value = Object.values(first)[0];
  return typeof value === 'string' ? value : String(value);
}

export type WalCheckpointMode = 'PASSIVE' | 'FULL' | 'RESTART' | 'TRUNCATE';

export interface WalCheckpointResult {
  readonly busy: number;
  readonly log: number;
  readonly checkpointed: number;
}

/**
 * Flushes SQLite WAL frames cleanly (`SETUP.md §6.2`).
 */
export function checkpointWal(
  sqlite: Database.Database,
  mode: WalCheckpointMode = 'TRUNCATE',
): WalCheckpointResult {
  const rows = sqlite.pragma(`wal_checkpoint(${mode})`) as Array<{
    busy: number;
    log: number;
    checkpointed: number;
  }>;
  const first = rows[0];
  return {
    busy: first?.busy ?? 0,
    log: first?.log ?? 0,
    checkpointed: first?.checkpointed ?? 0,
  };
}

export interface WalFileStatus {
  readonly journalMode: string;
  readonly walExists: boolean;
  readonly walByteSize: number;
  readonly shmExists: boolean;
}

export function getWalFileStatus(sqlite: Database.Database, dbPath: string): WalFileStatus {
  const journalMode = String(sqlite.pragma('journal_mode', { simple: true })).toLowerCase();
  if (dbPath === ':memory:') {
    return {
      journalMode,
      walExists: false,
      walByteSize: 0,
      shmExists: false,
    };
  }
  const resolved = path.resolve(dbPath);
  const walPath = `${resolved}-wal`;
  const shmPath = `${resolved}-shm`;
  const walExists = fs.existsSync(walPath);
  const walByteSize = walExists ? fs.statSync(walPath).size : 0;
  const shmExists = fs.existsSync(shmPath);
  return {
    journalMode,
    walExists,
    walByteSize,
    shmExists,
  };
}

/**
 * Creates a safe WAL-consistent online SQLite backup via `better-sqlite3`'s online backup API (`DATABASE.md §9`).
 */
export async function createOnlineBackup(
  sqlite: Database.Database,
  destPath: string,
): Promise<string> {
  const resolvedDest = path.resolve(destPath);
  fs.mkdirSync(path.dirname(resolvedDest), { recursive: true });
  await sqlite.backup(resolvedDest);
  return resolvedDest;
}
