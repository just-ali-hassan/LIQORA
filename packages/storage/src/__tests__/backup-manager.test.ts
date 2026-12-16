import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, describe, expect, it } from 'vitest';
import {
  BackupIntegrityManager,
  BackupManagerError,
  bootStorage,
  openSqliteConnection,
} from '../index.js';

const TEMP_DIRS: string[] = [];

function createTestDir(name: string): string {
  const dir = path.resolve(
    process.cwd(),
    '.tmp',
    'test-backup-manager',
    `${name}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  fs.mkdirSync(dir, { recursive: true });
  TEMP_DIRS.push(dir);
  return dir;
}

const VALID_1X1_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

afterAll(() => {
  for (const dir of TEMP_DIRS) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('@liqora/storage Phase 10A BackupIntegrityManager & Audit Chain Verification', () => {
  it('creates hot WAL online backup with atomic manifest, attachment checksums, and passes verification', async () => {
    const workDir = createTestDir('hot-backup');
    const dbPath = path.join(workDir, 'liqora.db');
    const backupDir = path.join(workDir, 'backups');
    const attachmentsDir = path.join(workDir, 'attachments');

    let nowUtcMs = Date.UTC(2026, 11, 16, 10, 0, 0);
    const runtime = await bootStorage({
      dbPath,
      backupDir,
      attachmentsDir,
      clock: { nowUtcMs: () => nowUtcMs },
    });

    try {
      const ev1 = runtime.repos.audit.append({
        eventType: 'ModeChanged',
        occurredUtcMs: nowUtcMs + 1000,
        source: 'test:backup',
        payload: { oldMode: 'SIGNAL', newMode: 'SIGNAL' },
      });

      const entry = runtime.repos.journal.createEntry(
        {
          environment: 'PAPER',
          signalId: null,
          paperPositionId: null,
          backtestTradeId: null,
          livePositionId: null,
          strategyVersionId: null,
          symbol: 'BTCUSDT',
          tf: '15m',
          side: 'LONG',
          setupGrade: 'A+',
          planned: {
            entryPrice: '94000.00',
            slPrice: '93500.00',
            tp1Price: '95500.00',
            tp2Price: null,
            invalidationPrice: '93600.00',
            rrRatio: 3,
          },
          actual: {
            entryPrice: null,
            exitPrice: null,
            qty: null,
            pnl: null,
            realizedRr: null,
            closeReason: null,
          },
          ruleContext: {
            strategyName: 'smc-ict-baseline',
            passedRulesCount: 1,
            checklist: [{ ruleKey: 'liquidity-sweep', passed: true, reason: 'Clean sweep' }],
            notes: null,
          },
          tags: ['london'],
          emotionNotes: 'Calm',
          ownerNotes: 'Clean sweep',
          closedUtcMs: null,
        },
        { source: 'test:journal' },
      );

      const attached = runtime.repos.journal.addAttachment({
        journalEntryId: entry.id,
        buffer: VALID_1X1_PNG,
        claimedMimeType: 'image/png',
        caption: 'Chart snapshot',
        audit: { source: 'test:journal' },
      });

      nowUtcMs += 5000;
      const result = await runtime.createVerifiedBackup({ kind: 'manual' });

      expect(result.manifest.kind).toBe('manual');
      expect(result.manifest.schemaVersion).toBe(runtime.schemaVersion);
      expect(result.manifest.createdAtUtc).toBe(nowUtcMs);
      expect(result.manifest.auditTipSeq).toBe(ev1.seq + 2);
      expect(result.manifest.attachmentCount).toBe(1);
      expect(result.manifest.attachmentChecksums[attached.relPath]).toBe(attached.sha256);
      expect(result.manifest.dbSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(fs.existsSync(result.dbPath)).toBe(true);
      expect(fs.existsSync(result.manifestPath)).toBe(true);

      expect(result.verification.valid).toBe(true);
      expect(result.verification.checksumMatch).toBe(true);
      expect(result.verification.integrityCheck).toBe('ok');
      expect(result.verification.auditVerification.valid).toBe(true);
      expect(result.verification.auditVerification.checkedRows).toBe(3);
      expect(result.verification.missingAttachments).toEqual([]);
      expect(result.verification.mismatchedAttachments).toEqual([]);

      const preflight = runtime.backupManager!.preflightRestore(result.manifest.backupId, dbPath);
      expect(preflight.ready).toBe(true);
      expect(preflight.reason).toBeNull();
    } finally {
      runtime.close();
    }
  });

  it('prunes older backups beyond retentionLimit while enforcing strict path containment', async () => {
    const workDir = createTestDir('retention');
    const dbPath = path.join(workDir, 'liqora.db');
    const backupDir = path.join(workDir, 'backups');

    let nowUtcMs = Date.UTC(2026, 11, 16, 12, 0, 0);
    const runtime = await bootStorage({
      dbPath,
      backupDir,
      clock: { nowUtcMs: () => nowUtcMs },
    });

    try {
      const createdIds: string[] = [];
      for (let i = 0; i < 4; i += 1) {
        nowUtcMs += 60_000;
        runtime.repos.audit.append({
          eventType: 'ModeChanged',
          occurredUtcMs: nowUtcMs,
          source: 'test:retention',
          payload: { iteration: i },
        });
        const res = await runtime.createVerifiedBackup({ kind: 'daily', retentionLimit: 2 });
        createdIds.push(res.manifest.backupId);
      }

      const listed = runtime.backupManager!.listBackups('daily');
      expect(listed).toHaveLength(2);
      expect(listed.map((b) => b.backupId)).toEqual([createdIds[3], createdIds[2]]);

      // Oldest 2 files must be pruned from disk
      expect(fs.existsSync(path.join(backupDir, 'daily', `${createdIds[0]}.db`))).toBe(false);
      expect(fs.existsSync(path.join(backupDir, 'daily', `${createdIds[1]}.manifest.json`))).toBe(
        false,
      );

      // Path traversal / invalid IDs must fail closed
      expect(() => runtime.backupManager!.verifyBackup('../evil')).toThrow(BackupManagerError);
      expect(() => runtime.backupManager!.resolveKindPath('manual', '../../outside.db')).toThrow(
        BackupManagerError,
      );
    } finally {
      runtime.close();
    }
  });

  it('detects single-byte/row audit_events tampering inside a backup and reports exact broken seq + eventId', async () => {
    const workDir = createTestDir('tamper-detect');
    const dbPath = path.join(workDir, 'liqora.db');
    const backupDir = path.join(workDir, 'backups');

    let nowUtcMs = Date.UTC(2026, 11, 16, 14, 0, 0);
    const runtime = await bootStorage({
      dbPath,
      backupDir,
      clock: { nowUtcMs: () => nowUtcMs },
    });

    let createdBackupId: string;
    let backupDbPath: string;
    let backupManifestPath: string;
    let secondEventId: string;

    try {
      runtime.repos.audit.append({
        eventType: 'ModeChanged',
        occurredUtcMs: nowUtcMs + 1000,
        source: 'test:tamper',
        payload: { step: 1 },
      });
      const second = runtime.repos.audit.append({
        eventType: 'ModeChanged',
        occurredUtcMs: nowUtcMs + 2000,
        source: 'test:tamper',
        payload: { step: 2 },
      });
      secondEventId = second.eventId;

      nowUtcMs += 5000;
      const backupRes = await runtime.createVerifiedBackup({ kind: 'manual' });
      createdBackupId = backupRes.manifest.backupId;
      backupDbPath = backupRes.dbPath;
      backupManifestPath = backupRes.manifestPath;
    } finally {
      runtime.close();
    }

    // 1. Modify DB without updating manifest -> SHA-256 mismatch detected
    const tamperedConn = new Database(backupDbPath);
    try {
      tamperedConn.exec('DROP TRIGGER trg_audit_events_no_update;');
      tamperedConn
        .prepare('UPDATE audit_events SET payload_json = \'{"step":9}\' WHERE seq = 2')
        .run();
    } finally {
      tamperedConn.close();
    }

    const manager = new BackupIntegrityManager({ backupRootDir: backupDir });
    const shaFail = manager.verifyBackup(createdBackupId);
    expect(shaFail.valid).toBe(false);
    expect(shaFail.checksumMatch).toBe(false);
    expect(shaFail.auditVerification.valid).toBe(false);
    expect(shaFail.auditVerification.brokenAtSeq).toBe(2);
    expect(shaFail.auditVerification.brokenAtEventId).toBe(secondEventId);

    // 2. Even if an attacker recomputes the file SHA-256 in manifest, audit chain verification catches tamper!
    const rawManifest = JSON.parse(fs.readFileSync(backupManifestPath, 'utf8')) as {
      dbSha256: string;
    };
    rawManifest.dbSha256 = crypto
      .createHash('sha256')
      .update(fs.readFileSync(backupDbPath))
      .digest('hex');
    fs.writeFileSync(backupManifestPath, JSON.stringify(rawManifest, null, 2), 'utf8');

    const chainFail = manager.verifyBackup(createdBackupId);
    expect(chainFail.checksumMatch).toBe(true);
    expect(chainFail.integrityCheck).toBe('ok');
    expect(chainFail.valid).toBe(false);
    expect(chainFail.auditVerification.valid).toBe(false);
    expect(chainFail.auditVerification.brokenAtSeq).toBe(2);
    expect(chainFail.auditVerification.brokenAtEventId).toBe(secondEventId);

    // Restore preflight must block unverified/tampered backups without touching live DB
    const liveBefore = fs.readFileSync(dbPath);
    const preflight = manager.preflightRestore(createdBackupId, dbPath);
    expect(preflight.ready).toBe(false);
    expect(fs.readFileSync(dbPath).equals(liveBefore)).toBe(true);
  });

  it('checkpoints WAL cleanly on storage close', async () => {
    const workDir = createTestDir('wal-checkpoint');
    const dbPath = path.join(workDir, 'liqora.db');
    const runtime = await bootStorage({
      dbPath,
      clock: { nowUtcMs: () => Date.UTC(2026, 11, 16, 15, 0, 0) },
    });

    runtime.repos.audit.append({
      eventType: 'ModeChanged',
      occurredUtcMs: Date.UTC(2026, 11, 16, 15, 0, 1),
      source: 'test:wal',
      payload: { ok: true },
    });

    const walBefore = runtime.getWalStatus();
    expect(walBefore.journalMode).toBe('wal');

    runtime.close();

    // After TRUNCATE checkpoint + close, re-opening passes quick_check & audit chain cleanly
    const reopened = openSqliteConnection(dbPath);
    try {
      expect(reopened.journalMode).toBe('wal');
      const count = reopened.sqlite.prepare('SELECT COUNT(*) AS count FROM audit_events').get() as {
        count: number;
      };
      expect(count.count).toBe(1);
    } finally {
      reopened.sqlite.close();
    }
  });
});
