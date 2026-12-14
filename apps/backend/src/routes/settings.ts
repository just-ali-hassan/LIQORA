import type { FastifyInstance } from 'fastify';
import type { AiExplanationService } from '@liqora/ai-layer';
import {
  SETTINGS_SCHEMAS,
  SettingKeySchema,
  SettingsBundleResponseSchema,
  z,
  type Clock,
  type SettingKey,
  type SettingValueByKey,
} from '@liqora/contracts';
import type { StorageRuntime } from '@liqora/storage';
import type { BackendConfig } from '../config.js';
import type { TelegramOutboundClient } from '../services/telegram-client.js';
import { sendDomainError, sendSuccess } from './helpers.js';

export interface SettingsRouteDeps {
  config: BackendConfig;
  clock: Clock;
  storage: StorageRuntime;
  aiService: AiExplanationService;
  telegramClient?: TelegramOutboundClient;
}

const SettingKeyParamsSchema = z.object({
  key: SettingKeySchema,
});

export function registerSettingsRoutes(app: FastifyInstance, deps: SettingsRouteDeps): void {
  app.get('/api/v1/settings', async (request, reply) => {
    const all = deps.storage.repos.settings.getAll();
    const aiStatus = deps.aiService.getStatus();
    const payload = SettingsBundleResponseSchema.parse({
      settings: {
        ui: all.ui.value,
        risk_limits: all.risk_limits.value,
        alerts: all.alerts.value,
        ai_config: all.ai_config.value,
        security_lan: all.security_lan.value,
      },
      providers: {
        gemini: {
          configured: aiStatus.gemini.configured,
          permissionScope: aiStatus.gemini.configured ? 'narrative-explanation-only' : 'none',
          lastVerifiedUtcMs: null,
        },
        ollama: {
          configured: aiStatus.ollama.configured,
          permissionScope: 'local-read-only',
          lastVerifiedUtcMs: null,
        },
        binancePublic: {
          configured: deps.config.providersConfigured.binancePublic,
          permissionScope: 'public-read-only-phase2',
          lastVerifiedUtcMs: null,
        },
        exnessMt5: {
          configured: deps.config.providersConfigured.mt5Sidecar,
          permissionScope: 'disabled',
          lastVerifiedUtcMs: null,
        },
        telegram: {
          configured:
            deps.telegramClient !== undefined
              ? deps.telegramClient.isConfigured()
              : deps.config.providersConfigured.telegram,
          permissionScope: 'outbound-only-phase7',
          lastVerifiedUtcMs: null,
        },
      },
    });

    return sendSuccess(request, reply, deps.clock, payload);
  });

  app.put('/api/v1/settings/:key', async (request, reply) => {
    const paramsParsed = SettingKeyParamsSchema.safeParse(request.params);
    if (!paramsParsed.success) {
      return sendDomainError(request, reply, 'VALIDATION_ERROR', 'Invalid setting domain key.', {
        issues: paramsParsed.error.issues,
      });
    }

    const key: SettingKey = paramsParsed.data.key;
    const valueSchema = SETTINGS_SCHEMAS[key];
    const bodyParsed = valueSchema.safeParse(request.body);
    if (!bodyParsed.success) {
      return sendDomainError(
        request,
        reply,
        'VALIDATION_ERROR',
        `Invalid payload for setting '${key}'.`,
        { issues: bodyParsed.error.issues },
      );
    }

    const updated = deps.storage.repos.settings.set(
      key,
      bodyParsed.data as SettingValueByKey[typeof key],
      {
        source: 'api:settings',
        correlationId: String(request.id),
      },
    );

    return sendSuccess(request, reply, deps.clock, updated);
  });
}
