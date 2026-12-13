import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, describe, expect, it } from 'vitest';
import {
  REDACTED_MARKER,
  StorageBootError,
  bootStorage,
  computeAuditEventHash,
  openSqliteConnection,
  runQuickCheck,
} from '../index.js';

const TEMP_DIRS: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `liqora-storage-${prefix}-`));
  TEMP_DIRS.push(dir);
  return dir;
}

function createRepoTmpDbPath(name: string): string {
  const repoTmp = path.resolve(process.cwd(), '.tmp', 'test-storage');
  fs.mkdirSync(repoTmp, { recursive: true });
  TEMP_DIRS.push(repoTmp);
  return path.join(repoTmp, `${name}-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
}

afterAll(() => {
  for (const dir of TEMP_DIRS) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('@liqora/storage Phase 1 persistence', () => {
  it('applies WAL, foreign_keys=ON, synchronous=FULL, and busy_timeout=5000 on file-backed DB', async () => {
    const dbPath = createRepoTmpDbPath('pragmas');
    const runtime = await bootStorage({
      dbPath,
      clock: { nowUtcMs: () => 1765480000000 },
    });

    try {
      expect(runtime.journalMode).toBe('wal');
      expect(runtime.bootStatus.quickCheck).toBe('ok');
      expect(runtime.bootStatus.auditVerification.valid).toBe(true);

      const verifyConn = openSqliteConnection(dbPath);
      try {
        expect(verifyConn.journalMode).toBe('wal');
        expect(Number(verifyConn.sqlite.pragma('foreign_keys', { simple: true }))).toBe(1);
        expect(
          Number(verifyConn.sqlite.pragma('synchronous', { simple: true })),
        ).toBeGreaterThanOrEqual(2);
        expect(
          Number(verifyConn.sqlite.pragma('busy_timeout', { simple: true })),
        ).toBeGreaterThanOrEqual(5000);
      } finally {
        verifyConn.sqlite.close();
      }
    } finally {
      runtime.close();
    }
  });

  it('enforces SQLite immutability triggers blocking UPDATE and DELETE on audit_events (invariant a)', async () => {
    const dbPath = createRepoTmpDbPath('triggers');
    const runtime = await bootStorage({
      dbPath,
      clock: { nowUtcMs: () => 1765480000000 },
    });

    try {
      const inserted = runtime.repos.audit.append({
        eventType: 'ModeChanged',
        occurredUtcMs: 1765480001000,
        source: 'test:triggers',
        payload: { oldMode: 'SIGNAL', newMode: 'SIGNAL' },
      });
      expect(inserted.seq).toBe(1);
    } finally {
      runtime.close();
    }

    const rawDb = new Database(dbPath);
    try {
      expect(() => {
        rawDb.prepare("UPDATE audit_events SET source = 'tampered' WHERE seq = 1").run();
      }).toThrow(/audit_events is append-only: UPDATE forbidden/);

      expect(() => {
        rawDb.prepare('DELETE FROM audit_events WHERE seq = 1').run();
      }).toThrow(/audit_events is append-only: DELETE forbidden/);
    } finally {
      rawDb.close();
    }
  });

  it('maintains contiguous SHA-256 hash chaining across multiple audit events', async () => {
    const runtime = await bootStorage({
      dbPath: ':memory:',
      clock: { nowUtcMs: () => 1765480000000 },
    });

    try {
      const e1 = runtime.repos.audit.append({
        eventType: 'EmergencyStopEngaged',
        occurredUtcMs: 1765480001000,
        source: 'test:chain',
        correlationId: 'corr-1',
        payload: { reason: 'drill' },
      });
      const e2 = runtime.repos.audit.append({
        eventType: 'EmergencyStopReleased',
        occurredUtcMs: 1765480002000,
        source: 'test:chain',
        correlationId: 'corr-1',
        payload: { phrase: 'DISARM' },
      });
      const e3 = runtime.repos.audit.append({
        eventType: 'SystemError',
        occurredUtcMs: 1765480003000,
        source: 'test:chain',
        payload: { detail: 'none' },
      });

      expect(e1.seq).toBe(1);
      expect(e1.prevHash).toBe('GENESIS');
      expect(e2.seq).toBe(2);
      expect(e2.prevHash).toBe(e1.eventHash);
      expect(e3.seq).toBe(3);
      expect(e3.prevHash).toBe(e2.eventHash);

      const recomputedE2 = computeAuditEventHash({
        prevHash: e1.eventHash,
        seq: e2.seq,
        eventId: e2.eventId,
        eventType: e2.eventType,
        occurredUtcMs: e2.occurredUtcMs,
        payloadJson: e2.payloadJson,
      });
      expect(recomputedE2).toBe(e2.eventHash);

      const verify = runtime.repos.audit.verifyHashChain();
      expect(verify).toEqual({
        valid: true,
        checkedRows: 3,
        lastSeq: 3,
        brokenAtSeq: null,
        reason: null,
      });

      const page = runtime.repos.audit.list({ limit: 2 });
      expect(page.items.map((x) => x.seq)).toEqual([3, 2]);
      expect(page.nextCursor).toBe('2');
    } finally {
      runtime.close();
    }
  });

  it('fails bootStorage() closed with STORAGE_CRITICAL when audit_events is tampered (invariant b)', async () => {
    const dbPath = createRepoTmpDbPath('tamper');
    const runtime = await bootStorage({
      dbPath,
      clock: { nowUtcMs: () => 1765480000000 },
    });

    runtime.repos.audit.append({
      eventType: 'ModeChanged',
      occurredUtcMs: 1765480001000,
      source: 'test:tamper',
      payload: { step: 1 },
    });
    runtime.repos.audit.append({
      eventType: 'ModeChanged',
      occurredUtcMs: 1765480002000,
      source: 'test:tamper',
      payload: { step: 2 },
    });
    runtime.close();

    // Bypass trigger via temporary trigger drop (simulating external offline file tampering)
    const rawDb = new Database(dbPath);
    try {
      rawDb.exec('DROP TRIGGER trg_audit_events_no_update;');
      rawDb.prepare('UPDATE audit_events SET payload_json = \'{"step":999}\' WHERE seq = 2').run();
    } finally {
      rawDb.close();
    }

    await expect(bootStorage({ dbPath })).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof StorageBootError &&
        err.code === 'STORAGE_CRITICAL' &&
        err.step === 'audit_hash_chain' &&
        err.message.includes('seq=2')
      );
    });
  });

  it('redacts sensitive keys and secret patterns before audit hashing and persistence', async () => {
    const runtime = await bootStorage({
      dbPath: ':memory:',
      clock: { nowUtcMs: () => 1765480000000 },
    });

    const syntheticGemini = 'AIza' + 'SyD1234567890abcdefghijklmnopqrstuv';
    const syntheticTelegram = '123456789' + ':AAH1234567890abcdefghijklmnopqrstuv';

    try {
      const record = runtime.repos.audit.append({
        eventType: 'SystemError',
        occurredUtcMs: 1765480001000,
        source: 'test:redactor',
        payload: {
          apiKey: 'my-secret-api-key',
          nested: {
            token: 'secret-token',
            pinHash: 'argon2id-hash',
            msg: `Leak attempt ${syntheticGemini} and ${syntheticTelegram}`,
          },
          safeField: 'BTCUSDT',
        },
      });

      expect(record.payloadJson).not.toContain('my-secret-api-key');
      expect(record.payloadJson).not.toContain('secret-token');
      expect(record.payloadJson).not.toContain('argon2id-hash');
      expect(record.payloadJson).not.toContain(syntheticGemini);
      expect(record.payloadJson).not.toContain(syntheticTelegram);
      expect(record.payloadJson).toContain(REDACTED_MARKER);
      expect(record.payloadJson).toContain('BTCUSDT');
    } finally {
      runtime.close();
    }
  });

  it('writes settings updates and SettingsUpdated audit events atomically in one transaction', async () => {
    let now = 1765480000000;
    const runtime = await bootStorage({
      dbPath: ':memory:',
      clock: { nowUtcMs: () => now },
    });

    try {
      now = 1765480005000;
      const saved = runtime.repos.settings.set('ui', {
        theme: 'light',
        colorBlindMode: true,
        timezone: 'Asia/Karachi',
        privacyMask: true,
        zenModeDefault: false,
      });

      expect(saved.value.timezone).toBe('Asia/Karachi');
      expect(runtime.repos.settings.get('ui').value.theme).toBe('light');

      const auditPage = runtime.repos.audit.list({ eventType: 'SettingsUpdated' });
      expect(auditPage.items).toHaveLength(1);
      const auditItem = auditPage.items[0];
      expect(auditItem).toBeDefined();
      expect(auditItem?.occurredUtcMs).toBe(1765480005000);
      expect(auditItem?.payloadJson).toContain('"timezone":"Asia/Karachi"');
    } finally {
      runtime.close();
    }
  });

  it('preserves emergency_stop_engaged and tilt_locked across restarts (invariant i)', async () => {
    const dbPath = createRepoTmpDbPath('restart-safety');
    let now = 1765480000000;

    const firstBoot = await bootStorage({
      dbPath,
      clock: { nowUtcMs: () => now },
    });
    firstBoot.repos.riskState.engageEmergencyStop('LIVE', 'Manual E-Stop drill');
    firstBoot.repos.riskState.setTiltLock('PAPER', true, {
      reason: '3_CONSECUTIVE_LOSSES',
      consecutiveLosses: 3,
      cooldownUntilUtcMs: now + 3600_000,
    });
    firstBoot.close();

    now += 10_000;
    const secondBoot = await bootStorage({
      dbPath,
      clock: { nowUtcMs: () => now },
    });
    try {
      expect(secondBoot.bootStatus.riskState.live.emergencyStopEngaged).toBe(true);
      expect(secondBoot.bootStatus.riskState.live.emergencyStopReason).toBe('Manual E-Stop drill');
      expect(secondBoot.bootStatus.riskState.paper.tiltLocked).toBe(true);
      expect(secondBoot.bootStatus.riskState.paper.tiltLockReason).toBe('3_CONSECUTIVE_LOSSES');
      expect(secondBoot.bootStatus.riskState.paper.consecutiveLosses).toBe(3);

      const disarmed = secondBoot.repos.riskState.disarmEmergencyStop('LIVE');
      expect(disarmed.emergencyStopEngaged).toBe(false);
    } finally {
      secondBoot.close();
    }
  });

  it('enforces CHECK(provider != mock) on instruments and seeds the 6 Phase 1 instruments', async () => {
    const dbPath = createRepoTmpDbPath('instruments');
    const runtime = await bootStorage({
      dbPath,
      clock: { nowUtcMs: () => 1765480000000 },
    });

    try {
      const list = runtime.repos.instruments.list({ watchlistOnly: true });
      expect(list.map((i) => i.symbol)).toEqual([
        'BTCUSDT',
        'ETHUSDT',
        'EURUSD',
        'NAS100',
        'SOLUSDT',
        'XAUUSD',
      ]);
    } finally {
      runtime.close();
    }

    const rawDb = new Database(dbPath);
    try {
      expect(() => {
        rawDb
          .prepare(
            `INSERT INTO instruments (
              provider, symbol, asset_class, price_scale, qty_scale, tick_size, step_size,
              session_profile, is_watchlist, is_enabled, updated_utc_ms
            ) VALUES ('mock', 'BTCUSDT', 'CRYPTO', 2, 5, '0.01', '0.00001', 'CRYPTO_24_7', 1, 1, 1765480000000)`,
          )
          .run();
      }).toThrow(/CHECK constraint failed/);
    } finally {
      rawDb.close();
    }
  });

  it('creates valid online SQLite backups passing PRAGMA quick_check', async () => {
    const dbPath = createRepoTmpDbPath('online-backup-src');
    const backupDir = createTempDir('online-backup-dest');
    const backupPath = path.join(backupDir, 'snapshot.db');

    const runtime = await bootStorage({
      dbPath,
      clock: { nowUtcMs: () => 1765480000000 },
    });

    try {
      runtime.repos.audit.append({
        eventType: 'ModeChanged',
        occurredUtcMs: 1765480001000,
        source: 'test:backup',
        payload: { ok: true },
      });

      const createdPath = await runtime.createBackup(backupPath);
      expect(createdPath).toBe(path.resolve(backupPath));
      expect(fs.existsSync(createdPath)).toBe(true);

      const backupDb = new Database(createdPath, { readonly: true });
      try {
        expect(runQuickCheck(backupDb)).toBe('ok');
        const count = backupDb.prepare('SELECT COUNT(*) AS count FROM audit_events').get() as {
          count: number;
        };
        expect(count.count).toBe(1);
      } finally {
        backupDb.close();
      }
    } finally {
      runtime.close();
    }
  });

  it('persists verified closed candles, enforces composite upsert & non-mock constraints, and prunes 15m retention >730d', async () => {
    const dbPath = createRepoTmpDbPath('candles-repo');
    const nowUtcMs = Date.UTC(2026, 11, 13, 12, 0, 0);
    const runtime = await bootStorage({
      dbPath,
      clock: { nowUtcMs: () => nowUtcMs },
    });

    try {
      const step15m = 15 * 60 * 1000;
      const t0 = nowUtcMs - 2 * step15m;
      const t1 = nowUtcMs - step15m;
      const expired15mOpen = nowUtcMs - 731 * 24 * 60 * 60 * 1000;
      const retained1hOpen = nowUtcMs - 800 * 24 * 60 * 60 * 1000;

      // Rejects mock providers & unclosed forming candles
      expect(() =>
        runtime.repos.candles.upsertClosedCandles('mock-seeded', 'BTCUSDT', '15m', [
          {
            openTimeUtcMs: t0,
            closeTimeUtcMs: t0 + step15m,
            open: '94000.00',
            high: '94100.00',
            low: '93950.00',
            close: '94050.00',
            volume: '12.5',
            isClosed: true,
          },
        ]),
      ).toThrow(/forbids persisting mock provider/);

      expect(() =>
        runtime.repos.candles.upsertClosedCandles('binance-public', 'BTCUSDT', '15m', [
          {
            openTimeUtcMs: t0,
            closeTimeUtcMs: t0 + step15m,
            open: '94000.00',
            high: '94100.00',
            low: '93950.00',
            close: '94050.00',
            volume: '12.5',
            isClosed: false,
          },
        ]),
      ).toThrow(/unclosed forming candle/);

      // Upsert closed candles including duplicate openTimeUtcMs update
      runtime.repos.candles.upsertClosedCandles('binance-public', 'BTCUSDT', '15m', [
        {
          openTimeUtcMs: expired15mOpen,
          closeTimeUtcMs: expired15mOpen + step15m,
          open: '60000.00',
          high: '60100.00',
          low: '59900.00',
          close: '60050.00',
          volume: '10.0',
          isClosed: true,
        },
        {
          openTimeUtcMs: t0,
          closeTimeUtcMs: t0 + step15m,
          open: '94000.00',
          high: '94100.00',
          low: '93950.00',
          close: '94050.00',
          volume: '12.5',
          isClosed: true,
        },
        {
          openTimeUtcMs: t1,
          closeTimeUtcMs: t1 + step15m,
          open: '94050.00',
          high: '94200.00',
          low: '94000.00',
          close: '94180.25',
          volume: '18.25',
          isClosed: true,
        },
      ]);

      // Upsert idempotent update on t1
      runtime.repos.candles.upsertClosedCandles('binance-public', 'BTCUSDT', '15m', [
        {
          openTimeUtcMs: t1,
          closeTimeUtcMs: t1 + step15m,
          open: '94050.00',
          high: '94250.00',
          low: '94000.00',
          close: '94220.50',
          volume: '19.75',
          isClosed: true,
        },
      ]);

      runtime.repos.candles.upsertClosedCandles('binance-public', 'BTCUSDT', '1h', [
        {
          openTimeUtcMs: retained1hOpen,
          closeTimeUtcMs: retained1hOpen + 60 * 60 * 1000,
          open: '50000.00',
          high: '50200.00',
          low: '49900.00',
          close: '50100.00',
          volume: '45.0',
          isClosed: true,
        },
      ]);

      expect(runtime.repos.candles.countCandles('binance-public', 'BTCUSDT', '15m')).toBe(3);
      expect(runtime.repos.candles.getLatestOpenTimeUtcMs('binance-public', 'BTCUSDT', '15m')).toBe(
        t1,
      );
      expect(runtime.repos.candles.getCacheSummary('binance-public')).toEqual({
        totalVerifiedCandles: 4,
        lastIngestedUtcMs: nowUtcMs,
        bySymbol: { BTCUSDT: 4 },
        readyTimeframesBySymbol: { BTCUSDT: ['15m', '1h'] },
      });

      const queried = runtime.repos.candles.queryCandles({
        provider: 'binance-public',
        symbol: 'BTCUSDT',
        tf: '15m',
        fromUtcMs: t0,
        toUtcMs: t1,
        limit: 10,
      });
      expect(queried).toHaveLength(2);
      expect(queried[1]?.high).toBe('94250.00');
      expect(queried[1]?.close).toBe('94220.50');

      // Retention pruning: deletes 15m > 730d, keeps 1h indefinitely
      const pruned = runtime.repos.candles.pruneExpired15mCandles(nowUtcMs);
      expect(pruned).toBe(1);
      expect(runtime.repos.candles.countCandles('binance-public', 'BTCUSDT', '15m')).toBe(2);
      expect(runtime.repos.candles.countCandles('binance-public', 'BTCUSDT', '1h')).toBe(1);
    } finally {
      runtime.close();
    }

    // Raw SQL check on CHECK(provider NOT IN ('mock', 'mock-seeded'))
    const rawDb = new Database(dbPath);
    try {
      expect(() => {
        rawDb
          .prepare(
            `INSERT INTO candles (
              provider, symbol, tf, open_time_utc_ms, close_time_utc_ms,
              open_scaled, high_scaled, low_scaled, close_scaled, volume, ingested_utc_ms
            ) VALUES ('mock', 'BTCUSDT', '15m', 1000, 2000, 100, 110, 90, 105, '1.0', 3000)`,
          )
          .run();
      }).toThrow(/CHECK constraint failed/);
    } finally {
      rawDb.close();
    }
  });
});
