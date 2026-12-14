import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import {
  DisarmEmergencyStopRequestSchema,
  EngageEmergencyStopRequestSchema,
  SafetyStateResponseSchema,
  TiltOverrideRequestSchema,
  type Clock,
  type RiskScope,
} from '@liqora/contracts';
import type { StorageRuntime } from '@liqora/storage';
import type { BackendConfig } from '../config.js';
import type { LiqoraEventBus } from '../services/event-bus.js';
import type { ExecutionService } from '../services/execution-service.js';
import type { PaperService } from '../services/paper-service.js';
import type { WsHub } from '../ws/hub.js';
import { sendDomainError, sendSuccess } from './helpers.js';

export interface SafetyRouteDeps {
  config: BackendConfig;
  clock: Clock;
  storage: StorageRuntime;
  eventBus: LiqoraEventBus;
  wsHub: WsHub;
  paperService?: PaperService;
  executionService?: ExecutionService;
}

export function registerSafetyRoutes(app: FastifyInstance, deps: SafetyRouteDeps): void {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  const buildSafetyState = () => {
    const all = deps.storage.repos.riskState.getAll();
    return SafetyStateResponseSchema.parse({
      mode: 'SIGNAL',
      liveTradingEnabled: deps.config.liveTradingEnabled,
      autoTradingGate: false,
      paper: all.paper,
      live: all.live,
    });
  };

  typedApp.get('/api/v1/safety/state', async (request, reply) => {
    return sendSuccess(request, reply, deps.clock, buildSafetyState());
  });

  // 1-click engage: zero confirmation friction, never throttled
  typedApp.post('/api/v1/safety/emergency-stop', async (request, reply) => {
    const parsed = EngageEmergencyStopRequestSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendDomainError(
        request,
        reply,
        'VALIDATION_ERROR',
        'Invalid emergency stop request body.',
        { issues: parsed.error.issues },
      );
    }

    const scopeArg = parsed.data.scope ?? 'ALL';
    const reason = parsed.data.reason ?? 'Owner triggered 1-click Emergency Stop';
    const closeOpenPositionsOnStop = parsed.data.closeOpenPositionsOnStop === true;
    const scopes: readonly RiskScope[] = scopeArg === 'ALL' ? ['PAPER', 'LIVE'] : [scopeArg];

    for (const scope of scopes) {
      deps.storage.repos.riskState.engageEmergencyStop(scope, reason, {
        closeOpenPositionsOnStop,
      });
    }

    let cancelledApprovalsCount = 0;
    let cancelledOrdersCount = 0;
    if (scopes.includes('LIVE')) {
      if (deps.executionService) {
        const stopOutcome = await deps.executionService.handleEmergencyStopEngaged(reason, {
          source: 'api:safety:emergency-stop',
          correlationId: String(request.id),
        });
        cancelledApprovalsCount = stopOutcome.cancelledApprovalsCount;
        cancelledOrdersCount = stopOutcome.cancelledOrdersCount;
      } else {
        const cancelled = deps.storage.repos.live.cancelPendingApprovalsOnEStop(reason, {
          source: 'api:safety:emergency-stop',
          correlationId: String(request.id),
        });
        cancelledApprovalsCount = cancelled.length;
      }
    }

    deps.storage.repos.audit.append({
      eventType: 'EmergencyStopEngaged',
      occurredUtcMs: deps.clock.nowUtcMs(),
      source: 'api:safety',
      correlationId: String(request.id),
      payload: {
        scopes,
        reason,
        closeOpenPositionsOnStop,
        cancelledApprovalsCount,
        cancelledOrdersCount,
      },
    });

    const safetyState = buildSafetyState();
    deps.eventBus.emit({
      type: 'EmergencyStopEngaged',
      source: 'api:safety',
      correlationId: String(request.id),
      payload: {
        scopes,
        reason,
        closeOpenPositionsOnStop,
        cancelledApprovalsCount,
        cancelledOrdersCount,
      },
    });
    deps.wsHub.broadcastDelta('risk_state', safetyState);
    deps.wsHub.broadcastDelta('mode_state', {
      mode: safetyState.mode,
      liveTradingEnabled: safetyState.liveTradingEnabled,
      autoTradingGate: safetyState.autoTradingGate,
      emergencyStopEngaged: true,
      pendingApprovalsCount: deps.storage.repos.live.countPendingApprovals(),
    });

    return sendSuccess(request, reply, deps.clock, safetyState);
  });

  // Disarm requires exact confirmationPhrase: "DISARM" + reason (`400 CONFIRMATION_REQUIRED` otherwise)
  typedApp.post('/api/v1/safety/emergency-stop/disarm', async (request, reply) => {
    const rawBody = (request.body ?? {}) as Record<string, unknown>;
    if (rawBody['confirmationPhrase'] !== 'DISARM') {
      return sendDomainError(
        request,
        reply,
        'CONFIRMATION_REQUIRED',
        "Disarming Emergency Stop requires exact confirmationPhrase 'DISARM'.",
      );
    }

    const parsed = DisarmEmergencyStopRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return sendDomainError(
        request,
        reply,
        'VALIDATION_ERROR',
        'Disarm reason must be between 3 and 500 characters.',
        { issues: parsed.error.issues },
      );
    }

    deps.storage.repos.riskState.disarmEmergencyStop('PAPER');
    deps.storage.repos.riskState.disarmEmergencyStop('LIVE');

    deps.storage.repos.audit.append({
      eventType: 'EmergencyStopReleased',
      occurredUtcMs: deps.clock.nowUtcMs(),
      source: 'api:safety',
      correlationId: String(request.id),
      payload: {
        confirmationPhrase: 'DISARM',
        reason: parsed.data.reason,
      },
    });

    const safetyState = buildSafetyState();
    deps.eventBus.emit({
      type: 'EmergencyStopReleased',
      source: 'api:safety',
      correlationId: String(request.id),
      payload: { reason: parsed.data.reason },
    });
    deps.wsHub.broadcastDelta('risk_state', safetyState);
    deps.wsHub.broadcastDelta('mode_state', {
      mode: safetyState.mode,
      liveTradingEnabled: safetyState.liveTradingEnabled,
      autoTradingGate: safetyState.autoTradingGate,
      emergencyStopEngaged: false,
    });

    return sendSuccess(request, reply, deps.clock, safetyState);
  });

  typedApp.post('/api/v1/safety/tilt/override', async (request, reply) => {
    const rawBody = (request.body ?? {}) as Record<string, unknown>;
    if (rawBody['confirmationPhrase'] !== 'OVERRIDE_TILT') {
      return sendDomainError(
        request,
        reply,
        'CONFIRMATION_REQUIRED',
        "Overriding Tilt Lock requires exact confirmationPhrase 'OVERRIDE_TILT'.",
      );
    }

    const parsed = TiltOverrideRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return sendDomainError(
        request,
        reply,
        'VALIDATION_ERROR',
        'Tilt override requires scope and a reason of at least 10 characters.',
        { issues: parsed.error.issues },
      );
    }

    if (parsed.data.scope === 'LIVE' && !deps.config.liveTradingEnabled) {
      return sendDomainError(
        request,
        reply,
        'LIVE_LOCKED',
        'Live tilt override is locked (LIVE_TRADING_ENABLED=false).',
      );
    }

    if (parsed.data.scope === 'LIVE') {
      deps.storage.repos.live.overrideLiveTilt({
        reason: parsed.data.reason,
        audit: {
          source: 'api:safety:tilt-override',
          correlationId: String(request.id),
        },
      });
    } else if (deps.paperService) {
      deps.paperService.overrideTilt(parsed.data.reason, {
        source: 'api:safety:tilt-override',
        correlationId: String(request.id),
      });
    } else {
      deps.storage.repos.paper.overridePaperTilt({
        reason: parsed.data.reason,
        audit: {
          source: 'api:safety:tilt-override',
          correlationId: String(request.id),
        },
      });
    }

    const safetyState = buildSafetyState();
    deps.wsHub.broadcastDelta('risk_state', safetyState);
    return sendSuccess(request, reply, deps.clock, safetyState);
  });
}
