import crypto from 'node:crypto';
import type { AuditRepo } from '@liqora/storage';
import type { Clock } from '@liqora/contracts';

export const SESSION_COOKIE_NAME = 'liqora_session';
export const SESSION_IDLE_TTL_MS = 12 * 60 * 60 * 1000; // 12h
export const SESSION_MAX_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7d
export const AUTH_MAX_FAILURES = 5;
export const AUTH_FAILURE_WINDOW_MS = 5 * 60 * 1000; // 5m
export const AUTH_LOCKOUT_DURATION_MS = 15 * 60 * 1000; // 15m

const DEFAULT_SCRYPT_N = 16384;
const DEFAULT_SCRYPT_R = 8;
const DEFAULT_SCRYPT_P = 1;
const DEFAULT_KEYLEN = 32;

const DUMMY_SALT = Buffer.from('00112233445566778899aabbccddeeff', 'hex');
const DUMMY_HASH = crypto.scryptSync('liqora-dummy-pin', DUMMY_SALT, DEFAULT_KEYLEN, {
  N: DEFAULT_SCRYPT_N,
  r: DEFAULT_SCRYPT_R,
  p: DEFAULT_SCRYPT_P,
});

export interface ServerSessionRecord {
  readonly sessionId: string;
  readonly tokenHashHex: string;
  readonly tokenHashBuf: Buffer;
  readonly createdUtcMs: number;
  lastSeenUtcMs: number;
  idleExpiresUtcMs: number;
  readonly expiresUtcMs: number;
  readonly userAgent: string | null;
  readonly clientIp: string;
}

export interface AuthenticatedSessionView {
  readonly sessionId: string;
  readonly createdUtcMs: number;
  readonly lastSeenUtcMs: number;
  readonly expiresUtcMs: number;
}

export interface AuthServiceOptions {
  readonly clock: Clock;
  readonly authRequired: boolean;
  readonly pinHash?: string | undefined;
  readonly auditRepo: AuditRepo;
  readonly trustProxyTls: boolean;
  readonly allowInsecureLanHttp: boolean;
}

export type LoginAttemptResult =
  | { readonly status: 'OK'; readonly token: string; readonly session: AuthenticatedSessionView }
  | { readonly status: 'INVALID' }
  | { readonly status: 'LOCKED'; readonly retryAfterSec: number };

/**
 * Generates a salted Node `crypto.scrypt` PHC-formatted hash for `LIQORA_PIN_HASH`.
 */
export function hashPinScrypt(pin: string): string {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(pin, salt, DEFAULT_KEYLEN, {
    N: DEFAULT_SCRYPT_N,
    r: DEFAULT_SCRYPT_R,
    p: DEFAULT_SCRYPT_P,
  });
  return `$scrypt$N=${DEFAULT_SCRYPT_N},r=${DEFAULT_SCRYPT_R},p=${DEFAULT_SCRYPT_P}$${salt.toString('base64')}$${derived.toString('base64')}`;
}

export function isSupportedPinHashFormat(encodedHash: string): boolean {
  return parseScryptHash(encodedHash) !== null;
}

interface ParsedScryptHash {
  readonly salt: Buffer;
  readonly key: Buffer;
  readonly N: number;
  readonly r: number;
  readonly p: number;
}

