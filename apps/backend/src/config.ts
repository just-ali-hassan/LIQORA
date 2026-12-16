import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { MockScenarioSchema, z, type MockScenario } from '@liqora/contracts';

const BooleanEnvSchema = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((val) => val === 'true' || val === '1');

const EnvInputSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LIQORA_HOST: z.string().trim().min(1).default('127.0.0.1'),
  LIQORA_PORT: z.coerce.number().int().min(0).max(65535).default(8787),
  LIQORA_DATA_DIR: z.string().trim().optional(),
  MOCK_SCENARIO: MockScenarioSchema.default('normal'),
  ALLOWED_HOSTS: z.string().trim().default('localhost:8787,127.0.0.1:8787'),
  PUBLIC_ORIGIN: z.string().trim().default('http://127.0.0.1:8787'),
  LAN_MODE_ENABLED: BooleanEnvSchema,
  TRUST_PROXY_TLS: BooleanEnvSchema,
  ALLOW_INSECURE_LAN_HTTP: BooleanEnvSchema,
  LIQORA_PIN_HASH: z.string().trim().optional(),
  LIVE_TRADING_ENABLED: BooleanEnvSchema,
  BINANCE_PUBLIC_ENABLED: BooleanEnvSchema,
  BINANCE_TESTNET_ENABLED: BooleanEnvSchema,
  BINANCE_REST_BASE_URL: z.string().trim().default('https://api.binance.com'),
  BINANCE_WS_BASE_URL: z.string().trim().default('wss://stream.binance.com:9443'),
  GEMINI_API_KEY: z.string().trim().optional(),
  GEMINI_MODEL: z.string().trim().default('gemini-2.5-flash'),
  OLLAMA_BASE_URL: z.string().trim().default('http://127.0.0.1:11434'),
  OLLAMA_MODEL: z.string().trim().default('qwen2.5:7b'),
  AI_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
  AI_DAILY_CALL_CAP: z.coerce.number().int().nonnegative().default(200),
  MT5_SIDECAR_ENABLED: BooleanEnvSchema,
  TELEGRAM_BOT_TOKEN: z.string().trim().optional(),
  TELEGRAM_CHAT_ID: z.string().trim().optional(),
});

export interface BackendConfig {
  readonly nodeEnv: 'development' | 'test' | 'production';
  readonly host: string;
  readonly port: number;
  readonly dataDir: string | undefined;
  readonly mockScenario: MockScenario;
  readonly allowedHosts: readonly string[];
  readonly allowedOrigins: readonly string[];
  readonly lanModeEnabled: boolean;
  readonly trustProxyTls: boolean;
  readonly allowInsecureLanHttp: boolean;
  readonly pinConfigured: boolean;
  readonly liveTradingEnabled: boolean;
  readonly binancePublicEnabled: boolean;
  readonly binanceTestnetEnabled: boolean;
  readonly binanceRestBaseUrl: string;
  readonly binanceWsBaseUrl: string;
  readonly ai: {
    readonly geminiModel: string;
    readonly ollamaBaseUrl: string;
    readonly ollamaModel: string;
    readonly requestTimeoutMs: number;
    readonly dailyCallCap: number;
  };
  readonly providersConfigured: {
    readonly binancePublic: boolean;
    readonly gemini: boolean;
    readonly ollama: boolean;
    readonly mt5Sidecar: boolean;
    readonly telegram: boolean;
  };
}

export interface LoadBackendConfigOptions {
  env?: Record<string, string | undefined>;
  envFilePath?: string;
  checkGitHygiene?: boolean;
  overrides?: Partial<BackendConfig>;
}

function parseDotEnvFile(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) {
    return {};
  }
  const result: Record<string, string> = {};
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      continue;
    }
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const key = trimmed.slice(0, eqIndex).trim();
    let value = trimmed.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

export function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1';
}

function assertEnvLocalNotGitTracked(cwd: string): void {
  try {
    const tracked = execFileSync('git', ['ls-files', '--error-unmatch', '.env.local'], {
      cwd,
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    }).trim();
    if (tracked.length > 0) {
      throw new Error('.env.local is tracked by Git! Untrack it immediately before booting.');
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes('tracked by Git')) {
      throw error;
    }
    // Expected non-zero exit when .env.local is not tracked or git is unavailable
  }
}

