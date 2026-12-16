import type { FastifyBaseLogger } from 'fastify';
import pino, { type DestinationStream, type LoggerOptions } from 'pino';

export const LOGGER_REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-mbx-apikey"]',
  'headers.authorization',
  'headers.cookie',
  'headers["x-mbx-apikey"]',
  'res.headers["set-cookie"]',
  '*.apiKey',
  '*.geminiApiKey',
  '*.botToken',
  '*.telegramBotToken',
  '*.telegramChatId',
  '*.apiSecret',
  '*.secret',
  '*.token',
  '*.sessionToken',
  '*.pin',
  '*.pinHash',
  '*.passphrase',
  '*.password',
  'apiKey',
  'geminiApiKey',
  'botToken',
  'telegramBotToken',
  'telegramChatId',
  'apiSecret',
  'secret',
  'token',
  'sessionToken',
  'pin',
  'pinHash',
  'passphrase',
  'password',
] as const;

export interface CreateBackendLoggerOptions {
  nodeEnv: 'development' | 'test' | 'production';
  level?: string;
  destination?: DestinationStream;
}

export function createBackendLogger(options: CreateBackendLoggerOptions): FastifyBaseLogger {
  const loggerOptions: LoggerOptions = {
    level: options.level ?? (options.nodeEnv === 'test' ? 'silent' : 'info'),
    redact: {
      paths: [...LOGGER_REDACT_PATHS],
      censor: '[REDACTED]',
    },
  };

  if (options.destination) {
    // Tests or custom streams always emit pure redacted JSON logs (zero pino-pretty)
    return pino(
      { ...loggerOptions, level: options.level ?? 'info' },
      options.destination,
    ) as unknown as FastifyBaseLogger;
  }

  // Load pino-pretty ONLY in development (`pnpm dev`), never in production (`pnpm start`) or test
  if (options.nodeEnv === 'development') {
    loggerOptions.transport = {
      target: 'pino-pretty',
      options: {
        colorize: true,
        translateTime: 'SYS:standard',
        ignore: 'pid,hostname',
      },
    };
  }

  return pino(loggerOptions) as unknown as FastifyBaseLogger;
}