function parseScryptHash(encodedHash: string): ParsedScryptHash | null {
  const trimmed = encodedHash.trim();
  if (trimmed.startsWith('$scrypt$')) {
    const parts = trimmed.split('$');
    // ['', 'scrypt', 'N=...,r=...,p=...', '<saltB64>', '<hashB64>']
    if (parts.length !== 5) {
      return null;
    }
    const paramsPart = parts[2];
    const saltPart = parts[3];
    const hashPart = parts[4];
    if (!paramsPart || !saltPart || !hashPart) {
      return null;
    }
    const paramMap = new Map<string, number>();
    for (const pair of paramsPart.split(',')) {
      const [k, v] = pair.split('=');
      if (k && v) {
        const parsed = Number.parseInt(v, 10);
        if (Number.isInteger(parsed) && parsed > 0) {
          paramMap.set(k, parsed);
        }
      }
    }
    const N = paramMap.get('N') ?? DEFAULT_SCRYPT_N;
    const r = paramMap.get('r') ?? DEFAULT_SCRYPT_R;
    const p = paramMap.get('p') ?? DEFAULT_SCRYPT_P;
    const salt = Buffer.from(saltPart, 'base64');
    const key = Buffer.from(hashPart, 'base64');
    if (salt.length < 8 || key.length < 16) {
      return null;
    }
    return { salt, key, N, r, p };
  }

  if (trimmed.startsWith('scrypt$')) {
    const parts = trimmed.split('$');
    if (parts.length !== 3) {
      return null;
    }
    const saltHex = parts[1];
    const keyHex = parts[2];
    if (!saltHex || !keyHex || !/^[0-9a-f]+$/i.test(saltHex) || !/^[0-9a-f]+$/i.test(keyHex)) {
      return null;
    }
    const salt = Buffer.from(saltHex, 'hex');
    const key = Buffer.from(keyHex, 'hex');
    if (salt.length < 8 || key.length < 16) {
      return null;
    }
    return {
      salt,
      key,
      N: DEFAULT_SCRYPT_N,
      r: DEFAULT_SCRYPT_R,
      p: DEFAULT_SCRYPT_P,
    };
  }

  return null;
}

/**
 * Constant-time verification of PIN/passphrase against stored scrypt hash.
 */
export function verifyPinScrypt(pin: string, encodedHash: string | undefined): boolean {
  const parsed = encodedHash ? parseScryptHash(encodedHash) : null;
  if (!parsed) {
    // Perform dummy derivation to preserve uniform timing on unconfigured/malformed hashes
    const dummy = crypto.scryptSync(pin, DUMMY_SALT, DUMMY_HASH.length, {
      N: DEFAULT_SCRYPT_N,
      r: DEFAULT_SCRYPT_R,
      p: DEFAULT_SCRYPT_P,
    });
    crypto.timingSafeEqual(dummy, DUMMY_HASH);
    return false;
  }

  const derived = crypto.scryptSync(pin, parsed.salt, parsed.key.length, {
    N: parsed.N,
    r: parsed.r,
    p: parsed.p,
  });
  return crypto.timingSafeEqual(derived, parsed.key);
}

function parseCookies(cookieHeader: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  if (!cookieHeader) {
    return cookies;
  }
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) {
      continue;
    }
    const name = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (name.length > 0 && val.length > 0) {
      cookies.set(name, val);
    }
  }
  return cookies;
}

function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (!authorizationHeader) {
    return null;
  }
  const match = /^Bearer\s+([A-Za-z0-9_-]{20,256})$/i.exec(authorizationHeader.trim());
  return match?.[1] ?? null;
}

function sha256Digest(token: string): { buf: Buffer; hex: string } {
  const buf = crypto.createHash('sha256').update(token, 'utf8').digest();
  return { buf, hex: buf.toString('hex') };
}

/**
 * Single-owner revocable opaque session manager & constant-time auth guard
 * (`AUTHENTICATION_AND_SECURITY.md §3`).
 */
export class AuthService {
  readonly #clock: Clock;
  readonly #authRequired: boolean;
  readonly #pinHash: string | undefined;
  readonly #auditRepo: AuditRepo;
  readonly #trustProxyTls: boolean;
  readonly #allowInsecureLanHttp: boolean;
  readonly #sessionsByHash = new Map<string, ServerSessionRecord>();
  readonly #failuresByIp = new Map<string, number[]>();
  readonly #lockoutUntilByIp = new Map<string, number>();

  constructor(options: AuthServiceOptions) {
    this.#clock = options.clock;
    this.#authRequired = options.authRequired;
    this.#pinHash = options.pinHash;
    this.#auditRepo = options.auditRepo;
    this.#trustProxyTls = options.trustProxyTls;
    this.#allowInsecureLanHttp = options.allowInsecureLanHttp;
  }

