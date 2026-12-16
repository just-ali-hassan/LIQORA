import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ulid } from 'ulid';
import type { ApiErrorResponse, Clock } from '@liqora/contracts';
import type { BackendConfig } from '../config.js';
import type { AuthService } from '../services/auth-service.js';

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const PUBLIC_AUTH_PATHS = new Set(['/api/v1/auth/pin', '/api/v1/auth/session']);

const NO_STORE_PREFIXES = [
  '/api/v1/system',
  '/api/v1/safety',
  '/api/v1/risk',
  '/api/v1/paper',
  '/api/v1/live',
  '/api/v1/execution',
  '/api/v1/approvals',
  '/api/v1/turbo',
  '/api/v1/auth',
  '/api/v1/settings',
  '/api/v1/snapshots',
  '/api/v1/watchlist',
  '/api/v1/market',
  '/api/v1/audit',
  '/api/v1/signals',
  '/api/v1/strategies',
  '/api/v1/analysis',
  '/api/v1/backtests',
  '/api/v1/replay',
  '/api/v1/journal',
  '/api/v1/attachments',
  '/api/v1/alerts',
  '/api/v1/alert-rules',
] as const;

export function buildErrorEnvelope(
  code: ApiErrorResponse['error']['code'],
  message: string,
  requestId: string,
  details?: Record<string, unknown>,
): ApiErrorResponse {
  const errorObj: ApiErrorResponse['error'] = {
    code,
    message,
    requestId,
  };
  if (details !== undefined) {
    errorObj.details = details;
  }
  return {
    ok: false,
    error: errorObj,
  };
}

function getBoundPort(app: FastifyInstance): number | null {
  const address = app.server.address();
  if (address && typeof address === 'object' && 'port' in address) {
    return address.port;
  }
  return null;
}

export function isHostAllowed(
  hostHeader: string | undefined,
  config: BackendConfig,
  boundPort: number | null,
): boolean {
  if (!hostHeader) {
    return false;
  }
  const normalized = hostHeader.trim().toLowerCase();
  if (config.allowedHosts.includes(normalized)) {
    return true;
  }
  if (config.port === 0 && boundPort !== null) {
    return normalized === `127.0.0.1:${boundPort}` || normalized === `localhost:${boundPort}`;
  }
  return false;
}

export function isOriginAllowed(
  originHeader: string | undefined,
  config: BackendConfig,
  boundPort: number | null,
): boolean {
  if (!originHeader) {
    return true;
  }
  const normalized = originHeader.trim().toLowerCase();
  if (config.allowedOrigins.includes(normalized)) {
    return true;
  }
  if (config.port === 0 && boundPort !== null) {
    return (
      normalized === `http://127.0.0.1:${boundPort}` ||
      normalized === `http://localhost:${boundPort}` ||
      normalized === `https://127.0.0.1:${boundPort}` ||
      normalized === `https://localhost:${boundPort}`
    );
  }
  return false;
}

export function registerSecurityHooks(
  app: FastifyInstance,
  config: BackendConfig,
  clock: Clock,
  authService?: AuthService,
): void {
  // Generate req_<ULID> and echo X-Request-Id + CSP/security headers + Host/Origin DNS-rebinding guard + Owner Auth
  app.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
    const reqId = `req_${ulid(clock.nowUtcMs())}`;
    request.id = reqId;
    reply.header('X-Request-Id', reqId);

    reply.header(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' ws: wss:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'",
    );
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header(
      'Permissions-Policy',
      'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    );
    if (config.trustProxyTls) {
      reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    const urlPath = request.url.split('?')[0] ?? request.url;
    if (NO_STORE_PREFIXES.some((prefix) => urlPath.startsWith(prefix))) {
      reply.header('Cache-Control', 'no-store');
    }

    const boundPort = getBoundPort(app);
    const hostHeader = typeof request.headers.host === 'string' ? request.headers.host : undefined;
    if (!isHostAllowed(hostHeader, config, boundPort)) {
      return reply
        .code(403)
        .send(buildErrorEnvelope('UNAUTHORIZED', 'Forbidden Host header.', reqId));
    }

    if (config.trustProxyTls && !config.allowInsecureLanHttp) {
      const rawProto = request.headers['x-forwarded-proto'];
      const proto =
        typeof rawProto === 'string' ? rawProto.split(',')[0]?.trim().toLowerCase() : undefined;
      if (proto !== undefined && proto !== 'https') {
        return reply
          .code(403)
          .send(buildErrorEnvelope('UNAUTHORIZED', 'HTTPS required behind TLS proxy.', reqId));
      }
    }

    const isUpgrade =
      urlPath === '/ws' ||
      (typeof request.headers.upgrade === 'string' &&
        request.headers.upgrade.toLowerCase() === 'websocket');
    const isApiRoute = urlPath.startsWith('/api/');
    const originHeader =
      typeof request.headers.origin === 'string' ? request.headers.origin : undefined;
    const requiresOriginCheck =
      isUpgrade ||
      STATE_CHANGING_METHODS.has(request.method) ||
      (isApiRoute && originHeader !== undefined);

    if (requiresOriginCheck) {
      if (!isOriginAllowed(originHeader, config, boundPort)) {
        return reply
          .code(403)
          .send(buildErrorEnvelope('UNAUTHORIZED', 'Forbidden Origin header.', reqId));
      }

      if (originHeader !== undefined) {
        reply.header('Vary', 'Origin');
      }

      if (isUpgrade || STATE_CHANGING_METHODS.has(request.method)) {
        const secFetchSite =
          typeof request.headers['sec-fetch-site'] === 'string'
            ? request.headers['sec-fetch-site'].toLowerCase()
            : undefined;
        if (
          secFetchSite !== undefined &&
          secFetchSite !== 'same-origin' &&
          secFetchSite !== 'none'
        ) {
          return reply
            .code(403)
            .send(buildErrorEnvelope('UNAUTHORIZED', 'Forbidden cross-site request.', reqId));
        }
      }
    }

    if (authService?.isAuthRequired) {
      const requiresAuth = isUpgrade || (isApiRoute && !PUBLIC_AUTH_PATHS.has(urlPath));
      if (requiresAuth) {
        const session = authService.authenticateRequest({
          cookie: typeof request.headers.cookie === 'string' ? request.headers.cookie : undefined,
          authorization:
            typeof request.headers.authorization === 'string'
              ? request.headers.authorization
              : undefined,
        });
        if (!session) {
          return reply
            .code(401)
            .send(buildErrorEnvelope('UNAUTHORIZED', 'Owner authentication required.', reqId));
        }
      }
    }
  });
}
