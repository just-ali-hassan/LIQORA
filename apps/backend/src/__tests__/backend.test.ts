import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, describe, expect, it } from 'vitest';
import { StorageBootError, bootStorage, openSqliteConnection } from '@liqora/storage';
import { STARTER_WATCHLIST_SYMBOLS } from '@liqora/market-data';
import { createBackendApp } from '../app.js';
import { loadBackendConfig } from '../config.js';

const TEMP_DIRS: string[] = [];

function createTestDbPath(name: string): string {
  const dir = path.resolve(process.cwd(), '.tmp', 'test-backend');
  fs.mkdirSync(dir, { recursive: true });
  TEMP_DIRS.push(dir);
  return path.join(dir, `${name}-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
}

afterAll(() => {
  for (const dir of TEMP_DIRS) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('apps/backend Phase 1B core, security, safety & REST routes', () => {
  const fixedNowUtcMs = Date.UTC(2026, 11, 11, 18, 0, 0);

  it('defaults config strictly to 127.0.0.1:8787 and LIVE_TRADING_ENABLED=false', () => {
    const cfg = loadBackendConfig({ env: {}, checkGitHygiene: false });
    expect(cfg.host).toBe('127.0.0.1');
    expect(cfg.port).toBe(8787);
    expect(cfg.liveTradingEnabled).toBe(false);
    expect(cfg.mockScenario).toBe('normal');

    expect(() =>
      loadBackendConfig({
        env: { LIQORA_HOST: '0.0.0.0', LAN_MODE_ENABLED: 'false' },
        checkGitHygiene: false,
      }),
    ).toThrow(/Non-loopback/i);

    expect(() =>
      loadBackendConfig({
        env: { ALLOW_INSECURE_LAN_HTTP: 'true', LIVE_TRADING_ENABLED: 'true' },
        checkGitHygiene: false,
      }),
    ).toThrow(/LIVE_TRADING_ENABLED/i);
  });

  it('echoes X-Request-Id (req_<ULID>), sets security headers, and enforces Host/Origin guard', async () => {
    const handle = await createBackendApp({
      dbPath: ':memory:',
      clock: { nowUtcMs: () => fixedNowUtcMs },
      configOverrides: { nodeEnv: 'test', host: '127.0.0.1', port: 8787 },
    });

    try {
      const okRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/system/status',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(okRes.statusCode).toBe(200);
      expect(okRes.headers['x-request-id']).toMatch(/^req_[0-9A-HJKMNP-TV-Z]{26}$/);
      expect(okRes.headers['cache-control']).toBe('no-store');
      expect(okRes.headers['x-content-type-options']).toBe('nosniff');
      expect(okRes.headers['referrer-policy']).toBe('no-referrer');
      expect(okRes.headers['content-security-policy']).toContain("default-src 'self'");

      // DNS-rebinding Host rejection
      const badHostRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/system/status',
        headers: { host: 'evil.attacker.example:8787' },
      });
      expect(badHostRes.statusCode).toBe(403);
      expect(badHostRes.headers['x-request-id']).toMatch(/^req_[0-9A-HJKMNP-TV-Z]{26}$/);

      // CSRF / cross-origin mutation rejection
      const badOriginRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/safety/emergency-stop',
        headers: {
          host: '127.0.0.1:8787',
          origin: 'https://evil.attacker.example',
        },
        payload: {},
      });
      expect(badOriginRes.statusCode).toBe(403);

      // Cross-site Sec-Fetch-Site rejection
      const badFetchSiteRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/safety/emergency-stop',
        headers: {
          host: '127.0.0.1:8787',
          'sec-fetch-site': 'cross-site',
        },
        payload: {},
      });
      expect(badFetchSiteRes.statusCode).toBe(403);
    } finally {
      await handle.close();
    }
  });

  it('redacts sensitive secrets from Pino JSON logs', async () => {
    const chunks: string[] = [];
    const logStream = new PassThrough();
    logStream.on('data', (chunk: Buffer) => {
      chunks.push(chunk.toString('utf8'));
    });

    const handle = await createBackendApp({
      dbPath: ':memory:',
      clock: { nowUtcMs: () => fixedNowUtcMs },
      configOverrides: { nodeEnv: 'production', host: '127.0.0.1', port: 8787 },
      loggerDestination: logStream,
    });

    try {
      handle.app.log.info(
        {
          apiKey: 'secret-api-key-value',
          token: 'secret-token-value',
          req: { headers: { authorization: 'Bearer super-secret', cookie: 'sid=secret-cookie' } },
        },
        'redaction test',
      );
      await handle.app.inject({
        method: 'GET',
        url: '/api/v1/system/health',
        headers: {
          host: '127.0.0.1:8787',
          authorization: 'Bearer another-secret',
          cookie: 'liqora_sid=abc',
        },
      });
    } finally {
      await handle.close();
    }

    const output = chunks.join('');
    expect(output).not.toContain('secret-api-key-value');
    expect(output).not.toContain('secret-token-value');
    expect(output).not.toContain('super-secret');
    expect(output).not.toContain('secret-cookie');
    expect(output).not.toContain('another-secret');
    expect(output).not.toContain('liqora_sid=abc');
    expect(output).toContain('[REDACTED]');
  });

  it('serves /api/v1/system/status, /system/health, /watchlist, /market/candles, and /snapshots/market with mock provenance and no-store', async () => {
    const handle = await createBackendApp({
      dbPath: ':memory:',
      clock: { nowUtcMs: () => fixedNowUtcMs },
      configOverrides: { nodeEnv: 'test', host: '127.0.0.1', port: 8787 },
    });

    try {
      const statusRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/system/status',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(statusRes.statusCode).toBe(200);
      expect(statusRes.headers['cache-control']).toBe('no-store');
      const statusBody = statusRes.json() as {
        ok: boolean;
        data: {
          mode: string;
          liveTradingEnabled: boolean;
          autoTradingGate: boolean;
          feeds: Record<string, { source: string; isMock: boolean; feedState: string }>;
        };
      };
      expect(statusBody.ok).toBe(true);
      expect(statusBody.data.mode).toBe('SIGNAL');
      expect(statusBody.data.liveTradingEnabled).toBe(false);
      expect(statusBody.data.autoTradingGate).toBe(false);
      expect(statusBody.data.feeds['BTCUSDT']?.source).toBe('mock-seeded');
      expect(statusBody.data.feeds['BTCUSDT']?.isMock).toBe(true);

      const healthRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/system/health',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(healthRes.statusCode).toBe(200);
      expect(healthRes.headers['cache-control']).toBe('no-store');
      const healthBody = healthRes.json() as {
        ok: boolean;
        data: { sqliteQuickCheck: string; auditChainValid: boolean; status: string };
      };
      expect(healthBody.data.sqliteQuickCheck).toBe('ok');
      expect(healthBody.data.auditChainValid).toBe(true);
      expect(healthBody.data.status).toBe('OK');

      const watchlistRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/watchlist',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(watchlistRes.statusCode).toBe(200);
      const watchlistBody = watchlistRes.json() as {
        ok: boolean;
        data: Array<{ symbol: string; provenance: { isMock: boolean; source: string } }>;
      };
      expect(watchlistBody.data.map((item) => item.symbol)).toEqual([...STARTER_WATCHLIST_SYMBOLS]);
      expect(
        watchlistBody.data.every(
          (item) => item.provenance.isMock && item.provenance.source === 'mock-seeded',
        ),
      ).toBe(true);

      const candlesRes = await handle.app.inject({
        method: 'GET',
        url: `/api/v1/market/candles?symbol=BTCUSDT&tf=1h&fromUtcMs=${fixedNowUtcMs - 48 * 3600_000}&toUtcMs=${fixedNowUtcMs}`,
        headers: { host: '127.0.0.1:8787' },
      });
      expect(candlesRes.statusCode).toBe(200);
      const candlesBody = candlesRes.json() as {
        ok: boolean;
        data: {
          symbol: string;
          tf: string;
          provenance: { isMock: boolean; source: string };
          candles: Array<{ open: string; high: string; low: string; close: string }>;
        };
      };
      expect(candlesBody.data.symbol).toBe('BTCUSDT');
      expect(candlesBody.data.tf).toBe('1h');
      expect(candlesBody.data.provenance.isMock).toBe(true);
      expect(candlesBody.data.provenance.source).toBe('mock-seeded');
      expect(candlesBody.data.candles.length).toBeGreaterThan(0);

      const snapshotRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/snapshots/market?symbol=BTCUSDT&tf=15m',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(snapshotRes.statusCode).toBe(200);
      expect(snapshotRes.headers['cache-control']).toBe('no-store');
      const snapshotBody = snapshotRes.json() as {
        ok: boolean;
        data: {
          snapshotVersion: number;
          seq: number;
          candles: unknown[];
          overlays: Array<{ isPlaceholder: boolean }>;
        };
      };
      expect(snapshotBody.data.snapshotVersion).toBeGreaterThanOrEqual(1);
      expect(snapshotBody.data.candles.length).toBeGreaterThan(0);
      expect(Array.isArray(snapshotBody.data.overlays)).toBe(true);
      expect(snapshotBody.data.overlays.every((o) => o.isPlaceholder === false)).toBe(true);
    } finally {
      await handle.close();
    }
  });

  it('persists Emergency Stop engage/disarm in risk_state + audit_events across backend restart and requires exact DISARM phrase', async () => {
    const dbPath = createTestDbPath('estop-restart');
    let nowUtcMs = fixedNowUtcMs;

    const firstHandle = await createBackendApp({
      dbPath,
      clock: { nowUtcMs: () => nowUtcMs },
      configOverrides: { nodeEnv: 'test', host: '127.0.0.1', port: 8787 },
    });

    try {
      const engageRes = await firstHandle.app.inject({
        method: 'POST',
        url: '/api/v1/safety/emergency-stop',
        headers: { host: '127.0.0.1:8787' },
        payload: { reason: 'QA E-Stop engage test' },
      });
      expect(engageRes.statusCode).toBe(200);
      expect(engageRes.headers['cache-control']).toBe('no-store');
      const engageJson = engageRes.json() as {
        ok: boolean;
        data: { paper: { emergencyStopEngaged: boolean }; live: { emergencyStopEngaged: boolean } };
      };
      expect(engageJson.data.paper.emergencyStopEngaged).toBe(true);
      expect(engageJson.data.live.emergencyStopEngaged).toBe(true);
    } finally {
      await firstHandle.close();
    }

    nowUtcMs += 5_000;
    const secondHandle = await createBackendApp({
      dbPath,
      clock: { nowUtcMs: () => nowUtcMs },
      configOverrides: { nodeEnv: 'test', host: '127.0.0.1', port: 8787 },
    });

    try {
      const stateRes = await secondHandle.app.inject({
        method: 'GET',
        url: '/api/v1/safety/state',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(stateRes.statusCode).toBe(200);
      expect(stateRes.headers['cache-control']).toBe('no-store');
      const stateJson = stateRes.json() as {
        ok: boolean;
        data: { paper: { emergencyStopEngaged: boolean }; live: { emergencyStopEngaged: boolean } };
      };
      expect(stateJson.data.paper.emergencyStopEngaged).toBe(true);
      expect(stateJson.data.live.emergencyStopEngaged).toBe(true);

      // Missing or wrong confirmationPhrase must return 400 CONFIRMATION_REQUIRED
      const wrongPhraseRes = await secondHandle.app.inject({
        method: 'POST',
        url: '/api/v1/safety/emergency-stop/disarm',
        headers: { host: '127.0.0.1:8787' },
        payload: { confirmationPhrase: 'disarm', reason: 'Attempt wrong case' },
      });
      expect(wrongPhraseRes.statusCode).toBe(400);
      expect((wrongPhraseRes.json() as { error: { code: string } }).error.code).toBe(
        'CONFIRMATION_REQUIRED',
      );

      const missingPhraseRes = await secondHandle.app.inject({
        method: 'POST',
        url: '/api/v1/safety/emergency-stop/disarm',
        headers: { host: '127.0.0.1:8787' },
        payload: { reason: 'Missing phrase' },
      });
      expect(missingPhraseRes.statusCode).toBe(400);
      expect((missingPhraseRes.json() as { error: { code: string } }).error.code).toBe(
        'CONFIRMATION_REQUIRED',
      );

      // Exact DISARM disarms cleanly and records EmergencyStopReleased
      const disarmRes = await secondHandle.app.inject({
        method: 'POST',
        url: '/api/v1/safety/emergency-stop/disarm',
        headers: { host: '127.0.0.1:8787' },
        payload: { confirmationPhrase: 'DISARM', reason: 'Verified system recovery' },
      });
      expect(disarmRes.statusCode).toBe(200);
      const disarmJson = disarmRes.json() as {
        ok: boolean;
        data: { paper: { emergencyStopEngaged: boolean }; live: { emergencyStopEngaged: boolean } };
      };
      expect(disarmJson.data.paper.emergencyStopEngaged).toBe(false);
      expect(disarmJson.data.live.emergencyStopEngaged).toBe(false);

      const auditRes = await secondHandle.app.inject({
        method: 'GET',
        url: '/api/v1/audit?limit=10',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(auditRes.statusCode).toBe(200);
      const auditJson = auditRes.json() as {
        ok: boolean;
        data: { items: Array<{ eventType: string }> };
      };
      const eventTypes = auditJson.data.items.map((item) => item.eventType);
      expect(eventTypes).toContain('EmergencyStopEngaged');
      expect(eventTypes).toContain('EmergencyStopReleased');

      const verifyRes = await secondHandle.app.inject({
        method: 'POST',
        url: '/api/v1/audit/verify',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(verifyRes.statusCode).toBe(200);
      expect((verifyRes.json() as { data: { valid: boolean } }).data.valid).toBe(true);
    } finally {
      await secondHandle.close();
    }
  });

  it('hard-locks all /api/v1/live/* and /api/v1/approvals/* routes with 403 LIVE_LOCKED and Cache-Control: no-store', async () => {
    const handle = await createBackendApp({
      dbPath: ':memory:',
      clock: { nowUtcMs: () => fixedNowUtcMs },
      configOverrides: { nodeEnv: 'test', host: '127.0.0.1', port: 8787 },
    });

    try {
      const routes = [
        { method: 'GET' as const, url: '/api/v1/live/account' },
        { method: 'GET' as const, url: '/api/v1/live/orders' },
        { method: 'POST' as const, url: '/api/v1/live/emergency-close' },
        { method: 'GET' as const, url: '/api/v1/approvals' },
        { method: 'POST' as const, url: '/api/v1/approvals/app_1/approve' },
      ];

      for (const route of routes) {
        const res = await handle.app.inject({
          method: route.method,
          url: route.url,
          headers: { host: '127.0.0.1:8787' },
          ...(route.method === 'POST' ? { payload: {} } : {}),
        });
        expect(res.statusCode).toBe(403);
        expect(res.headers['cache-control']).toBe('no-store');
        const body = res.json() as { ok: boolean; error: { code: string; requestId: string } };
        expect(body.ok).toBe(false);
        expect(body.error.code).toBe('LIVE_LOCKED');
        expect(body.error.requestId).toMatch(/^req_/);
      }
    } finally {
      await handle.close();
    }
  });

  it('fails closed at backend boot if SQLite audit hash chain is tampered', async () => {
    const dbPath = createTestDbPath('tamper-boot');
    const seeded = await bootStorage({
      dbPath,
      clock: { nowUtcMs: () => fixedNowUtcMs },
    });
    seeded.repos.audit.append({
      eventType: 'ModeChanged',
      occurredUtcMs: fixedNowUtcMs + 1000,
      source: 'test',
      payload: { step: 1 },
    });
    seeded.close();

    const raw = openSqliteConnection(dbPath);
    try {
      raw.sqlite.exec('DROP TRIGGER trg_audit_events_no_update;');
      raw.sqlite
        .prepare('UPDATE audit_events SET payload_json = \'{"step":999}\' WHERE seq = 1')
        .run();
    } finally {
      raw.sqlite.close();
    }

    await expect(
      createBackendApp({
        dbPath,
        clock: { nowUtcMs: () => fixedNowUtcMs },
        configOverrides: { nodeEnv: 'test', host: '127.0.0.1', port: 8787 },
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof StorageBootError && err.code === 'STORAGE_CRITICAL',
    );
  });

  it('mounts /api/docs only when NODE_ENV !== production and !LAN_MODE_ENABLED', async () => {
    const devHandle = await createBackendApp({
      dbPath: ':memory:',
      clock: { nowUtcMs: () => fixedNowUtcMs },
      configOverrides: {
        nodeEnv: 'development',
        host: '127.0.0.1',
        port: 8787,
        lanModeEnabled: false,
      },
    });
    try {
      const docsRes = await devHandle.app.inject({
        method: 'GET',
        url: '/api/docs/json',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(docsRes.statusCode).toBe(200);
    } finally {
      await devHandle.close();
    }

    const prodHandle = await createBackendApp({
      dbPath: ':memory:',
      clock: { nowUtcMs: () => fixedNowUtcMs },
      configOverrides: {
        nodeEnv: 'production',
        host: '127.0.0.1',
        port: 8787,
        lanModeEnabled: false,
      },
    });
    try {
      const docsRes = await prodHandle.app.inject({
        method: 'GET',
        url: '/api/docs/json',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(docsRes.statusCode).toBe(404);
    } finally {
      await prodHandle.close();
    }
  });

  it('serves typed settings without raw secrets and propagates MOCK_SCENARIO modes', async () => {
    const staleHandle = await createBackendApp({
      dbPath: ':memory:',
      clock: { nowUtcMs: () => fixedNowUtcMs },
      scenario: 'stale_dropout',
      configOverrides: { nodeEnv: 'test', host: '127.0.0.1', port: 8787 },
    });

    try {
      const statusRes = await staleHandle.app.inject({
        method: 'GET',
        url: '/api/v1/system/status',
        headers: { host: '127.0.0.1:8787' },
      });
      const statusJson = statusRes.json() as {
        data: { watchdog: { status: string }; feeds: Record<string, { feedState: string }> };
      };
      expect(statusJson.data.watchdog.status).toBe('DEGRADED');
      expect(statusJson.data.feeds['BTCUSDT']?.feedState).toBe('STALE');

      const settingsRes = await staleHandle.app.inject({
        method: 'GET',
        url: '/api/v1/settings',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(settingsRes.statusCode).toBe(200);
      expect(settingsRes.headers['cache-control']).toBe('no-store');
      const settingsJson = settingsRes.json() as {
        data: {
          settings: { ui: { timezone: string } };
          providers: { gemini: { configured: boolean } };
        };
      };
      expect(settingsJson.data.settings.ui.timezone).toBe('America/New_York');
      expect(typeof settingsJson.data.providers.gemini.configured).toBe('boolean');

      const putSettingRes = await staleHandle.app.inject({
        method: 'PUT',
        url: '/api/v1/settings/ui',
        headers: { host: '127.0.0.1:8787' },
        payload: {
          theme: 'light',
          colorBlindMode: false,
          timezone: 'Asia/Karachi',
          privacyMask: true,
          zenModeDefault: false,
        },
      });
      expect(putSettingRes.statusCode).toBe(200);
      expect(putSettingRes.headers['cache-control']).toBe('no-store');
    } finally {
      await staleHandle.close();
    }

    const closedHandle = await createBackendApp({
      dbPath: ':memory:',
      clock: { nowUtcMs: () => fixedNowUtcMs },
      scenario: 'market_closed',
      configOverrides: { nodeEnv: 'test', host: '127.0.0.1', port: 8787 },
    });

    try {
      const closedStatus = await closedHandle.app.inject({
        method: 'GET',
        url: '/api/v1/system/status',
        headers: { host: '127.0.0.1:8787' },
      });
      const closedJson = closedStatus.json() as {
        data: { feeds: Record<string, { feedState: string }> };
      };
      expect(closedJson.data.feeds['XAUUSD']?.feedState).toBe('MARKET_CLOSED');
      expect(closedJson.data.feeds['EURUSD']?.feedState).toBe('MARKET_CLOSED');
      expect(closedJson.data.feeds['NAS100']?.feedState).toBe('MARKET_CLOSED');
      expect(closedJson.data.feeds['BTCUSDT']?.feedState).toBe('HEALTHY');
    } finally {
      await closedHandle.close();
    }
  });

  it('returns full candle history from /api/v1/snapshots/market even after emitMockTick seeds a single forming bar', async () => {
    const handle = await createBackendApp({
      dbPath: ':memory:',
      clock: { nowUtcMs: () => fixedNowUtcMs },
      configOverrides: { nodeEnv: 'test', host: '127.0.0.1', port: 8787 },
    });

    try {
      await handle.emitMockTick();

      const snapshotRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/snapshots/market?symbol=NAS100&tf=1D',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(snapshotRes.statusCode).toBe(200);
      const snapshotBody = snapshotRes.json() as {
        data: { candles: unknown[] };
      };
      expect(snapshotBody.data.candles.length).toBeGreaterThan(2);
    } finally {
      await handle.close();
    }
  });
});
