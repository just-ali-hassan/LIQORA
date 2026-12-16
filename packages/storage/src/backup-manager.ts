import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { ulid } from 'ulid';
import {
  BackupManifestSchema,
  BackupVerifyResultSchema,
  type BackupKind,
  type BackupManifest,
  type BackupSummary,
  type BackupVerifyResult,
  type Clock,
} from '@liqora/contracts';
import type { AttachmentStore } from './attachment-store.js';
import { GENESIS_HASH } from './audit-hash.js';
import { openReadOnlySqliteConnection, runIntegrityCheck } from './connection.js';
import { AuditRepo } from './repos/audit-repo.js';

export const DEFAULT_BACKUP_RETENTION_LIMIT = 14;
const SAFE_BACKUP_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export type BackupManagerErrorCode =
  | 'INVALID_BACKUP_ID'
  | 'PATH_TRAVERSAL_BLOCKED'
  | 'BACKUP_NOT_FOUND'
  | 'BACKUP_CORRUPTED'
  | 'RESTORE_PREFLIGHT_FAILED';

export class BackupManagerError extends Error {
  readonly code: BackupManagerErrorCode;

  constructor(code: BackupManagerErrorCode, message: string) {
    super(message);
    this.name = 'BackupManagerError';
    this.code = code;
  }
}

export interface BackupIntegrityManagerOptions {
  readonly backupRootDir: string;
  readonly clock?: Clock;
  readonly attachmentStore?: AttachmentStore;
  readonly defaultRetentionLimit?: number;
}

export interface CreateVerifiedBackupOptions {
  readonly kind?: BackupKind;
  readonly retentionLimit?: number;
}

export interface CreateVerifiedBackupResult {
  readonly manifest: BackupManifest;
  readonly verification: BackupVerifyResult;
  readonly dbPath: string;
  readonly manifestPath: string;
  readonly prunedBackupIds: string[];
}

export interface RestorePreflightResult {
  readonly ready: boolean;
  readonly backup: BackupManifest;
  readonly verification: BackupVerifyResult;
  readonly backupDbPath: string;
  readonly targetDbPath: string;
  readonly reason: string | null;
}

function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null);
    while (bytesRead > 0) {
      hash.update(buffer.subarray(0, bytesRead));
      bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null);
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function writeFileAtomic(targetPath: string, content: string): void {
  const resolvedTarget = path.resolve(targetPath);
  const dir = path.dirname(resolvedTarget);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = path.join(dir, `.tmp-${ulid()}-${path.basename(resolvedTarget)}`);
  try {
    fs.writeFileSync(tempPath, content, 'utf8');
    fs.renameSync(tempPath, resolvedTarget);
  } catch (err) {
    if (fs.existsSync(tempPath)) {
      fs.rmSync(tempPath, { force: true });
    }
    throw err;
  }
}

function assertSafeBackupId(backupId: string): string {
  const trimmed = backupId.trim();
  if (!SAFE_BACKUP_ID_REGEX.test(trimmed) || trimmed.includes('..')) {
    throw new BackupManagerError('INVALID_BACKUP_ID', `Invalid backup identifier '${backupId}'.`);
  }
  return trimmed;
}

function assertContainedPath(rootDir: string, targetPath: string): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (rel.length === 0 || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new BackupManagerError(
      'PATH_TRAVERSAL_BLOCKED',
      'Backup path escapes configured backup root directory.',
    );
  }
  if (fs.existsSync(resolvedRoot) && fs.existsSync(resolvedTarget)) {
    const realRoot = fs.realpathSync(resolvedRoot);
    const realTarget = fs.realpathSync(resolvedTarget);
    const realRel = path.relative(realRoot, realTarget);
    if (realRel.length === 0 || realRel.startsWith('..') || path.isAbsolute(realRel)) {
      throw new BackupManagerError(
        'PATH_TRAVERSAL_BLOCKED',
        'Backup symlink target escapes configured backup root directory.',
      );
    }
  }
  return resolvedTarget;
}