export function loadBackendConfig(options: LoadBackendConfigOptions = {}): BackendConfig {
  const envFilePath = options.envFilePath ?? path.resolve(process.cwd(), '.env.local');
  const fileEnv = options.env ? {} : parseDotEnvFile(envFilePath);
  const rawEnv = options.env ?? { ...fileEnv, ...process.env };

  if (options.checkGitHygiene !== false) {
    assertEnvLocalNotGitTracked(path.dirname(envFilePath));
  }

  const parsed = EnvInputSchema.parse(rawEnv);

  const host = options.overrides?.host ?? parsed.LIQORA_HOST;
  const port = options.overrides?.port ?? parsed.LIQORA_PORT;
  const lanModeEnabled = options.overrides?.lanModeEnabled ?? parsed.LAN_MODE_ENABLED;
  const trustProxyTls = options.overrides?.trustProxyTls ?? parsed.TRUST_PROXY_TLS;
  const allowInsecureLanHttp =
    options.overrides?.allowInsecureLanHttp ?? parsed.ALLOW_INSECURE_LAN_HTTP;
  const pinConfigured =
    options.overrides?.pinConfigured ??
    Boolean(parsed.LIQORA_PIN_HASH && parsed.LIQORA_PIN_HASH.length > 0);
  const liveTradingEnabled = options.overrides?.liveTradingEnabled ?? parsed.LIVE_TRADING_ENABLED;
  const binancePublicEnabled =
    options.overrides?.binancePublicEnabled ?? parsed.BINANCE_PUBLIC_ENABLED;
  const binanceTestnetEnabled =
    options.overrides?.binanceTestnetEnabled ?? parsed.BINANCE_TESTNET_ENABLED;
  const binanceRestBaseUrl = options.overrides?.binanceRestBaseUrl ?? parsed.BINANCE_REST_BASE_URL;
  const binanceWsBaseUrl = options.overrides?.binanceWsBaseUrl ?? parsed.BINANCE_WS_BASE_URL;

  // Fail-closed security invariants (`AUTHENTICATION_AND_SECURITY.md §3.1, §4`)
  if (allowInsecureLanHttp && liveTradingEnabled) {
    throw new Error(
      'Fail-closed boot error: LIVE_TRADING_ENABLED=true is forbidden when ALLOW_INSECURE_LAN_HTTP=true.',
    );
  }

  if (!isLoopbackHost(host)) {
    if (!pinConfigured) {
      throw new Error(
        `Fail-closed boot error: Non-loopback host (${host}) requires LIQORA_PIN_HASH to be configured.`,
      );
    }
    if (!trustProxyTls && !allowInsecureLanHttp) {
      throw new Error(
        `Fail-closed boot error: Non-loopback host (${host}) requires TRUST_PROXY_TLS=true or dev-only ALLOW_INSECURE_LAN_HTTP=true.`,
      );
    }
  }

  if (lanModeEnabled) {
    if (!pinConfigured) {
      throw new Error(
        'Fail-closed boot error: LAN_MODE_ENABLED=true requires LIQORA_PIN_HASH to be configured.',
      );
    }
    if (!trustProxyTls && !allowInsecureLanHttp) {
      throw new Error(
        'Fail-closed boot error: LAN_MODE_ENABLED=true requires TRUST_PROXY_TLS=true or dev-only ALLOW_INSECURE_LAN_HTTP=true.',
      );
    }
  }

  if (liveTradingEnabled && !pinConfigured) {
    throw new Error(
      'Fail-closed boot error: LIVE_TRADING_ENABLED=true requires LIQORA_PIN_HASH to be configured.',
    );
  }

  const allowedHosts = options.overrides?.allowedHosts ?? [
    ...new Set(
      parsed.ALLOWED_HOSTS.split(',')
        .map((item) => item.trim().toLowerCase())
        .filter((item) => item.length > 0),
    ),
  ];

  const defaultOrigin = `http://127.0.0.1:${port}`;
  const localhostOrigin = `http://localhost:${port}`;
  const configuredOrigins = parsed.PUBLIC_ORIGIN.split(',')
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item.length > 0);

  if (!isLoopbackHost(host) && (allowedHosts.length === 0 || configuredOrigins.length === 0)) {
    throw new Error(
      `Fail-closed boot error: Non-loopback host (${host}) requires non-empty ALLOWED_HOSTS and PUBLIC_ORIGIN.`,
    );
  }

  const allowedOrigins = options.overrides?.allowedOrigins ?? [
    ...new Set([...configuredOrigins, defaultOrigin, localhostOrigin]),
  ];

  const dataDir =
    options.overrides?.dataDir !== undefined
      ? options.overrides.dataDir
      : parsed.LIQORA_DATA_DIR && parsed.LIQORA_DATA_DIR.length > 0
        ? parsed.LIQORA_DATA_DIR
        : undefined;

  return {
    nodeEnv: options.overrides?.nodeEnv ?? parsed.NODE_ENV,
    host,
    port,
    dataDir,
    mockScenario: options.overrides?.mockScenario ?? parsed.MOCK_SCENARIO,
    allowedHosts,
    allowedOrigins,
    lanModeEnabled,
    trustProxyTls,
    allowInsecureLanHttp,
    pinConfigured,
    liveTradingEnabled,
    binancePublicEnabled,
    binanceTestnetEnabled,
    binanceRestBaseUrl,
    binanceWsBaseUrl,
    ai: {
      geminiModel:
        options.overrides?.ai?.geminiModel ?? (parsed.GEMINI_MODEL || 'gemini-2.5-flash'),
      ollamaBaseUrl: options.overrides?.ai?.ollamaBaseUrl ?? parsed.OLLAMA_BASE_URL,
      ollamaModel: options.overrides?.ai?.ollamaModel ?? (parsed.OLLAMA_MODEL || 'qwen2.5:7b'),
      requestTimeoutMs: options.overrides?.ai?.requestTimeoutMs ?? parsed.AI_REQUEST_TIMEOUT_MS,
      dailyCallCap: options.overrides?.ai?.dailyCallCap ?? parsed.AI_DAILY_CALL_CAP,
    },
    providersConfigured: {
      binancePublic: binancePublicEnabled,
      gemini: Boolean(parsed.GEMINI_API_KEY && parsed.GEMINI_API_KEY.length > 0),
      ollama: parsed.OLLAMA_BASE_URL.length > 0,
      mt5Sidecar: parsed.MT5_SIDECAR_ENABLED,
      telegram: Boolean(
        parsed.TELEGRAM_BOT_TOKEN &&
        parsed.TELEGRAM_BOT_TOKEN.length > 0 &&
        parsed.TELEGRAM_CHAT_ID &&
        parsed.TELEGRAM_CHAT_ID.length > 0,
      ),
    },
  };
}

