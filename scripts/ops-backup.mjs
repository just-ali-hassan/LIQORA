import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT_DIR = path.resolve(
  path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')),
  '..',
);
const STORAGE_DIST_ENTRY = path.join(ROOT_DIR, 'packages', 'storage', 'dist', 'index.js');

function printUsage() {
  console.log(
    [
      'Usage: pnpm ops:backup -- [options]',
      '',
      'Options:',
      '  --db <path>               Source SQLite database path (default: <LIQORA_DATA_DIR>/liqora.db)',
      '  --backup-dir <path>       Backup root directory (default: <dbDir>/backups)',
      '  --attachments-dir <path>  Attachments root directory (default: <dbDir>/attachments)',
      '  --kind <manual|daily>     Backup kind (default: manual)',
      '  --retention <n>           Retention limit per kind (1..1000, default: 14)',
      '  --json                    Print JSON output only',
      '  -h, --help                Show help',
    ].join('\n'),
  );
}

function parseArgs(argv) {
  const opts = {
    dbPath: undefined,
    backupDir: undefined,
    attachmentsDir: undefined,
    kind: 'manual',
    retentionLimit: undefined,
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') {
      continue;
    }
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      continue;
    }
    if (arg === '--json') {
      opts.json = true;
      continue;
    }
    if (arg === '--db') {
      const val = argv[++i];
      if (!val) throw new Error('Missing value for --db');
      opts.dbPath = val;
      continue;
    }
    if (arg === '--backup-dir') {
      const val = argv[++i];
      if (!val) throw new Error('Missing value for --backup-dir');
      opts.backupDir = val;
      continue;
    }
    if (arg === '--attachments-dir') {
      const val = argv[++i];
      if (!val) throw new Error('Missing value for --attachments-dir');
      opts.attachmentsDir = val;
      continue;
    }
    if (arg === '--kind') {
      const val = argv[++i];
      if (val !== 'manual' && val !== 'daily') {
        throw new Error(`Invalid --kind '${val ?? ''}'. Expected 'manual' or 'daily'.`);
      }
      opts.kind = val;
      continue;
    }
    if (arg === '--retention') {
      const val = argv[++i];
      const parsed = Number.parseInt(val ?? '', 10);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1000) {
        throw new Error(`Invalid --retention '${val ?? ''}'. Expected integer 1..1000.`);
      }
      opts.retentionLimit = parsed;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printUsage();
    return;
  }

  if (!fs.existsSync(STORAGE_DIST_ENTRY)) {
    throw new Error(
      `Compiled @liqora/storage not found at ${STORAGE_DIST_ENTRY}. Run 'pnpm build' first.`,
    );
  }

  const { AttachmentStore, BackupIntegrityManager, openSqliteConnection, resolveDataDir } =
    await import(pathToFileURL(STORAGE_DIST_ENTRY).href);

  const dataDir = resolveDataDir();
  const dbPath = path.resolve(opts.dbPath ?? path.join(dataDir, 'liqora.db'));
  if (!fs.existsSync(dbPath)) {
    throw new Error(`Source database not found: ${dbPath}`);
  }

  const dbParent = path.dirname(dbPath);
  const backupDir = path.resolve(opts.backupDir ?? path.join(dbParent, 'backups'));
  const attachmentsDir = path.resolve(opts.attachmentsDir ?? path.join(dbParent, 'attachments'));

  const conn = openSqliteConnection(dbPath);
  try {
    const attachmentStore = new AttachmentStore({ attachmentsRootDir: attachmentsDir });
    const manager = new BackupIntegrityManager({
      backupRootDir: backupDir,
      attachmentStore,
      ...(opts.retentionLimit !== undefined ? { defaultRetentionLimit: opts.retentionLimit } : {}),
    });

    const result = await manager.createVerifiedBackup(conn.sqlite, {
      kind: opts.kind,
      ...(opts.retentionLimit !== undefined ? { retentionLimit: opts.retentionLimit } : {}),
    });

    const summary = {
      ok: result.verification.valid,
      backupId: result.manifest.backupId,
      kind: result.manifest.kind,
      schemaVersion: result.manifest.schemaVersion,
      createdAtIso: result.manifest.createdAtIso,
      dbByteSize: result.manifest.dbByteSize,
      dbSha256: result.manifest.dbSha256,
      attachmentCount: result.manifest.attachmentCount,
      auditTipSeq: result.manifest.auditTipSeq,
      auditTipHash: result.manifest.auditTipHash,
      prunedCount: result.prunedBackupIds.length,
      prunedBackupIds: result.prunedBackupIds,
      dbPath: result.dbPath,
      manifestPath: result.manifestPath,
      integrityCheck: result.verification.integrityCheck,
      auditChainValid: result.verification.auditVerification.valid,
    };

    if (opts.json) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log(`LIQORA verified backup complete: ${summary.backupId}`);
      console.log(`  kind:          ${summary.kind}`);
      console.log(`  dbSha256:      ${summary.dbSha256}`);
      console.log(`  auditTipSeq:   ${summary.auditTipSeq}`);
      console.log(`  auditTipHash:  ${summary.auditTipHash}`);
      console.log(`  attachments:   ${summary.attachmentCount}`);
      console.log(`  prunedCount:   ${summary.prunedCount}`);
      console.log(`  manifestPath:  ${summary.manifestPath}`);
    }

    if (!result.verification.valid) {
      process.exitCode = 1;
    }
  } finally {
    conn.sqlite.close();
  }
}

main().catch((err) => {
  console.error(`ops:backup failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
