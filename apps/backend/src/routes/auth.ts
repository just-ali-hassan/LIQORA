import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { AuthPinRequestSchema, AuthSessionResponseSchema, type Clock } from '@liqora/contracts';
import type { BackendConfig } from '../config.js';
import type { AuthService } from '../services/auth-service.js';
import type { SlidingWindowRateLimiter } from '../services/rate-limiter.js';
import { sendDomainError, sendSuccess } from './helpers.js';

export interface AuthRouteDeps {
  readonly config: BackendConfig;
  readonly clock: Clock;
  readonly authService: AuthService;
  readonly authPinRateLimiter: SlidingWindowRateLimiter;
}

export function registerAuthRoutes(app: FastifyInstance, deps: AuthRouteDeps): void {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.post('/api/v1/auth/pin', async (request, reply) => {
    const clientIp = request.ip || 'unknown';
    const rateCheck = deps.authPinRateLimiter.consume(clientIp);
    if (!rateCheck.allowed) {
      reply.header('Retry-After', String(rateCheck.retryAfterSec));
      return sendDomainError(
        request,
        reply,
        'RATE_LIMITED',
        'Too many authentication attempts. Try again later.',
        { retryAfterSec: rateCheck.retryAfterSec },
      );
    }

    const parsed = AuthPinRequestSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendDomainError(
        request,
        reply,
        'VALIDATION_ERROR',
        'PIN or passphrase payload is required.',
        { issues: parsed.error.issues },
      );
    }

    const secretInput = parsed.data.pin ?? parsed.data.passphrase ?? '';
    const userAgent =
      typeof request.headers['user-agent'] === 'string' ? request.headers['user-agent'] : null;

    const outcome = deps.authService.attemptLogin({
      pin: secretInput,
      clientIp,
      userAgent,
      requestId: String(request.id),
    });

    if (outcome.status === 'LOCKED') {
      reply.header('Retry-After', String(outcome.retryAfterSec));
      return sendDomainError(
        request,
        reply,
        'RATE_LIMITED',
        'Authentication temporarily locked due to repeated failed attempts.',
        { retryAfterSec: outcome.retryAfterSec },
      );
    }

    if (outcome.status === 'INVALID') {
      return sendDomainError(request, reply, 'UNAUTHORIZED', 'Invalid PIN or passphrase.');
    }

    reply.header('Set-Cookie', deps.authService.buildSetCookieHeader(outcome.token));
    return sendSuccess(request, reply, deps.clock, {
      authenticated: true,
      sessionId: outcome.session.sessionId,
      expiresUtcMs: outcome.session.expiresUtcMs,
    });
  });

  typedApp.post('/api/v1/auth/logout', async (request, reply) => {
    const revoked = deps.authService.revokeSessionByHeaders({
      cookie: typeof request.headers.cookie === 'string' ? request.headers.cookie : undefined,
      authorization:
        typeof request.headers.authorization === 'string'
          ? request.headers.authorization
          : undefined,
    });
    reply.header('Set-Cookie', deps.authService.buildClearCookieHeader());
    return sendSuccess(request, reply, deps.clock, { revoked });
  });

  typedApp.post('/api/v1/auth/revoke-all', async (request, reply) => {
    const revokedCount = deps.authService.revokeAllSessions({
      source: 'api:auth:revoke-all',
      correlationId: String(request.id),
    });
    reply.header('Set-Cookie', deps.authService.buildClearCookieHeader());
    return sendSuccess(request, reply, deps.clock, { revokedCount });
  });

  typedApp.get('/api/v1/auth/session', async (request, reply) => {
    const session = deps.authService.authenticateRequest({
      cookie: typeof request.headers.cookie === 'string' ? request.headers.cookie : undefined,
      authorization:
        typeof request.headers.authorization === 'string'
          ? request.headers.authorization
          : undefined,
    });

    const payload = AuthSessionResponseSchema.parse({
      authenticated: deps.authService.isAuthRequired ? session !== null : true,
      authRequired: deps.authService.isAuthRequired,
      lanModeEnabled: deps.config.lanModeEnabled,
      trustProxyTls: deps.config.trustProxyTls,
      allowInsecureLanHttp: deps.config.allowInsecureLanHttp,
      pinConfigured: deps.authService.pinConfigured,
      bindingAddress: `${deps.config.host}:${deps.config.port}`,
      sessionId: session?.sessionId ?? null,
      expiresUtcMs: session?.expiresUtcMs ?? null,
    });

    return sendSuccess(request, reply, deps.clock, payload);
  });
}
