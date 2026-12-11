import type { FastifyInstance } from 'fastify';
import { LiveExecutionAdapter } from '@liqora/execution/live';
import type { BackendConfig } from '../config.js';
import { sendDomainError } from './helpers.js';

/**
 * Physically isolated, hard-locked live execution & approval stub routes (`API.md §5.8`).
 * Unconditionally returns `403 LIVE_LOCKED` whenever `LIVE_TRADING_ENABLED !== true`
 * or the Auto-Trading master gate is OFF.
 */
export function registerLiveStubRoutes(app: FastifyInstance, config: BackendConfig): void {
  const liveAdapter = new LiveExecutionAdapter();

  app.register(async function liveLockedScope(scoped) {
    scoped.addHook('preHandler', async (request, reply) => {
      const adapterStatus = liveAdapter.getStatus();
      if (!config.liveTradingEnabled || !adapterStatus.enabled) {
        return sendDomainError(
          request,
          reply,
          'LIVE_LOCKED',
          'Live execution routes are disabled (LIVE_TRADING_ENABLED=false).',
          {
            adapterId: adapterStatus.adapterId,
            liveTradingEnabled: config.liveTradingEnabled,
          },
        );
      }
      return sendDomainError(request, reply, 'LIVE_LOCKED', 'Live execution is locked in Phase 1.');
    });

    scoped.all('/api/v1/live', async (_req, reply) => reply);
    scoped.all('/api/v1/live/*', async (_req, reply) => reply);
    scoped.all('/api/v1/approvals', async (_req, reply) => reply);
    scoped.all('/api/v1/approvals/*', async (_req, reply) => reply);
  });
}
