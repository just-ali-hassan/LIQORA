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
      'Usage: pnpm ops:verify-backup -- [options]',
      '',
      'Options:',
      '  --backup-dir <path>       Backup root directory (default: <LIQORA_DATA_DIR>/backups)',
      '  --backup-id <id>          Backup ID to verify (defaults to latest if omitted)',
      '  --manifest <path>         Path to a specific .manifest.json file',
      '  --kind <kind>             Preferred kind: manual | daily | pre-migration',
      '  --attachments-dir <path>  Attachments directory to verify checksums against',
      '  --skip-attachments        Skip on-disk attachment file verification',
      '  --target-db <path>        Run restore preflight check against target DB path (non-destructive)',
      '  --latest                  Verify the newest backup in backup-dir',
      '  --json                    Print JSON output only',
      '  -h, --help                Show help',
    ].join('\n'),
  );
}

function parseArgs(argv) {
  const opts = {
    backupDir: undefined,
    backupId: undefined,
    manifestPath: undefined,
    kind: undefined,
    attachmentsDir: undefined,
    skipAttachments: false,
    targetDbPath: undefined,
    latest: false,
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
    if (arg === '--latest') {
      opts.latest = true;
      continue;
    }
    if (arg === '--skip-attachments') {
      opts.skipAttachments = true;
      continue;
    }
    if (arg === '--backup-dir') {
      const val = argv[++i];
      if (!val) throw new Error('Missing value for --backup-dir');
      opts.backupDir = val;
      continue;
    }
    if (arg === '--backup-id') {
      const val = argv[++i];
      if (!val) throw new Error('Missing value for --backup-id');
      opts.backupId = val;
      continue;
    }
    if (arg === '--manifest') {
      const val = argv[++i];
      if (!val) throw new Error('Missing value for --manifest');
      opts.manifestPath = val;
      continue;
    }
    if (arg === '--kind') {
      const val = argv[++i];
      if (val !== 'manual' && val !== 'daily' && val !== 'pre-migration') {
        throw new Error(
          `Invalid --kind '${val ?? ''}'. Expected 'manual', 'daily', or 'pre-migration'.`,
        );
      }
      opts.kind = val;
      continue;
    }
    if (arg === '--attachments-dir') {
      const val = argv[++i];
      if (!val) throw new Error('Missing value for --attachments-dir');
      opts.attachmentsDir = val;
      continue;
    }
    if (arg === '--target-db') {
      const val = argv[++i];
      if (!val) throw new Error('Missing value for --target-db');
      opts.targetDbPath = val;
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

  const { AttachmentStore, BackupIntegrityManager, resolveDataDir } = await import(
    pathToFileURL(STORAGE_DIST_ENTRY).href
  );

  let backupDir = opts.backupDir ? path.resolve(opts.backupDir) : undefined;
  let backupId = opts.backupId;
  let kind = opts.kind;

  if (opts.manifestPath) {
    const resolvedManifest = path.resolve(opts.manifestPath);
    if (!fs.existsSync(resolvedManifest)) {
      throw new Error(`Backup manifest not found: ${resolvedManifest}`);
    }
    const baseName = path.basename(resolvedManifest);
    if (!baseName.endsWith('.manifest.json')) {
      throw new Error(`Expected .manifest.json file, got '${baseName}'.`);
    }
    const kindDir = path.dirname(resolvedManifest);
    const derivedKind = path.basename(kindDir);
    if (derivedKind !== 'manual' && derivedKind !== 'daily' && derivedKind !== 'pre-migration') {
      throw new Error(
        `Manifest parent folder '${derivedKind}' must be manual, daily, or pre-migration.`,
      );
    }
    backupDir = backupDir ?? path.dirname(kindDir);
    kind = kind ?? derivedKind;
    backupId = backupId ?? baseName.slice(0, -'.manifest.json'.length);
  }

  if (!backupDir) {
    backupDir = path.join(resolveDataDir(), 'backups');
  }

  let attachmentStore;
  if (!opts.skipAttachments) {
    const candidateAttachmentsDir = opts.attachmentsDir
      ? path.resolve(opts.attachmentsDir)
      : path.join(path.dirname(backupDir), 'attachments');
    if (opts.attachmentsDir || fs.existsSync(candidateAttachmentsDir)) {
      attachmentStore = new AttachmentStore({ attachmentsRootDir: candidateAttachmentsDir });
    }
  }

  const manager = new BackupIntegrityManager({
    backupRootDir: backupDir,
    ...(attachmentStore ? { attachmentStore } : {}),
  });

  if (!backupId) {
    const backups = manager.listBackups(kind);
    if (backups.length === 0) {
      throw new Error(`No verified backup manifests found in ${backupDir}`);
    }
    const target = backups[0];
    backupId = target.backupId;
    kind = kind ?? target.kind;
  }

  const verification = opts.targetDbPath
    ? manager.preflightRestore(backupId, opts.targetDbPath).verification
    : manager.verifyBackup(backupId, kind);

  const report = {
    valid: verification.valid,
    backupId: verification.backupId,
    checksumMatch: verification.checksumMatch,
    integrityCheck: verification.integrityCheck,
    auditVerification: verification.auditVerification,
    missingAttachments: verification.missingAttachments,
    mismatchedAttachments: verification.mismatchedAttachments,
    reason: verification.reason,
    ...(opts.targetDbPath
      ? { restorePreflightReady: verification.valid, targetDbPath: path.resolve(opts.targetDbPath) }
      : {}),
  };

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `LIQORA backup verification ${report.valid ? 'PASSED' : 'FAILED'}: ${report.backupId}`,
    );
    console.log(`  checksumMatch:     ${report.checksumMatch}`);
    console.log(`  integrityCheck:    ${report.integrityCheck}`);
    console.log(
      `  auditChainValid:   ${report.auditVerification.valid} (rows=${report.auditVerification.checkedRows}, lastSeq=${report.auditVerification.lastSeq})`,
    );
    if (report.missingAttachments.length > 0) {
      console.log(`  missingAttachments: ${report.missingAttachments.join(', ')}`);
    }
    if (report.mismatchedAttachments.length > 0) {
      console.log(`  mismatchedAttachments: ${report.mismatchedAttachments.join(', ')}`);
    }
    if (report.reason) {
      console.log(`  reason:            ${report.reason}`);
    }
  }

  if (!verification.valid) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`ops:verify-backup failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
