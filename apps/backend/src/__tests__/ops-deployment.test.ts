import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { FEATURE_FLAGS } from '@liqora/contracts';
import { bootStorage, openSqliteConnection } from '@liqora/storage';
import { AuthService, createBackendApp, verifyPinScrypt } from '../index.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const TEMP_DIRS: string[] = [];

const VALID_1X1_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

function createTempDir(name: string): string {
  const dir = path.resolve(
    ROOT_DIR,
    '.tmp',
    'test-ops-deployment',
    `${name}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  fs.mkdirSync(dir, { recursive: true });
  TEMP_DIRS.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of TEMP_DIRS) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Phase 10B: VPS Deployment Artifacts, Ops CLIs & Static Invariants', () => {
  it('enables FEATURE_FLAGS.MOBILE_VPS_HARDENING for Phase 10', () => {
    expect(FEATURE_FLAGS.MOBILE_VPS_HARDENING.enabled).toBe(true);
    expect(FEATURE_FLAGS.MOBILE_VPS_HARDENING.plannedLabel).toBe('Phase 10');
  });

  it(
    'runs ops:backup and ops:verify-backup end-to-end and detects tampered backup & attachment',
    { timeout: 20_000 },
    async () => {
      const workDir = createTempDir('backup-cli');
      const dbPath = path.join(workDir, 'liqora.db');
      const backupDir = path.join(workDir, 'backups');
      const attachmentsDir = path.join(workDir, 'attachments');

      const fixedNowUtcMs = Date.UTC(2026, 11, 16, 18, 0, 0);
      const storage = await bootStorage({
        dbPath,
        backupDir,
        attachmentsDir,
        clock: { nowUtcMs: () => fixedNowUtcMs },
      });

      let attachmentRelPath: string;
      try {
        storage.repos.audit.append({
          eventType: 'ModeChanged',
          occurredUtcMs: fixedNowUtcMs + 1000,
          source: 'test:ops-cli',
          payload: { oldMode: 'SIGNAL', newMode: 'SIGNAL' },
        });

        const entry = storage.repos.journal.createEntry(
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
              checklist: [{ ruleKey: 'liquidity-sweep', passed: true, reason: 'Sweep' }],
              notes: null,
            },
            tags: ['london'],
            emotionNotes: 'Calm',
            ownerNotes: 'Clean',
            closedUtcMs: null,
          },
          { source: 'test:ops-cli' },
        );

        const att = storage.repos.journal.addAttachment({
          journalEntryId: entry.id,
          buffer: VALID_1X1_PNG,
          claimedMimeType: 'image/png',
          caption: 'Chart',
          audit: { source: 'test:ops-cli' },
        });
        attachmentRelPath = att.relPath;
      } finally {
        storage.close();
      }

      // 1. Create verified daily backup via CLI
      const backupStdout = execFileSync(
        process.execPath,
        [
          path.join(ROOT_DIR, 'scripts', 'ops-backup.mjs'),
          '--db',
          dbPath,
          '--backup-dir',
          backupDir,
          '--attachments-dir',
          attachmentsDir,
          '--kind',
          'daily',
          '--json',
        ],
        { cwd: ROOT_DIR, encoding: 'utf8' },
      );

      const backupSummary = JSON.parse(backupStdout) as {
        ok: boolean;
        backupId: string;
        kind: string;
        dbSha256: string;
        auditTipSeq: number;
        auditTipHash: string;
        attachmentCount: number;
        manifestPath: string;
        dbPath: string;
        auditChainValid: boolean;
      };

      expect(backupSummary.ok).toBe(true);
      expect(backupSummary.kind).toBe('daily');
      expect(backupSummary.dbSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(backupSummary.auditTipSeq).toBeGreaterThanOrEqual(3);
      expect(backupSummary.auditTipHash).toMatch(/^[0-9a-f]{64}$/);
      expect(backupSummary.attachmentCount).toBe(1);
      expect(backupSummary.auditChainValid).toBe(true);
      expect(fs.existsSync(backupSummary.manifestPath)).toBe(true);
      expect(fs.existsSync(backupSummary.dbPath)).toBe(true);

      // 2. Verify backup + restore preflight via CLI
      const verifyStdout = execFileSync(
        process.execPath,
        [
          path.join(ROOT_DIR, 'scripts', 'ops-verify-backup.mjs'),
          '--manifest',
          backupSummary.manifestPath,
          '--attachments-dir',
          attachmentsDir,
          '--target-db',
          dbPath,
          '--json',
        ],
        { cwd: ROOT_DIR, encoding: 'utf8' },
      );

      const verifyReport = JSON.parse(verifyStdout) as {
        valid: boolean;
        backupId: string;
        checksumMatch: boolean;
        integrityCheck: string;
        auditVerification: { valid: boolean; checkedRows: number };
        restorePreflightReady: boolean;
      };

      expect(verifyReport.valid).toBe(true);
      expect(verifyReport.backupId).toBe(backupSummary.backupId);
      expect(verifyReport.checksumMatch).toBe(true);
      expect(verifyReport.integrityCheck).toBe('ok');
      expect(verifyReport.auditVerification.valid).toBe(true);
      expect(verifyReport.restorePreflightReady).toBe(true);

      // 3. Detect attachment tampering with non-zero exit code
      const attSubPath = attachmentRelPath.slice('attachments/'.length);
      const attDiskPath = path.join(attachmentsDir, attSubPath);
      const originalAttBytes = fs.readFileSync(attDiskPath);
      fs.writeFileSync(attDiskPath, Buffer.concat([originalAttBytes, Buffer.from([0x01])]));

      const tamperedAttRun = spawnSync(
        process.execPath,
        [
          path.join(ROOT_DIR, 'scripts', 'ops-verify-backup.mjs'),
          '--manifest',
          backupSummary.manifestPath,
          '--attachments-dir',
          attachmentsDir,
          '--json',
        ],
        { cwd: ROOT_DIR, encoding: 'utf8' },
      );
      expect(tamperedAttRun.status).toBe(1);
      const tamperedAttReport = JSON.parse(tamperedAttRun.stdout) as {
        valid: boolean;
        mismatchedAttachments: string[];
      };
      expect(tamperedAttReport.valid).toBe(false);
      expect(tamperedAttReport.mismatchedAttachments).toContain(attachmentRelPath);

      // Restore original attachment bytes so next check isolates DB audit tampering
      fs.writeFileSync(attDiskPath, originalAttBytes);

      // 4. Detect tampered audit row inside backup DB (even if manifest SHA-256 is recomputed)
      const tamperedConn = openSqliteConnection(backupSummary.dbPath);
      try {
        tamperedConn.sqlite.exec('DROP TRIGGER IF EXISTS trg_audit_events_no_update;');
        tamperedConn.sqlite
          .prepare('UPDATE audit_events SET payload_json = \'{"tampered":true}\' WHERE seq = 1')
          .run();
      } finally {
        tamperedConn.sqlite.close();
      }
      const newSha = crypto
        .createHash('sha256')
        .update(fs.readFileSync(backupSummary.dbPath))
        .digest('hex');
      const manifestJson = JSON.parse(
        fs.readFileSync(backupSummary.manifestPath, 'utf8'),
      ) as Record<string, unknown>;
      manifestJson['dbSha256'] = newSha;
      fs.writeFileSync(backupSummary.manifestPath, JSON.stringify(manifestJson, null, 2));

      const tamperedAuditRun = spawnSync(
        process.execPath,
        [
          path.join(ROOT_DIR, 'scripts', 'ops-verify-backup.mjs'),
          '--manifest',
          backupSummary.manifestPath,
          '--attachments-dir',
          attachmentsDir,
          '--json',
        ],
        { cwd: ROOT_DIR, encoding: 'utf8' },
      );
      expect(tamperedAuditRun.status).toBe(1);
      const tamperedAuditReport = JSON.parse(tamperedAuditRun.stdout) as {
        valid: boolean;
        auditVerification: { valid: boolean; brokenAtSeq: number | null };
      };
      expect(tamperedAuditReport.valid).toBe(false);
      expect(tamperedAuditReport.auditVerification.valid).toBe(false);
      expect(tamperedAuditReport.auditVerification.brokenAtSeq).toBe(1);
    },
  );

  it('generates scrypt hash via ops:hash-password without echoing plaintext and verifies via AuthService', async () => {
    const secretPassphrase = 'Liqora-VPS-Test-Passphrase-2026!';
    const run = spawnSync(
      process.execPath,
      [path.join(ROOT_DIR, 'scripts', 'ops-hash-password.mjs')],
      {
        cwd: ROOT_DIR,
        input: `${secretPassphrase}\n`,
        encoding: 'utf8',
      },
    );

    expect(run.status).toBe(0);
    const hash = run.stdout.trim();
    expect(hash).toMatch(/^\$scrypt\$N=16384,r=8,p=1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    expect(run.stdout).not.toContain(secretPassphrase);
    expect(run.stderr).not.toContain(secretPassphrase);
    expect(verifyPinScrypt(secretPassphrase, hash)).toBe(true);
    expect(verifyPinScrypt('wrong-passphrase', hash)).toBe(false);

    // Verify full AuthService integration with generated hash
    const storage = await bootStorage({
      dbPath: ':memory:',
      clock: { nowUtcMs: () => Date.UTC(2026, 11, 16, 18, 0, 0) },
    });
    try {
      const auth = new AuthService({
        clock: { nowUtcMs: () => Date.UTC(2026, 11, 16, 18, 0, 0) },
        authRequired: true,
        pinHash: hash,
        auditRepo: storage.repos.audit,
        trustProxyTls: true,
        allowInsecureLanHttp: false,
      });

      const login = auth.attemptLogin({
        pin: secretPassphrase,
        clientIp: '127.0.0.1',
        userAgent: 'vitest',
        requestId: 'req_test',
      });
      expect(login.status).toBe('OK');
    } finally {
      storage.close();
    }

    // Rejects passing credential on CLI args
    const cliSecretReject = spawnSync(
      process.execPath,
      [path.join(ROOT_DIR, 'scripts', 'ops-hash-password.mjs'), '--password', secretPassphrase],
      { cwd: ROOT_DIR, input: '', encoding: 'utf8' },
    );
    expect(cliSecretReject.status).toBe(1);

    // Rejects short passphrase
    const shortReject = spawnSync(
      process.execPath,
      [path.join(ROOT_DIR, 'scripts', 'ops-hash-password.mjs')],
      { cwd: ROOT_DIR, input: 'short\n', encoding: 'utf8' },
    );
    expect(shortReject.status).toBe(1);
  });

  it('enforces security & hardening invariants on Dockerfile, docker-compose.yml, and proxy templates', () => {
    const dockerfile = fs.readFileSync(path.join(ROOT_DIR, 'Dockerfile'), 'utf8');
    const dockerignore = fs.readFileSync(path.join(ROOT_DIR, '.dockerignore'), 'utf8');
    const compose = fs.readFileSync(path.join(ROOT_DIR, 'deploy', 'docker-compose.yml'), 'utf8');
    const caddyfile = fs.readFileSync(path.join(ROOT_DIR, 'deploy', 'Caddyfile'), 'utf8');
    const nginxConf = fs.readFileSync(path.join(ROOT_DIR, 'deploy', 'nginx.conf'), 'utf8');
    const systemdSvc = fs.readFileSync(
      path.join(ROOT_DIR, 'deploy', 'systemd', 'liqora-backup.service'),
      'utf8',
    );
    const systemdTimer = fs.readFileSync(
      path.join(ROOT_DIR, 'deploy', 'systemd', 'liqora-backup.timer'),
      'utf8',
    );

    // Dockerfile invariants
    expect(dockerfile).toMatch(/FROM\s+node:22-/);
    expect(dockerfile).toContain('pnpm build');
    expect(dockerfile).toContain('pnpm prune --prod');
    expect(dockerfile).toContain('NODE_ENV=production');
    expect(dockerfile).toContain('LIVE_TRADING_ENABLED=false');
    expect(dockerfile).toMatch(/USER\s+node\b/);
    expect(dockerfile).not.toMatch(/USER\s+root\b/);
    expect(dockerfile).toContain('HEALTHCHECK');
    expect(dockerfile).toContain('/api/v1/system/health');

    // .dockerignore excludes secrets and SQLite DBs
    expect(dockerignore).toContain('.env.*');
    expect(dockerignore).toContain('*.db');
    expect(dockerignore).toContain('backups');

    // docker-compose.yml invariants
    expect(compose).toMatch(/['"]127\.0\.0\.1:\$\{LIQORA_PORT:-8787\}:8787['"]/);
    expect(compose).not.toMatch(/-\s*["']?(?:0\.0\.0\.0:)?8787:8787["']?/);
    expect(compose).toMatch(/LIVE_TRADING_ENABLED:\s*['"]false['"]/);
    expect(compose).toContain('read_only: true');
    expect(compose).toContain('no-new-privileges:true');
    expect(compose).toMatch(/cap_drop:\s*\r?\n\s*-\s*ALL/);
    expect(compose).toContain('tmpfs:');
    expect(compose).toContain('init: true');
    expect(compose).toContain('stop_grace_period: 30s');
    expect(compose).toContain('${LIQORA_PIN_HASH:?');
    expect(compose).not.toMatch(/\$scrypt\$/);

    // Reverse proxy & systemd templates
    expect(caddyfile).toContain('reverse_proxy 127.0.0.1:8787');
    expect(caddyfile).toContain('Strict-Transport-Security');
    expect(nginxConf).toContain('proxy_pass http://127.0.0.1:8787');
    expect(nginxConf).toContain('location /ws');
    expect(nginxConf).toContain('Strict-Transport-Security');
    expect(systemdSvc).toContain('ops-backup.mjs');
    expect(systemdTimer).toContain('OnCalendar=');
  });

  it('serves built PWA static assets cleanly while blocking path traversal and keeping API 404 JSON', async () => {
    const webDist = createTempDir('web-dist');
    fs.mkdirSync(path.join(webDist, 'assets'), { recursive: true });
    fs.writeFileSync(
      path.join(webDist, 'index.html'),
      '<!doctype html><html><body>LIQORA</body></html>',
    );
    fs.writeFileSync(path.join(webDist, 'assets', 'app.js'), 'console.log("ok");');

    const handle = await createBackendApp({
      dbPath: ':memory:',
      clock: { nowUtcMs: () => Date.UTC(2026, 11, 16, 18, 0, 0) },
      configOverrides: { nodeEnv: 'production', host: '127.0.0.1', port: 8787 },
      webDistDir: webDist,
    });

    try {
      const rootRes = await handle.app.inject({
        method: 'GET',
        url: '/',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(rootRes.statusCode).toBe(200);
      expect(rootRes.headers['content-type']).toContain('text/html');
      expect(rootRes.headers['cache-control']).toBe('no-cache');
      expect(rootRes.body).toContain('LIQORA');

      const assetRes = await handle.app.inject({
        method: 'GET',
        url: '/assets/app.js',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(assetRes.statusCode).toBe(200);
      expect(assetRes.headers['content-type']).toContain('application/javascript');
      expect(assetRes.headers['cache-control']).toContain('immutable');

      const spaFallbackRes = await handle.app.inject({
        method: 'GET',
        url: '/journal',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(spaFallbackRes.statusCode).toBe(200);
      expect(spaFallbackRes.body).toContain('LIQORA');

      const traversalRes = await handle.app.inject({
        method: 'GET',
        url: '/..%2f..%2fpackage.json',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(traversalRes.statusCode).toBe(404);

      const apiNotFound = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/system/does-not-exist',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(apiNotFound.statusCode).toBe(404);
      expect(apiNotFound.headers['cache-control']).toBe('no-store');
      expect(apiNotFound.json().error.code).toBe('NOT_FOUND');
    } finally {
      await handle.close();
    }
  });
});
