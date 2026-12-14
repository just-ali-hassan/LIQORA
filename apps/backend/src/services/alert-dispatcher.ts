import type { FastifyBaseLogger } from 'fastify';
import {
  AlertDispatchInputSchema,
  WsAlertsDeltaSchema,
  type AlertChannel,
  type AlertChannelConfig,
  type AlertDispatchInput,
  type AlertEvent,
  type AlertMinGrade,
  type AlertRule,
  type AlertsSettings,
  type Clock,
  type SetupGrade,
} from '@liqora/contracts';
import type { AlertsRepo, AppendAlertDeliveryInput, SettingsRepo } from '@liqora/storage';
import type { LiqoraEventBus } from './event-bus.js';
import type { WsHub } from '../ws/hub.js';
import {
  type TelegramOutboundClient,
  formatScrubbedTelegramMessage,
  scrubAlertPayload,
  scrubAlertText,
} from './telegram-client.js';

export const DEFAULT_ALERT_COOLDOWN_MS = 60_000;
export const DEFAULT_TELEGRAM_RATE_LIMIT_MAX = 10;
export const DEFAULT_TELEGRAM_RATE_LIMIT_WINDOW_MS = 60_000;

export interface ChannelRateLimitConfig {
  readonly maxPerWindow: number;
  readonly windowMs: number;
}

export interface AlertDispatcherOptions {
  readonly alertsRepo: AlertsRepo;
  readonly settingsRepo: SettingsRepo;
  readonly clock: Clock;
  readonly telegramClient?: TelegramOutboundClient;
  readonly eventBus?: LiqoraEventBus;
  readonly wsHub?: WsHub;
  readonly logger?: FastifyBaseLogger;
  readonly defaultCooldownMs?: number;
  readonly telegramRateLimit?: ChannelRateLimitConfig;
}

export interface AlertDispatchResult {
  readonly matched: boolean;
  readonly alert: AlertEvent | null;
  readonly skipReason?: string;
}

const GRADE_RANK: Record<SetupGrade, number> = {
  'A+': 3,
  A: 2,
  B: 1,
  SKIP: 0,
};

function meetsMinGrade(grade: SetupGrade | null, minGrade: AlertMinGrade): boolean {
  if (grade === null || grade === 'SKIP') {
    return false;
  }
  return GRADE_RANK[grade] >= GRADE_RANK[minGrade];
}

function resolveChannelMappings(config: AlertChannelConfig): Array<{
  channel: AlertChannel;
  requested: boolean;
}> {
  return [
    { channel: 'IN_APP_TOAST', requested: config.inAppToast },
    { channel: 'AUDIO_CHIME', requested: config.audioChime },
    { channel: 'BROWSER_NOTIFICATION', requested: config.browserNotification },
    { channel: 'TELEGRAM', requested: config.telegram },
  ];
}

function isGloballyEnabledForChannel(settings: AlertsSettings, channel: AlertChannel): boolean {
  switch (channel) {
    case 'IN_APP_TOAST':
      return settings.inAppToasts;
    case 'AUDIO_CHIME':
      return settings.audioChime;
    case 'BROWSER_NOTIFICATION':
      return settings.browserNotifications;
    case 'TELEGRAM':
      return settings.telegramEnabled;
  }
}

/**
 * Deterministic alert evaluator and dispatcher (`INTEGRATIONS.md §8`, `ARCHITECTURE.md §5`).
 * Evaluates alert rules + `alerts` settings, persists local alert events, enforces
 * anti-storm dedup/cooldown/rate limits, and dispatches outbound-only Telegram notifications
 * without ever blocking deterministic trading or risk flows.
 */
export class AlertDispatcher {
  readonly #alertsRepo: AlertsRepo;
  readonly #settingsRepo: SettingsRepo;
  readonly #clock: Clock;
  readonly #telegramClient: TelegramOutboundClient | undefined;
  readonly #eventBus: LiqoraEventBus | undefined;
  readonly #wsHub: WsHub | undefined;
  readonly #logger: FastifyBaseLogger | undefined;
  readonly #defaultCooldownMs: number;
  readonly #telegramRateLimit: ChannelRateLimitConfig;

