import { z } from 'zod';
import { DisplayTimezoneSchema, UtcMsSchema } from './common.js';

/**
 * Allowed settings domain keys (`DATABASE.md §6.7`).
 */
export const SettingKeySchema = z.enum([
  'ui',
  'risk_limits',
  'alerts',
  'ai_config',
  'security_lan',
]);
export type SettingKey = z.infer<typeof SettingKeySchema>;

export const UiThemeSchema = z.enum(['dark', 'light']);
export type UiTheme = z.infer<typeof UiThemeSchema>;

export const UiSettingsSchema = z.object({
  theme: UiThemeSchema,
  colorBlindMode: z.boolean(),
  timezone: DisplayTimezoneSchema,
  privacyMask: z.boolean(),
  zenModeDefault: z.boolean(),
});
export type UiSettings = z.infer<typeof UiSettingsSchema>;

export const RiskLimitsSettingsSchema = z.object({
  maxRiskPerTradePct: z.number().positive().max(5),
  maxConcurrentOpenRiskPct: z.number().positive().max(15),
  maxDailyLossPct: z.number().positive().max(20),
  maxWeeklyLossPct: z.number().positive().max(40),
  maxConcurrentOpenPositions: z.number().int().min(1).max(10),
  minRiskRewardRatio: z.number().min(1).max(10),
  maxDailyTrades: z.number().int().min(1).max(50),
  tiltConsecutiveLosses: z.number().int().min(1).max(10),
});
export type RiskLimitsSettings = z.infer<typeof RiskLimitsSettingsSchema>;

export const AlertsSettingsSchema = z.object({
  inAppToasts: z.boolean(),
  audioChime: z.boolean(),
  browserNotifications: z.boolean(),
  telegramEnabled: z.boolean(),
  minGradeForAlert: z.enum(['A+', 'A', 'B']),
});
export type AlertsSettings = z.infer<typeof AlertsSettingsSchema>;

export const AiConfigSettingsSchema = z.object({
  primaryProvider: z.enum(['gemini', 'ollama', 'disabled']),
  fallbackProvider: z.enum(['ollama', 'disabled']),
  requestTimeoutMs: z.number().int().min(1000).max(60000),
  dailyCallCap: z.number().int().min(0).max(2000),
});
export type AiConfigSettings = z.infer<typeof AiConfigSettingsSchema>;

export const SecurityLanSettingsSchema = z.object({
  sessionIdleMinutes: z.number().int().min(15).max(720),
  sessionMaxDays: z.number().int().min(1).max(7),
  closeOpenPositionsOnStop: z.boolean(),
});
export type SecurityLanSettings = z.infer<typeof SecurityLanSettingsSchema>;

export const SETTINGS_SCHEMAS = {
  ui: UiSettingsSchema,
  risk_limits: RiskLimitsSettingsSchema,
  alerts: AlertsSettingsSchema,
  ai_config: AiConfigSettingsSchema,
  security_lan: SecurityLanSettingsSchema,
} as const;

export interface SettingValueByKey {
  ui: UiSettings;
  risk_limits: RiskLimitsSettings;
  alerts: AlertsSettings;
  ai_config: AiConfigSettings;
  security_lan: SecurityLanSettings;
}

export const DEFAULT_SETTINGS: SettingValueByKey = {
  ui: {
    theme: 'dark',
    colorBlindMode: false,
    timezone: 'America/New_York',
    privacyMask: false,
    zenModeDefault: false,
  },
  risk_limits: {
    maxRiskPerTradePct: 1.0,
    maxConcurrentOpenRiskPct: 2.5,
    maxDailyLossPct: 3.0,
    maxWeeklyLossPct: 6.0,
    maxConcurrentOpenPositions: 3,
    minRiskRewardRatio: 2.0,
    maxDailyTrades: 5,
    tiltConsecutiveLosses: 3,
  },
  alerts: {
    inAppToasts: true,
    audioChime: true,
    browserNotifications: false,
    telegramEnabled: false,
    minGradeForAlert: 'A',
  },
  ai_config: {
    primaryProvider: 'gemini',
    fallbackProvider: 'ollama',
    requestTimeoutMs: 15000,
    dailyCallCap: 200,
  },
  security_lan: {
    sessionIdleMinutes: 720,
    sessionMaxDays: 7,
    closeOpenPositionsOnStop: false,
  },
};

export const SettingRecordSchema = z.object({
  key: SettingKeySchema,
  schemaVersion: z.number().int().min(1),
  value: z.unknown(),
  updatedUtcMs: UtcMsSchema,
});
export type SettingRecord = z.infer<typeof SettingRecordSchema>;

/**
 * Non-secret provider status metadata (`API.md §2.5, §5.10`).
 */
export const ProviderStatusMetadataSchema = z.object({
  configured: z.boolean(),
  permissionScope: z.string().min(1),
  lastVerifiedUtcMs: UtcMsSchema.nullable(),
});
export type ProviderStatusMetadata = z.infer<typeof ProviderStatusMetadataSchema>;

/**
 * Typed settings + masked provider status response (`GET /api/v1/settings`).
 */
export const SettingsBundleResponseSchema = z.object({
  settings: z.object({
    ui: UiSettingsSchema,
    risk_limits: RiskLimitsSettingsSchema,
    alerts: AlertsSettingsSchema,
    ai_config: AiConfigSettingsSchema,
    security_lan: SecurityLanSettingsSchema,
  }),
  providers: z.object({
    gemini: ProviderStatusMetadataSchema,
    ollama: ProviderStatusMetadataSchema,
    binancePublic: ProviderStatusMetadataSchema,
    exnessMt5: ProviderStatusMetadataSchema,
    telegram: ProviderStatusMetadataSchema,
  }),
});
export type SettingsBundleResponse = z.infer<typeof SettingsBundleResponseSchema>;