function readSchemaVersion(sqlite: Database.Database): number {
  const tableExists = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
    .get() as { name: string } | undefined;
  if (!tableExists) {
    return 0;
  }
  const row = sqlite.prepare('SELECT COUNT(*) AS count FROM schema_migrations').get() as {
    count: number;
  };
  return row.count;
}

function readAuditTip(sqlite: Database.Database): { seq: number; hash: string } {
  const tableExists = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'audit_events'")
    .get() as { name: string } | undefined;
  if (!tableExists) {
    return { seq: 0, hash: GENESIS_HASH };
  }
  const row = sqlite
    .prepare('SELECT seq, event_hash FROM audit_events ORDER BY seq DESC LIMIT 1')
    .get() as { seq: number; event_hash: string } | undefined;
  if (!row) {
    return { seq: 0, hash: GENESIS_HASH };
  }
  return { seq: row.seq, hash: row.event_hash };
}

function readAttachmentRows(sqlite: Database.Database): Array<{ relPath: string; sha256: string }> {
  const tableExists = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'journal_attachments'")
    .get() as { name: string } | undefined;
  if (!tableExists) {
    return [];
  }
  const rows = sqlite
    .prepare('SELECT rel_path, sha256 FROM journal_attachments ORDER BY created_utc_ms ASC, id ASC')
    .all() as Array<{ rel_path: string; sha256: string }>;
  return rows.map((row) => ({ relPath: row.rel_path, sha256: row.sha256 }));
}

/**
 * Deterministic SQLite online backup, manifest, integrity verification, and restore preflight
 * manager (`DATABASE.md §9–10`, `SETUP.md §11`).
 */
export class BackupIntegrityManager {
  readonly #backupRootDir: string;
  readonly #clock: Clock;
  readonly #attachmentStore: AttachmentStore | undefined;
  readonly #defaultRetentionLimit: number;

  constructor(options: BackupIntegrityManagerOptions) {
    const trimmed = options.backupRootDir.trim();
    if (trimmed.length === 0) {
      throw new Error('BackupIntegrityManager requires a non-empty backupRootDir.');
    }
    this.#backupRootDir = path.resolve(trimmed);
    this.#clock = options.clock ?? { nowUtcMs: () => Date.now() };
    this.#attachmentStore = options.attachmentStore;
    const retention = options.defaultRetentionLimit ?? DEFAULT_BACKUP_RETENTION_LIMIT;
    if (!Number.isInteger(retention) || retention < 1 || retention > 1000) {
      throw new Error('defaultRetentionLimit must be between 1 and 1000.');
    }
    this.#defaultRetentionLimit = retention;
  }

  get rootDir(): string {
    return this.#backupRootDir;
  }

  get defaultRetentionLimit(): number {
    return this.#defaultRetentionLimit;
  }