  constructor(options: AlertDispatcherOptions) {
    this.#alertsRepo = options.alertsRepo;
    this.#settingsRepo = options.settingsRepo;
    this.#clock = options.clock;
    this.#telegramClient = options.telegramClient;
    this.#eventBus = options.eventBus;
    this.#wsHub = options.wsHub;
    this.#logger = options.logger;
    this.#defaultCooldownMs = options.defaultCooldownMs ?? DEFAULT_ALERT_COOLDOWN_MS;
    this.#telegramRateLimit = options.telegramRateLimit ?? {
      maxPerWindow: DEFAULT_TELEGRAM_RATE_LIMIT_MAX,
      windowMs: DEFAULT_TELEGRAM_RATE_LIMIT_WINDOW_MS,
    };
  }

  #evaluateTargetRule(
    input: AlertDispatchInput,
    settings: AlertsSettings,
  ):
    | {
        readonly matched: true;
        readonly ruleId: string | null;
        readonly channels: AlertChannelConfig;
        readonly cooldownMs: number;
      }
    | { readonly matched: false; readonly skipReason: string } {
    const allRulesForEvent = this.#alertsRepo.listRules({ eventType: input.eventType });

    if (allRulesForEvent.length === 0) {
      if (input.eventType === 'SETUP_DETECTED') {
        if (!meetsMinGrade(input.grade, settings.minGradeForAlert)) {
          return {
            matched: false,
            skipReason: `Setup grade ${String(input.grade)} below alerts.minGradeForAlert (${settings.minGradeForAlert})`,
          };
        }
      }
      return {
        matched: true,
        ruleId: null,
        channels: {
          inAppToast: settings.inAppToasts,
          audioChime: settings.audioChime,
          browserNotification: settings.browserNotifications,
          telegram: settings.telegramEnabled,
        },
        cooldownMs: this.#defaultCooldownMs,
      };
    }

    const enabledRules = allRulesForEvent.filter((r) => r.isEnabled);
    if (enabledRules.length === 0) {
      return {
        matched: false,
        skipReason: `All configured rules for ${input.eventType} are disabled`,
      };
    }

    const matchingRules: AlertRule[] = enabledRules.filter((rule) => {
      if (rule.symbols.length > 0 && (!input.symbol || !rule.symbols.includes(input.symbol))) {
        return false;
      }
      if (rule.minGrade !== null && !meetsMinGrade(input.grade, rule.minGrade)) {
        return false;
      }
      return true;
    });

    if (matchingRules.length === 0) {
      return {
        matched: false,
        skipReason: `No enabled rule matched symbol=${String(input.symbol)} grade=${String(input.grade)}`,
      };
    }

    const primaryRule = matchingRules[0];
    const aggregatedChannels: AlertChannelConfig = {
      inAppToast: matchingRules.some((r) => r.channels.inAppToast),
      audioChime: matchingRules.some((r) => r.channels.audioChime),
      browserNotification: matchingRules.some((r) => r.channels.browserNotification),
      telegram: matchingRules.some((r) => r.channels.telegram),
    };
    const minCooldownMs = Math.min(...matchingRules.map((r) => r.cooldownMs));

    return {
      matched: true,
      ruleId: matchingRules.length === 1 && primaryRule ? primaryRule.id : null,
      channels: aggregatedChannels,
      cooldownMs: minCooldownMs,
    };
  }

  #checkSuppression(
    channel: AlertChannel,
    input: AlertDispatchInput,
    cooldownMs: number,
    nowUtcMs: number,
  ): string | null {
    if (input.dedupKey !== null) {
      if (this.#alertsRepo.hasSentForDedupKey(channel, input.dedupKey)) {
        return 'DUPLICATE_DEDUP_KEY';
      }
    }

    if (cooldownMs > 0) {
      const latestSentUtcMs = this.#alertsRepo.getLatestSentDeliveryUtcMs(
        channel,
        input.eventType,
        input.symbol,
      );
      if (latestSentUtcMs !== null && nowUtcMs - latestSentUtcMs < cooldownMs) {
        return 'COOLDOWN_ACTIVE';
      }
    }

    if (channel === 'TELEGRAM') {
      const windowStart = Math.max(0, nowUtcMs - this.#telegramRateLimit.windowMs);
      const sentInWindow = this.#alertsRepo.countSentSince('TELEGRAM', windowStart);
      if (sentInWindow >= this.#telegramRateLimit.maxPerWindow) {
        return 'CHANNEL_RATE_LIMIT';
      }
    }

    return null;
  }

  async dispatch(
    rawInput: AlertDispatchInput,
    options: { source?: string; correlationId?: string | null } = {},
  ): Promise<AlertDispatchResult> {
    const input = AlertDispatchInputSchema.parse(rawInput);
    const settings = this.#settingsRepo.get('alerts').value;
    const evaluation = this.#evaluateTargetRule(input, settings);

    if (!evaluation.matched) {
      return {
        matched: false,
        alert: null,
        skipReason: evaluation.skipReason,
      };
    }

    const nowUtcMs = this.#clock.nowUtcMs();
    const occurredUtcMs = input.occurredUtcMs ?? nowUtcMs;
    const secrets = this.#telegramClient?.getConfiguredSecrets() ?? [];
    const safeTitle = scrubAlertText(input.title, secrets);
    const safeMessage = scrubAlertText(input.message, secrets);
    const safePayload = scrubAlertPayload(input.payload, secrets) as Record<string, unknown>;
    const source = options.source ?? 'backend:alert-dispatcher';
    const correlationId = options.correlationId ?? null;

    const channelMappings = resolveChannelMappings(evaluation.channels);
    const localDeliveries: AppendAlertDeliveryInput[] = [];
    let shouldSendTelegram = false;
    let telegramPrecheckDelivery: AppendAlertDeliveryInput | null = null;

    for (const { channel, requested } of channelMappings) {
      const enabled = requested && isGloballyEnabledForChannel(settings, channel);
      if (channel === 'TELEGRAM') {
        if (!enabled) {
          telegramPrecheckDelivery = {
            channel: 'TELEGRAM',
            status: 'SKIPPED_DISABLED',
            attemptCount: 0,
            providerMessageId: null,
            errorMessage: null,
            suppressedReason: 'TELEGRAM_DISABLED',
            dispatchedUtcMs: nowUtcMs,
          };
          continue;
        }
        if (!this.#telegramClient || !this.#telegramClient.isConfigured()) {
          telegramPrecheckDelivery = {
            channel: 'TELEGRAM',
            status: 'SKIPPED_UNCONFIGURED',
            attemptCount: 0,
            providerMessageId: null,
            errorMessage: null,
            suppressedReason: 'TELEGRAM_UNCONFIGURED',
            dispatchedUtcMs: nowUtcMs,
          };
          continue;
        }
        const suppression = this.#checkSuppression(channel, input, evaluation.cooldownMs, nowUtcMs);
        if (suppression !== null) {
          telegramPrecheckDelivery = {
            channel: 'TELEGRAM',
            status: 'SUPPRESSED_COOLDOWN',
            attemptCount: 0,
            providerMessageId: null,
            errorMessage: null,
            suppressedReason: suppression,
            dispatchedUtcMs: nowUtcMs,
          };
          continue;
        }
        shouldSendTelegram = true;
        continue;
      }

      if (!enabled) {
        localDeliveries.push({
          channel,
          status: 'SKIPPED_DISABLED',
          attemptCount: 0,
          providerMessageId: null,
          errorMessage: null,
          suppressedReason: 'CHANNEL_DISABLED',
          dispatchedUtcMs: nowUtcMs,
        });
        continue;
      }

      const suppression = this.#checkSuppression(channel, input, evaluation.cooldownMs, nowUtcMs);
      if (suppression !== null) {
        localDeliveries.push({
          channel,
          status: 'SUPPRESSED_COOLDOWN',
          attemptCount: 0,
          providerMessageId: null,
          errorMessage: null,
          suppressedReason: suppression,
          dispatchedUtcMs: nowUtcMs,
        });
        continue;
      }

      localDeliveries.push({
        channel,
        status: 'SENT',
        attemptCount: 1,
        providerMessageId: null,
        errorMessage: null,
        suppressedReason: null,
        dispatchedUtcMs: nowUtcMs,
      });
    }

    if (telegramPrecheckDelivery !== null) {
      localDeliveries.push(telegramPrecheckDelivery);
    }

    const persistedAlert = this.#alertsRepo.recordAlertWithDeliveries(
      {
        ruleId: evaluation.ruleId,
        eventType: input.eventType,
        severity: input.severity,
        symbol: input.symbol,
        tf: input.tf,
        dedupKey: input.dedupKey,
        title: safeTitle,
        message: safeMessage,
        screenRef: input.screenRef,
        payload: safePayload,
        occurredUtcMs,
        deliveries: localDeliveries,
      },
      { source, correlationId },
    );

    const allDeliveries = [...(persistedAlert.deliveries ?? [])];

    if (shouldSendTelegram && this.#telegramClient) {
      const formattedText = formatScrubbedTelegramMessage(
        {
          eventType: input.eventType,
          severity: input.severity,
          symbol: input.symbol,
          tf: input.tf,
          grade: input.grade,
          direction: input.direction,
          title: safeTitle,
          message: safeMessage,
          screenRef: input.screenRef,
        },
        secrets,
      );

      const outcome = await this.#telegramClient.sendMessage(formattedText);
      const tgDelivery = this.#alertsRepo.appendDelivery(
        persistedAlert.id,
        outcome.ok
          ? {
              channel: 'TELEGRAM',
              status: 'SENT',
              attemptCount: outcome.attemptCount,
              providerMessageId: outcome.messageId,
              errorMessage: null,
              suppressedReason: null,
              dispatchedUtcMs: outcome.dispatchedUtcMs,
            }
          : {
              channel: 'TELEGRAM',
              status: 'FAILED',
              attemptCount: outcome.attemptCount,
              providerMessageId: null,
              errorMessage: outcome.errorMessage,
              suppressedReason: null,
              dispatchedUtcMs: outcome.dispatchedUtcMs,
            },
        { source, correlationId },
      );

      allDeliveries.push(tgDelivery);

      if (!outcome.ok && this.#logger) {
        this.#logger.warn(
          {
            alertEventId: persistedAlert.id,
            eventType: input.eventType,
            symbol: input.symbol,
            errorMessage: outcome.errorMessage,
          },
          'Outbound Telegram alert delivery failed; local alert preserved',
        );
      }
    }

    const finalAlert: AlertEvent = {
      ...persistedAlert,
      deliveries: allDeliveries,
    };

    if (this.#wsHub) {
      this.#wsHub.broadcastDelta('alerts', WsAlertsDeltaSchema.parse({ alert: finalAlert }));
    }

    if (this.#eventBus) {
      this.#eventBus.emit({
        type: 'AlertDispatched',
        source,
        correlationId,
        payload: {
          alertEventId: finalAlert.id,
          eventType: finalAlert.eventType,
          severity: finalAlert.severity,
          symbol: finalAlert.symbol,
          channels: allDeliveries.map((d) => ({ channel: d.channel, status: d.status })),
        },
      });
    }

    return {
      matched: true,
      alert: finalAlert,
    };
  }
}