  get isAuthRequired(): boolean {
    return this.#authRequired;
  }

  get pinConfigured(): boolean {
    return Boolean(this.#pinHash && isSupportedPinHashFormat(this.#pinHash));
  }

  get activeSessionCount(): number {
    this.#pruneExpiredSessions(this.#clock.nowUtcMs());
    return this.#sessionsByHash.size;
  }

  get shouldSetSecureCookie(): boolean {
    return this.#trustProxyTls && !this.#allowInsecureLanHttp;
  }

  attemptLogin(input: {
    pin: string;
    clientIp: string;
    userAgent: string | null;
    requestId: string;
  }): LoginAttemptResult {
    const nowUtcMs = this.#clock.nowUtcMs();
    const ipKey = input.clientIp.trim() || 'unknown';

    const lockedUntil = this.#lockoutUntilByIp.get(ipKey);
    if (lockedUntil !== undefined) {
      if (nowUtcMs < lockedUntil) {
        return {
          status: 'LOCKED',
          retryAfterSec: Math.max(1, Math.ceil((lockedUntil - nowUtcMs) / 1000)),
        };
      }
      this.#lockoutUntilByIp.delete(ipKey);
    }

    const valid = verifyPinScrypt(input.pin, this.#pinHash);
    if (!valid) {
      const cutoff = nowUtcMs - AUTH_FAILURE_WINDOW_MS;
      const prevFailures = (this.#failuresByIp.get(ipKey) ?? []).filter((ts) => ts > cutoff);
      prevFailures.push(nowUtcMs);
      this.#failuresByIp.set(ipKey, prevFailures);

      if (prevFailures.length >= AUTH_MAX_FAILURES) {
        const until = nowUtcMs + AUTH_LOCKOUT_DURATION_MS;
        this.#lockoutUntilByIp.set(ipKey, until);
        this.#failuresByIp.delete(ipKey);
        this.#auditRepo.append({
          eventType: 'AuthLockoutTriggered',
          occurredUtcMs: nowUtcMs,
          source: 'api:auth:pin',
          correlationId: input.requestId,
          payload: {
            clientIp: ipKey,
            lockoutDurationMs: AUTH_LOCKOUT_DURATION_MS,
            lockoutUntilUtcMs: until,
          },
        });
        return {
          status: 'LOCKED',
          retryAfterSec: Math.ceil(AUTH_LOCKOUT_DURATION_MS / 1000),
        };
      }

      return { status: 'INVALID' };
    }

    this.#failuresByIp.delete(ipKey);
    this.#lockoutUntilByIp.delete(ipKey);

    const rawToken = crypto.randomBytes(32).toString('base64url');
    const { buf: tokenHashBuf, hex: tokenHashHex } = sha256Digest(rawToken);
    const sessionId = `ses_${crypto.randomBytes(12).toString('hex')}`;
    const expiresUtcMs = nowUtcMs + SESSION_MAX_TTL_MS;
    const idleExpiresUtcMs = Math.min(expiresUtcMs, nowUtcMs + SESSION_IDLE_TTL_MS);

    const record: ServerSessionRecord = {
      sessionId,
      tokenHashHex,
      tokenHashBuf,
      createdUtcMs: nowUtcMs,
      lastSeenUtcMs: nowUtcMs,
      idleExpiresUtcMs,
      expiresUtcMs,
      userAgent: input.userAgent,
      clientIp: ipKey,
    };
    this.#sessionsByHash.set(tokenHashHex, record);

    this.#auditRepo.append({
      eventType: 'SessionCreated',
      occurredUtcMs: nowUtcMs,
      source: 'api:auth:pin',
      correlationId: input.requestId,
      payload: {
        sessionId,
        clientIp: ipKey,
        expiresUtcMs,
      },
    });

