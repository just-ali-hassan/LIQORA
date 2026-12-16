import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import {
  FEATURE_FLAGS,
  SystemIntegrityResponseSchema,
  TriggerBackupResponseSchema,
} from '@liqora/contracts';
import { createBackendApp, hashPinScrypt, loadBackendConfig } from '../index.js';

const TEMP_DIRS: string[] = [];

function createTestDir(name: string): string {
  const dir = path.resolve(
    process.cwd(),
    '.tmp',
    'test-vps-security',
    `${name}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  fs.mkdirSync(dir, { recursive: true });
  TEMP_DIRS.push(dir);
  return dir;
}

function extractSessionCookie(setCookieHeader: string | string[] | undefined): string {
  const raw = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  if (!raw) {
    throw new Error('Expected Set-Cookie header');
  }
  const pair = raw.split(';')[0];
  if (!pair) {
    throw new Error('Malformed Set-Cookie header');
  }
  return pair;
}

function extractSessionToken(setCookieHeader: string | string[] | undefined): string {
  const pair = extractSessionCookie(setCookieHeader);
  const idx = pair.indexOf('=');
  return idx >= 0 ? pair.slice(idx + 1) : '';
}

afterAll(() => {
  for (const dir of TEMP_DIRS) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('apps/backend Phase 10A VPS Security Hardening, Auth & Ops', () => {
  const fixedNowUtcMs = Date.UTC(2026, 11, 16, 16, 0, 0);

  it('keeps LIVE_TRADING_ENABLED=false and enables FEATURE_FLAGS.MOBILE_VPS_HARDENING.enabled=true', () => {
    const cfg = loadBackendConfig({ env: {}, checkGitHygiene: false });
    expect(cfg.liveTradingEnabled).toBe(false);
    expect(FEATURE_FLAGS.MOBILE_VPS_HARDENING.enabled).toBe(true);
  });

  it('fails closed at boot for non-loopback or LAN/VPS modes lacking auth or TLS config', async () => {
    const validPinHash = hashPinScrypt('liqora-vps-passphrase');

    // 1. Non-loopback bind without PIN
    expect(() =>
      loadBackendConfig({
        env: { LIQORA_HOST: '0.0.0.0', TRUST_PROXY_TLS: 'true' },
        checkGitHygiene: false,
      }),
    ).toThrow(/LIQORA_PIN_HASH/);

    // 2. Non-loopback bind with PIN but neither TRUST_PROXY_TLS nor ALLOW_INSECURE_LAN_HTTP
    expect(() =>
      loadBackendConfig({
        env: { LIQORA_HOST: '0.0.0.0', LIQORA_PIN_HASH: validPinHash },
        checkGitHygiene: false,
      }),
    ).toThrow(/TRUST_PROXY_TLS/);

    // 3. LAN_MODE_ENABLED=true without PIN
    expect(() =>
      loadBackendConfig({
        env: { LAN_MODE_ENABLED: 'true', TRUST_PROXY_TLS: 'true' },
        checkGitHygiene: false,
      }),
    ).toThrow(/LIQORA_PIN_HASH/);

    // 4. Non-loopback bind succeeds when PIN + TRUST_PROXY_TLS + explicit origin/hosts are configured
    const vpsCfg = loadBackendConfig({
      env: {
        LIQORA_HOST: '0.0.0.0',
        LAN_MODE_ENABLED: 'true',
        TRUST_PROXY_TLS: 'true',
        LIQORA_PIN_HASH: validPinHash,
        ALLOWED_HOSTS: 'liqora.example.ts.net',
        PUBLIC_ORIGIN: 'https://liqora.example.ts.net',
      },
      checkGitHygiene: false,
    });
    expect(vpsCfg.host).toBe('0.0.0.0');
    expect(vpsCfg.lanModeEnabled).toBe(true);
    expect(vpsCfg.trustProxyTls).toBe(true);
    expect(vpsCfg.pinConfigured).toBe(true);

    // 5. createBackendApp refuses remote/LAN auth mode if pinHash is omitted
    await expect(
      createBackendApp({
        dbPath: ':memory:',
        clock: { nowUtcMs: () => fixedNowUtcMs },
        configOverrides: {
          nodeEnv: 'test',
          host: '127.0.0.1',
          port: 8787,
          lanModeEnabled: true,
          trustProxyTls: true,
          pinConfigured: true,
        },
      }),
    ).rejects.toThrow(/LIQORA_PIN_HASH/);
  });

  it('enforces owner auth (cookie + bearer), security headers, Origin/proxy checks, brute-force lockout, and /ws 401 rejection', async () => {
    const nowUtcMs = fixedNowUtcMs;
    const ownerPassphrase = 'correct-horse-liqora-vps';
    const pinHash = hashPinScrypt(ownerPassphrase);

    const logChunks: string[] = [];
    const logStream = new PassThrough();
    logStream.on('data', (chunk: Buffer) => {
      logChunks.push(chunk.toString('utf8'));
    });

    const handle = await createBackendApp({
      dbPath: ':memory:',
      clock: { nowUtcMs: () => nowUtcMs },
      pinHash,
      loggerDestination: logStream,
      configOverrides: {
        nodeEnv: 'production',
        host: '127.0.0.1',
        port: 0,
        lanModeEnabled: true,
        trustProxyTls: true,
        allowedHosts: ['127.0.0.1', 'liqora.tailnet.ts.net'],
        allowedOrigins: ['https://liqora.tailnet.ts.net'],
      },
    });

    const addressInfo = await handle.app.listen({ host: '127.0.0.1', port: 0 });
    const port = Number(new URL(addressInfo).port);
    const dynamicHost = `127.0.0.1:${port}`;
    const dynamicOrigin = `http://127.0.0.1:${port}`;

    try {
      // Allow dynamic bound port host/origin for live WS connection test
      (handle.config.allowedHosts as string[]).push(dynamicHost);
      (handle.config.allowedOrigins as string[]).push(dynamicOrigin);

      // 1. Unauthenticated REST endpoints fail with 401 + security headers
      const unauthStatus = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/system/status',
        headers: { host: 'liqora.tailnet.ts.net', 'x-forwarded-proto': 'https' },
      });
      expect(unauthStatus.statusCode).toBe(401);
      expect(unauthStatus.headers['x-frame-options']).toBe('DENY');
      expect(unauthStatus.headers['x-content-type-options']).toBe('nosniff');
      expect(unauthStatus.headers['referrer-policy']).toBe('no-referrer');
      expect(unauthStatus.headers['strict-transport-security']).toBe(
        'max-age=31536000; includeSubDomains',
      );
      expect(unauthStatus.headers['cache-control']).toBe('no-store');

      // 2. Session bootstrap check is readable unauthenticated
      const sessionBefore = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/auth/session',
        headers: { host: 'liqora.tailnet.ts.net', 'x-forwarded-proto': 'https' },
      });
      expect(sessionBefore.statusCode).toBe(200);
      expect(
        (sessionBefore.json() as { data: { authenticated: boolean; authRequired: boolean } }).data,
      ).toEqual(expect.objectContaining({ authenticated: false, authRequired: true }));

      // 3. Rejects invalid origin & insecure forwarded proto
      const badOriginRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/auth/session',
        headers: {
          host: 'liqora.tailnet.ts.net',
          origin: 'https://attacker.example',
          'x-forwarded-proto': 'https',
        },
      });
      expect(badOriginRes.statusCode).toBe(403);

      const badProtoRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/auth/session',
        headers: {
          host: 'liqora.tailnet.ts.net',
          'x-forwarded-proto': 'http',
        },
      });
      expect(badProtoRes.statusCode).toBe(403);

      // 4. Unauthenticated /ws upgrade is rejected with 401
      await expect(
        new Promise<void>((resolve, reject) => {
          const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
            origin: dynamicOrigin,
          });
          ws.on('open', () => {
            ws.close();
            reject(new Error('Unauthenticated WS unexpectedly opened'));
          });
          ws.on('unexpected-response', (_req, res) => {
            expect(res.statusCode).toBe(401);
            resolve();
          });
          ws.on('error', () => {
            // Ignored when unexpected-response resolves
          });
        }),
      ).resolves.toBeUndefined();

      // 5. Valid login issues HttpOnly; SameSite=Strict; Secure cookie
      const loginRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/auth/pin',
        headers: {
          host: 'liqora.tailnet.ts.net',
          origin: 'https://liqora.tailnet.ts.net',
          'x-forwarded-proto': 'https',
        },
        payload: { passphrase: ownerPassphrase },
      });
      expect(loginRes.statusCode).toBe(200);
      const setCookieRaw = String(loginRes.headers['set-cookie']);
      expect(setCookieRaw).toContain('HttpOnly');
      expect(setCookieRaw).toContain('SameSite=Strict');
      expect(setCookieRaw).toContain('Secure');

      const cookiePair = extractSessionCookie(loginRes.headers['set-cookie']);
      const bearerToken = extractSessionToken(loginRes.headers['set-cookie']);

      // 6. Cookie-authenticated REST + LIVE_LOCKED invariant preserved
      const authStatus = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/system/status',
        headers: {
          host: 'liqora.tailnet.ts.net',
          'x-forwarded-proto': 'https',
          cookie: cookiePair,
        },
      });
      expect(authStatus.statusCode).toBe(200);

      const liveLockedRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/live/account',
        headers: {
          host: 'liqora.tailnet.ts.net',
          'x-forwarded-proto': 'https',
          authorization: `Bearer ${bearerToken}`,
        },
      });
      expect(liveLockedRes.statusCode).toBe(403);
      expect((liveLockedRes.json() as { error: { code: string } }).error.code).toBe('LIVE_LOCKED');

      // 7. Authenticated /ws upgrade succeeds
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
          origin: dynamicOrigin,
          headers: {
            cookie: cookiePair,
          },
        });
        ws.on('open', () => {
          expect(handle.wsHub.clientCount).toBe(1);
          ws.close();
          resolve();
        });
        ws.on('error', reject);
      });

      // 8. Revoke all sessions invalidates active token immediately
      const revokeAllRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/auth/revoke-all',
        headers: {
          host: 'liqora.tailnet.ts.net',
          origin: 'https://liqora.tailnet.ts.net',
          'x-forwarded-proto': 'https',
          cookie: cookiePair,
        },
      });
      expect(revokeAllRes.statusCode).toBe(200);
      expect((revokeAllRes.json() as { data: { revokedCount: number } }).data.revokedCount).toBe(1);

      const postRevokeRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/system/status',
        headers: {
          host: 'liqora.tailnet.ts.net',
          'x-forwarded-proto': 'https',
          authorization: `Bearer ${bearerToken}`,
        },
      });
      expect(postRevokeRes.statusCode).toBe(401);

      // 9. Brute-force lockout after 5 wrong attempts -> 429 RATE_LIMITED
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const badPinRes = await handle.app.inject({
          method: 'POST',
          url: '/api/v1/auth/pin',
          headers: {
            host: 'liqora.tailnet.ts.net',
            origin: 'https://liqora.tailnet.ts.net',
            'x-forwarded-proto': 'https',
          },
          payload: { pin: 'wrong-pin-attempt' },
        });
        expect(badPinRes.statusCode).toBe(401);
      }

      const fifthFailRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/auth/pin',
        headers: {
          host: 'liqora.tailnet.ts.net',
          origin: 'https://liqora.tailnet.ts.net',
          'x-forwarded-proto': 'https',
        },
        payload: { pin: 'wrong-pin-attempt' },
      });
      expect(fifthFailRes.statusCode).toBe(429);
      expect(Number(fifthFailRes.headers['retry-after'])).toBeGreaterThan(0);

      // Even valid passphrase is locked out until 15m window elapses
      const lockedOutValidRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/auth/pin',
        headers: {
          host: 'liqora.tailnet.ts.net',
          origin: 'https://liqora.tailnet.ts.net',
          'x-forwarded-proto': 'https',
        },
        payload: { passphrase: ownerPassphrase },
      });
      expect(lockedOutValidRes.statusCode).toBe(429);

      // Verify secret hygiene in logs
      const logOutput = logChunks.join('');
      expect(logOutput).not.toContain(ownerPassphrase);
      expect(logOutput).not.toContain(pinHash);
      expect(logOutput).not.toContain(bearerToken);
    } finally {
      await handle.close();
    }
  });

  it('serves /api/v1/system/integrity, triggers rate-limited verified backups, and shuts down cleanly', async () => {
    const workDir = createTestDir('ops-backups');
    const dbPath = path.join(workDir, 'liqora.db');
    const backupDir = path.join(workDir, 'backups');
    let nowUtcMs = fixedNowUtcMs;

    const handle = await createBackendApp({
      dbPath,
      backupDir,
      clock: { nowUtcMs: () => nowUtcMs },
      enableMockTicker: true,
      mockTickIntervalMs: 5_000,
      configOverrides: { nodeEnv: 'test', host: '127.0.0.1', port: 0 },
    });

    const addressInfo = await handle.app.listen({ host: '127.0.0.1', port: 0 });
    const port = Number(new URL(addressInfo).port);
    const dynamicHost = `127.0.0.1:${port}`;
    const dynamicOrigin = `http://127.0.0.1:${port}`;
    (handle.config.allowedHosts as string[]).push(dynamicHost);
    (handle.config.allowedOrigins as string[]).push(dynamicOrigin);

    const wsClient = await new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: dynamicOrigin });
      ws.on('open', () => resolve(ws));
      ws.on('error', reject);
    });

    const wsClosedPromise = new Promise<number>((resolve) => {
      wsClient.on('close', (code) => resolve(code));
    });

    try {
      const integrityBefore = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/system/integrity',
        headers: { host: dynamicHost },
      });
      expect(integrityBefore.statusCode).toBe(200);
      expect(integrityBefore.headers['cache-control']).toBe('no-store');
      const parsedIntegrity = SystemIntegrityResponseSchema.parse(
        (integrityBefore.json() as { data: unknown }).data,
      );
      expect(parsedIntegrity.status).toBe('OK');
      expect(parsedIntegrity.sqliteQuickCheck).toBe('ok');
      expect(parsedIntegrity.auditVerification.valid).toBe(true);
      expect(parsedIntegrity.backupSummary.backupRootConfigured).toBe(true);

      const triggerRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/system/backups',
        headers: { host: dynamicHost, origin: dynamicOrigin },
        payload: { kind: 'manual' },
      });
      expect(triggerRes.statusCode).toBe(201);
      expect(triggerRes.headers['cache-control']).toBe('no-store');
      const backupBody = TriggerBackupResponseSchema.parse(
        (triggerRes.json() as { data: unknown }).data,
      );
      expect(backupBody.verification.valid).toBe(true);
      expect(backupBody.verification.integrityCheck).toBe('ok');

      const listRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/system/backups',
        headers: { host: dynamicHost },
      });
      expect(listRes.statusCode).toBe(200);
      const listJson = listRes.json() as {
        data: { backups: Array<{ backupId: string }>; retentionLimit: number };
      };
      expect(listJson.data.backups.map((b) => b.backupId)).toContain(backupBody.backup.backupId);

      // Rate limiter enforces 429 after 10 backup triggers in 1 minute
      for (let i = 0; i < 9; i += 1) {
        nowUtcMs += 100;
        const okRes = await handle.app.inject({
          method: 'POST',
          url: '/api/v1/system/backups',
          headers: { host: dynamicHost, origin: dynamicOrigin },
          payload: { kind: 'manual', retentionLimit: 14 },
        });
        expect(okRes.statusCode).toBe(201);
      }

      const throttledRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/system/backups',
        headers: { host: dynamicHost, origin: dynamicOrigin },
        payload: { kind: 'manual' },
      });
      expect(throttledRes.statusCode).toBe(429);
      expect(Number(throttledRes.headers['retry-after'])).toBeGreaterThan(0);

      // Graceful shutdown closes /ws cleanly and checkpoints WAL
      await handle.close();
      const closeCode = await wsClosedPromise;
      expect(closeCode).toBe(1001);
      expect(handle.wsHub.clientCount).toBe(0);
    } finally {
      await handle.close();
    }
  });
});