  /**
   * Resolves a contained file path inside `<backupRootDir>/<kind>/`.
   */
  resolveKindPath(kind: BackupKind, filename: string): string {
    const kindDir = assertContainedPath(this.#backupRootDir, path.join(this.#backupRootDir, kind));
    return assertContainedPath(kindDir, path.join(kindDir, filename));
  }

  /**
   * Creates an atomic hot online SQLite backup via `better-sqlite3` `.backup()`,
   * computes manifest SHA-256 + audit tip + attachment checksums, verifies the backup,
   * and prunes old snapshots beyond `retentionLimit` (never pruning `pre-migration` automatically).
   */
  async createVerifiedBackup(
    sqlite: Database.Database,
    options: CreateVerifiedBackupOptions = {},
  ): Promise<CreateVerifiedBackupResult> {
    const kind: BackupKind = options.kind ?? 'manual';
    const retentionLimit = options.retentionLimit ?? this.#defaultRetentionLimit;
    if (!Number.isInteger(retentionLimit) || retentionLimit < 1) {
      throw new Error('retentionLimit must be a positive integer.');
    }

    const nowUtcMs = this.#clock.nowUtcMs();
    const createdAtIso = new Date(nowUtcMs).toISOString();
    const stamp = createdAtIso.replace(/[:.]/g, '-');
    const suffix = ulid(nowUtcMs).slice(-8);
    const backupId = assertSafeBackupId(`liqora-${kind}-${stamp}-${suffix}`);

    const kindDir = assertContainedPath(this.#backupRootDir, path.join(this.#backupRootDir, kind));
    fs.mkdirSync(kindDir, { recursive: true });

    const dbFilename = `${backupId}.db`;
    const manifestFilename = `${backupId}.manifest.json`;
    const finalDbPath = assertContainedPath(kindDir, path.join(kindDir, dbFilename));
    const tempDbPath = assertContainedPath(kindDir, path.join(kindDir, `.tmp-${backupId}.db`));
    const finalManifestPath = assertContainedPath(kindDir, path.join(kindDir, manifestFilename));

    try {
      await sqlite.backup(tempDbPath);
      fs.renameSync(tempDbPath, finalDbPath);
    } catch (err) {
      if (fs.existsSync(tempDbPath)) {
        fs.rmSync(tempDbPath, { force: true });
      }
      throw err;
    }

    // Read metadata from the consistent backup snapshot itself so DB tip & manifest match 1:1
    const snapSqlite = openReadOnlySqliteConnection(finalDbPath);
    let schemaVersion: number;
    let auditTip: { seq: number; hash: string };
    let attachmentRows: Array<{ relPath: string; sha256: string }>;
    try {
      schemaVersion = readSchemaVersion(snapSqlite);
      auditTip = readAuditTip(snapSqlite);
      attachmentRows = readAttachmentRows(snapSqlite);
    } finally {
      snapSqlite.close();
    }

    const attachmentChecksums: Record<string, string> = {};
    for (const att of attachmentRows) {
      if (this.#attachmentStore) {
        try {
          const buf = this.#attachmentStore.readFile(att.relPath);
          attachmentChecksums[att.relPath] = crypto.createHash('sha256').update(buf).digest('hex');
        } catch {
          attachmentChecksums[att.relPath] = att.sha256;
        }
      } else {
        attachmentChecksums[att.relPath] = att.sha256;
      }
    }

    const dbByteSize = fs.statSync(finalDbPath).size;
    const dbSha256 = sha256File(finalDbPath);

    const manifest: BackupManifest = BackupManifestSchema.parse({
      backupId,
      kind,
      schemaVersion,
      createdAtUtc: nowUtcMs,
      createdAtIso,
      dbFilename,
      dbByteSize,
      dbSha256,
      attachmentCount: Object.keys(attachmentChecksums).length,
      auditTipSeq: auditTip.seq,
      auditTipHash: auditTip.hash,
      attachmentChecksums,
    });

    writeFileAtomic(finalManifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

    const verification = this.verifyBackup(backupId, kind);
    if (!verification.valid) {
      throw new BackupManagerError(
        'BACKUP_CORRUPTED',
        `Newly created backup '${backupId}' failed verification: ${verification.reason ?? 'unknown'}`,
      );
    }

    const prunedBackupIds =
      kind === 'pre-migration' ? [] : this.pruneOldBackups(kind, retentionLimit);

    return {
      manifest,
      verification,
      dbPath: finalDbPath,
      manifestPath: finalManifestPath,
      prunedBackupIds,
    };
  }

  /**
   * Lists all valid backup manifests across kinds (or for a specific kind), sorted newest-first.
   */
  listBackups(kind?: BackupKind): BackupManifest[] {
    const kinds: BackupKind[] = kind ? [kind] : ['manual', 'daily', 'pre-migration'];
    const manifests: BackupManifest[] = [];

    for (const k of kinds) {
      const kindDir = path.join(this.#backupRootDir, k);
      if (!fs.existsSync(kindDir)) {
        continue;
      }
      assertContainedPath(this.#backupRootDir, kindDir);
      const entries = fs.readdirSync(kindDir, { withFileTypes: true });
      for (const entry of entries) {
        if (
          !entry.isFile() ||
          !entry.name.endsWith('.manifest.json') ||
          entry.name.startsWith('.tmp-')
        ) {
          continue;
        }
        const fullPath = assertContainedPath(kindDir, path.join(kindDir, entry.name));
        try {
          const parsed = BackupManifestSchema.parse(
            JSON.parse(fs.readFileSync(fullPath, 'utf8')) as unknown,
          );
          manifests.push(parsed);
        } catch {
          // Ignore malformed partial manifest files
        }
      }
    }

    manifests.sort((a, b) => {
      if (b.createdAtUtc !== a.createdAtUtc) {
        return b.createdAtUtc - a.createdAtUtc;
      }
      return b.backupId.localeCompare(a.backupId);
    });
    return manifests;
  }

  getSummary(): BackupSummary {
    const backups = this.listBackups();
    const latest = backups[0] ?? null;
    return {
      backupRootConfigured: true,
      totalBackups: backups.length,
      latestBackupId: latest ? latest.backupId : null,
      latestBackupUtcMs: latest ? latest.createdAtUtc : null,
      latestBackupKind: latest ? latest.kind : null,
    };
  }

  /**
   * Locates a backup's DB + manifest paths safely within `backupRootDir`.
   */
  findBackupPaths(
    backupId: string,
    preferredKind?: BackupKind,
  ): { kind: BackupKind; dbPath: string; manifestPath: string; manifest: BackupManifest } {
    const safeId = assertSafeBackupId(backupId);
    const kinds: BackupKind[] = preferredKind
      ? [preferredKind]
      : ['manual', 'daily', 'pre-migration'];

    for (const k of kinds) {
      const kindDir = path.join(this.#backupRootDir, k);
      const manifestPath = path.join(kindDir, `${safeId}.manifest.json`);
      if (!fs.existsSync(manifestPath)) {
        continue;
      }
      assertContainedPath(this.#backupRootDir, manifestPath);
      const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as unknown;
      const manifest = BackupManifestSchema.parse(raw);
      const dbPath = assertContainedPath(kindDir, path.join(kindDir, manifest.dbFilename));
      return { kind: k, dbPath, manifestPath, manifest };
    }

    throw new BackupManagerError(
      'BACKUP_NOT_FOUND',
      `Backup '${safeId}' was not found in backup store.`,
    );
  }

  /**
   * Verifies backup DB SHA-256 checksum, SQLite `PRAGMA integrity_check`,
   * full hash-chained `audit_events` verification, and attachment checksums.
   */
  verifyBackup(backupId: string, preferredKind?: BackupKind): BackupVerifyResult {
    const { dbPath, manifest } = this.findBackupPaths(backupId, preferredKind);

    if (!fs.existsSync(dbPath)) {
      return BackupVerifyResultSchema.parse({
        valid: false,
        backupId: manifest.backupId,
        integrityCheck: 'missing',
        checksumMatch: false,
        auditVerification: {
          valid: false,
          checkedRows: 0,
          lastSeq: 0,
          brokenAtSeq: null,
          brokenAtEventId: null,
          reason: 'Backup database file is missing.',
        },
        missingAttachments: [],
        mismatchedAttachments: [],
        reason: 'Backup database file is missing.',
      });
    }

    const actualSha = sha256File(dbPath);
    const expectedBuf = Buffer.from(manifest.dbSha256, 'hex');
    const actualBuf = Buffer.from(actualSha, 'hex');
    const checksumMatch =
      expectedBuf.length === actualBuf.length && crypto.timingSafeEqual(expectedBuf, actualBuf);

    let integrityCheck: string;
    let auditVerification = {
      valid: false,
      checkedRows: 0,
      lastSeq: 0,
      brokenAtSeq: null as number | null,
      brokenAtEventId: null as string | null,
      reason: 'Database could not be opened for integrity inspection.' as string | null,
    };

    try {
      const snapSqlite = openReadOnlySqliteConnection(dbPath);
      try {
        integrityCheck = runIntegrityCheck(snapSqlite);
        const auditRepo = new AuditRepo(snapSqlite);
        const chainResult = auditRepo.verifyHashChain();
        auditVerification = {
          valid: chainResult.valid,
          checkedRows: chainResult.checkedRows,
          lastSeq: chainResult.lastSeq,
          brokenAtSeq: chainResult.brokenAtSeq,
          brokenAtEventId: chainResult.brokenAtEventId ?? null,
          reason: chainResult.reason,
        };
      } finally {
        snapSqlite.close();
      }
    } catch (err) {
      integrityCheck = err instanceof Error ? err.message : String(err);
    }

    const missingAttachments: string[] = [];
    const mismatchedAttachments: string[] = [];
    if (this.#attachmentStore) {
      for (const [relPath, expectedHex] of Object.entries(manifest.attachmentChecksums)) {
        try {
          const buf = this.#attachmentStore.readFile(relPath);
          const actualAttHex = crypto.createHash('sha256').update(buf).digest('hex');
          const expAttBuf = Buffer.from(expectedHex, 'hex');
          const actAttBuf = Buffer.from(actualAttHex, 'hex');
          if (
            expAttBuf.length !== actAttBuf.length ||
            !crypto.timingSafeEqual(expAttBuf, actAttBuf)
          ) {
            mismatchedAttachments.push(relPath);
          }
        } catch {
          missingAttachments.push(relPath);
        }
      }
    }

    const valid =
      checksumMatch &&
      integrityCheck === 'ok' &&
      auditVerification.valid &&
      missingAttachments.length === 0 &&
      mismatchedAttachments.length === 0;

    let reason: string | null = null;
    if (!checksumMatch) {
      reason = 'Backup SHA-256 checksum mismatch.';
    } else if (integrityCheck !== 'ok') {
      reason = `SQLite PRAGMA integrity_check failed: ${integrityCheck}`;
    } else if (!auditVerification.valid) {
      reason = auditVerification.reason ?? 'Audit hash-chain verification failed.';
    } else if (missingAttachments.length > 0) {
      reason = `Missing ${missingAttachments.length} attachment(s).`;
    } else if (mismatchedAttachments.length > 0) {
      reason = `Checksum mismatch on ${mismatchedAttachments.length} attachment(s).`;
    }

    return BackupVerifyResultSchema.parse({
      valid,
      backupId: manifest.backupId,
      integrityCheck,
      checksumMatch,
      auditVerification,
      missingAttachments,
      mismatchedAttachments,
      reason,
    });
  }

  /**
   * Safe restore preflight check verifying checksum, SQLite integrity, and audit hash chain
   * without overwriting any live DB files.
   */
  preflightRestore(backupId: string, targetDbPath: string): RestorePreflightResult {
    const resolvedTarget = path.resolve(targetDbPath);
    const { dbPath, manifest } = this.findBackupPaths(backupId);

    if (path.resolve(dbPath) === resolvedTarget) {
      throw new BackupManagerError(
        'RESTORE_PREFLIGHT_FAILED',
        'Backup path and target live database path must be distinct.',
      );
    }

    const verification = this.verifyBackup(manifest.backupId, manifest.kind);
    return {
      ready: verification.valid,
      backup: manifest,
      verification,
      backupDbPath: dbPath,
      targetDbPath: resolvedTarget,
      reason: verification.reason,
    };
  }

  /**
   * Prunes oldest backups of `kind` beyond `retentionLimit` strictly within `<backupRootDir>/<kind>/`.
   */
  pruneOldBackups(
    kind: BackupKind,
    retentionLimit: number = this.#defaultRetentionLimit,
  ): string[] {
    if (!Number.isInteger(retentionLimit) || retentionLimit < 1) {
      throw new Error('retentionLimit must be a positive integer.');
    }
    const manifests = this.listBackups(kind);
    if (manifests.length <= retentionLimit) {
      return [];
    }

    const toDelete = manifests.slice(retentionLimit);
    const prunedIds: string[] = [];
    const kindDir = assertContainedPath(this.#backupRootDir, path.join(this.#backupRootDir, kind));

    for (const item of toDelete) {
      const safeId = assertSafeBackupId(item.backupId);
      const manifestPath = assertContainedPath(
        kindDir,
        path.join(kindDir, `${safeId}.manifest.json`),
      );
      const dbPath = assertContainedPath(kindDir, path.join(kindDir, item.dbFilename));

      if (fs.existsSync(dbPath)) {
        fs.rmSync(dbPath, { force: true });
      }
      if (fs.existsSync(manifestPath)) {
        fs.rmSync(manifestPath, { force: true });
      }
      prunedIds.push(safeId);
    }

    return prunedIds;
  }
}