    return {
      status: 'OK',
      token: rawToken,
      session: {
        sessionId,
        createdUtcMs: record.createdUtcMs,
        lastSeenUtcMs: record.lastSeenUtcMs,
        expiresUtcMs: record.expiresUtcMs,
      },
    };
  }

  authenticateRequest(headers: {
    cookie?: string | undefined;
    authorization?: string | undefined;
  }): AuthenticatedSessionView | null {
    const rawToken = this.#extractTokenFromHeaders(headers);
    if (!rawToken) {
      return null;
    }

    const { buf: candidateBuf, hex: candidateHex } = sha256Digest(rawToken);
    const record = this.#sessionsByHash.get(candidateHex);
    if (!record) {
      return null;
    }

    if (
      candidateBuf.length !== record.tokenHashBuf.length ||
      !crypto.timingSafeEqual(candidateBuf, record.tokenHashBuf)
    ) {
      return null;
    }

    const nowUtcMs = this.#clock.nowUtcMs();
    if (nowUtcMs >= record.expiresUtcMs || nowUtcMs >= record.idleExpiresUtcMs) {
      this.#sessionsByHash.delete(candidateHex);
      return null;
    }

    record.lastSeenUtcMs = nowUtcMs;
    record.idleExpiresUtcMs = Math.min(record.expiresUtcMs, nowUtcMs + SESSION_IDLE_TTL_MS);

    return {
      sessionId: record.sessionId,
      createdUtcMs: record.createdUtcMs,
      lastSeenUtcMs: record.lastSeenUtcMs,
      expiresUtcMs: record.expiresUtcMs,
    };
  }

  revokeSessionByHeaders(headers: {
    cookie?: string | undefined;
    authorization?: string | undefined;
  }): boolean {
    const rawToken = this.#extractTokenFromHeaders(headers);
    if (!rawToken) {
      return false;
    }
    const { hex } = sha256Digest(rawToken);
    return this.#sessionsByHash.delete(hex);
  }

  revokeAllSessions(meta: { source: string; correlationId: string }): number {
    const revokedCount = this.#sessionsByHash.size;
    this.#sessionsByHash.clear();
    this.#auditRepo.append({
      eventType: 'AllSessionsRevoked',
      occurredUtcMs: this.#clock.nowUtcMs(),
      source: meta.source,
      correlationId: meta.correlationId,
      payload: { revokedCount },
    });
    return revokedCount;
  }

  buildSetCookieHeader(token: string): string {
    const maxAgeSec = Math.floor(SESSION_MAX_TTL_MS / 1000);
    const parts = [
      `${SESSION_COOKIE_NAME}=${token}`,
      'HttpOnly',
      'SameSite=Strict',
      'Path=/',
      `Max-Age=${maxAgeSec}`,
    ];
    if (this.shouldSetSecureCookie) {
      parts.push('Secure');
    }
    return parts.join('; ');
  }

  buildClearCookieHeader(): string {
    const parts = [`${SESSION_COOKIE_NAME}=`, 'HttpOnly', 'SameSite=Strict', 'Path=/', 'Max-Age=0'];
    if (this.shouldSetSecureCookie) {
      parts.push('Secure');
    }
    return parts.join('; ');
  }

  dispose(): void {
    this.#sessionsByHash.clear();
    this.#failuresByIp.clear();
    this.#lockoutUntilByIp.clear();
  }

  #extractTokenFromHeaders(headers: {
    cookie?: string | undefined;
    authorization?: string | undefined;
  }): string | null {
    const cookies = parseCookies(headers.cookie);
    const fromCookie = cookies.get(SESSION_COOKIE_NAME);
    if (fromCookie) {
      return fromCookie;
    }
    return extractBearerToken(headers.authorization);
  }

  #pruneExpiredSessions(nowUtcMs: number): void {
    for (const [key, record] of this.#sessionsByHash.entries()) {
      if (nowUtcMs >= record.expiresUtcMs || nowUtcMs >= record.idleExpiresUtcMs) {
        this.#sessionsByHash.delete(key);
      }
    }
  }
}