/**
 * Resolves backend-only `GEMINI_API_KEY` from process env or `.env.local` without storing it on `BackendConfig`.
 */
export function resolveBackendGeminiApiKey(
  envFilePath: string = path.resolve(process.cwd(), '.env.local'),
): string | undefined {
  const fromProcess = process.env['GEMINI_API_KEY']?.trim();
  if (fromProcess && fromProcess.length > 0) {
    return fromProcess;
  }
  const fileEnv = parseDotEnvFile(envFilePath);
  const fromFile = fileEnv['GEMINI_API_KEY']?.trim();
  return fromFile && fromFile.length > 0 ? fromFile : undefined;
}

/**
 * Resolves backend-only `TELEGRAM_BOT_TOKEN` & `TELEGRAM_CHAT_ID` from process env or `.env.local`
 * without ever attaching them to `BackendConfig`.
 */
export function resolveBackendTelegramConfig(
  envFilePath: string = path.resolve(process.cwd(), '.env.local'),
): { botToken?: string; chatId?: string } {
  const procToken = process.env['TELEGRAM_BOT_TOKEN']?.trim();
  const procChatId = process.env['TELEGRAM_CHAT_ID']?.trim();
  const fileEnv = !procToken || !procChatId ? parseDotEnvFile(envFilePath) : {};

  const botToken =
    procToken && procToken.length > 0 ? procToken : fileEnv['TELEGRAM_BOT_TOKEN']?.trim();
  const chatId =
    procChatId && procChatId.length > 0 ? procChatId : fileEnv['TELEGRAM_CHAT_ID']?.trim();

  return {
    ...(botToken && botToken.length > 0 ? { botToken } : {}),
    ...(chatId && chatId.length > 0 ? { chatId } : {}),
  };
}

/**
 * Resolves backend-only Binance Spot Testnet API credentials strictly server-side
 * without storing them on `BackendConfig` or serializing them in API/audit payloads.
 */
export function resolveBackendTestnetBrokerCredentials(
  envFilePath: string = path.resolve(process.cwd(), '.env.local'),
): { apiKey: string; apiSecret: string } | undefined {
  const procKey = process.env['BINANCE_TESTNET_API_KEY']?.trim();
  const procSecret = process.env['BINANCE_TESTNET_API_SECRET']?.trim();
  const fileEnv = !procKey || !procSecret ? parseDotEnvFile(envFilePath) : {};

  const apiKey =
    procKey && procKey.length > 0 ? procKey : fileEnv['BINANCE_TESTNET_API_KEY']?.trim();
  const apiSecret =
    procSecret && procSecret.length > 0
      ? procSecret
      : fileEnv['BINANCE_TESTNET_API_SECRET']?.trim();

  if (apiKey && apiKey.length > 0 && apiSecret && apiSecret.length > 0) {
    return { apiKey, apiSecret };
  }
  return undefined;
}

/**
 * Resolves backend-only `LIQORA_PIN_HASH` from process env or `.env.local`
 * without ever attaching it to `BackendConfig`.
 */
export function resolveBackendPinHash(
  envFilePath: string = path.resolve(process.cwd(), '.env.local'),
): string | undefined {
  const fromProcess = process.env['LIQORA_PIN_HASH']?.trim();
  if (fromProcess && fromProcess.length > 0) {
    return fromProcess;
  }
  const fileEnv = parseDotEnvFile(envFilePath);
  const fromFile = fileEnv['LIQORA_PIN_HASH']?.trim();
  return fromFile && fromFile.length > 0 ? fromFile : undefined;
}
