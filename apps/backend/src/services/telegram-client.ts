import { z, type Clock } from '@liqora/contracts';

export type TelegramFetchFn = (url: string, init?: RequestInit) => Promise<Response>;
export type TelegramDelayFn = (ms: number) => Promise<void>;

export const DEFAULT_TELEGRAM_API_BASE_URL = 'https://api.telegram.org' as const;
export const DEFAULT_TELEGRAM_TIMEOUT_MS = 10_000;
export const DEFAULT_TELEGRAM_MAX_ATTEMPTS = 2;
export const DEFAULT_TELEGRAM_RETRY_DELAY_MS = 250;
export const TELEGRAM_REDACTED_MARKER = '[REDACTED]' as const;

const TELEGRAM_SEND_RESPONSE_SCHEMA = z.object({
  ok: z.boolean(),
  result: z
    .object({
      message_id: z.union([z.number().int(), z.string()]).optional(),
    })
    .optional(),
  description: z.string().optional(),
  error_code: z.number().int().optional(),
  parameters: z
    .object({
      retry_after: z.number().nonnegative().optional(),
    })
    .optional(),
});

const SECRET_TEXT_PATTERNS: ReadonlyArray<RegExp> = [
  /\/bot\d{6,12}:[A-Za-z0-9_-]{12,}/gi,
  /\bbot\d{6,12}:[A-Za-z0-9_-]{12,}/gi,
  /\b\d{6,12}:[A-Za-z0-9_-]{20,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35,}\b/g,
  /\bsk-[A-Za-z0-9]{16,}\b/g,
  /\bBearer\s+[A-Za-z0-9._-]{8,}\b/gi,
];

const HOST_OR_PATH_PATTERNS: ReadonlyArray<{ regex: RegExp; replacement: string }> = [
  { regex: /\bhttps?:\/\/[^\s)]+/gi, replacement: '[REDACTED_URL]' },
  { regex: /\bwss?:\/\/[^\s)]+/gi, replacement: '[REDACTED_URL]' },
  { regex: /\b[A-Za-z0-9-]+\.ts\.net(?::\d+)?\b/gi, replacement: '[REDACTED_HOST]' },
  { regex: /\b[A-Za-z]:\\[^\s"']+/g, replacement: '[REDACTED_PATH]' },
  { regex: /\/(?:Users|home|var|etc|tmp)\/[^\s"']+/g, replacement: '[REDACTED_PATH]' },
];

const BALANCE_LABELED_PATTERN =
  /\b(balance|equity|account\s*balance|free\s*margin|used\s*margin|available\s*funds|wallet)\b(\s*[:=]\s*|\s+is\s+)?\$?\s*-?[\d,]+(?:\.\d+)?(?:\s*(?:USDT|USD|BTC|ETH|EUR))?/gi;
const DOLLAR_LITERAL_PATTERN = /\$\s*-?[\d,]+(?:\.\d+)?\b/g;

const SCRUBBED_PAYLOAD_KEYS =
  /^(api[-_]?key|api[-_]?secret|secret|token|bot[-_]?token|telegram[-_]?bot[-_]?token|telegram[-_]?token|telegram[-_]?chat[-_]?id|chat[-_]?id|pin|pin[-_]?hash|passphrase|password|authorization|cookie|balance|equity|current[-_]?balance|initial[-_]?balance|free[-_]?margin|used[-_]?margin|account[-_]?balance|unrealized[-_]?pnl|realized[-_]?pnl|dollar[-_]?pnl|host[-_]?url|tailscale[-_]?url|public[-_]?origin)$/i;

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Scrubs Telegram bot tokens, chat IDs, and secret patterns from logs, errors, and audit records.
 */
export function redactTelegramSecrets(input: string, extraSecrets: readonly string[] = []): string {
  let scrubbed = input;

  for (const secret of extraSecrets) {
    const trimmed = secret.trim();
    if (trimmed.length >= 4) {
      scrubbed = scrubbed.replace(new RegExp(escapeRegExp(trimmed), 'g'), TELEGRAM_REDACTED_MARKER);
    }
  }

  for (const pattern of SECRET_TEXT_PATTERNS) {
    if (pattern.source.startsWith('\\/bot')) {
      scrubbed = scrubbed.replace(pattern, `/bot${TELEGRAM_REDACTED_MARKER}`);
    } else if (pattern.source.startsWith('\\bbot')) {
      scrubbed = scrubbed.replace(pattern, `bot${TELEGRAM_REDACTED_MARKER}`);
    } else {
      scrubbed = scrubbed.replace(pattern, TELEGRAM_REDACTED_MARKER);
    }
  }

  return scrubbed;
}

/**
 * Extracts a bounded, token-redacted error message safe for logs, DB delivery records, and audit events.
 */
export function sanitizeTelegramErrorMessage(
  error: unknown,
  extraSecrets: readonly string[] = [],
): string {
  const raw =
    error instanceof Error
      ? error.message || error.name
      : typeof error === 'string'
        ? error
        : 'Unknown Telegram delivery error';
  const redacted = redactTelegramSecrets(raw, extraSecrets).replace(/\s+/g, ' ').trim();
  if (redacted.length === 0) {
    return 'Unknown Telegram delivery error';
  }
  return redacted.length > 240 ? `${redacted.slice(0, 237)}...` : redacted;
}

/**
 * Strips exact balances/equity, secrets, and host/Tailscale URLs from outbound alert copy (`INTEGRATIONS.md §8`).
 */
export function scrubAlertText(input: string, extraSecrets: readonly string[] = []): string {
  let scrubbed = redactTelegramSecrets(input, extraSecrets);
  for (const entry of HOST_OR_PATH_PATTERNS) {
    scrubbed = scrubbed.replace(entry.regex, entry.replacement);
  }
  scrubbed = scrubbed.replace(BALANCE_LABELED_PATTERN, '$1: [SCRUBBED]');
  scrubbed = scrubbed.replace(DOLLAR_LITERAL_PATTERN, '[SCRUBBED]');
  return scrubbed.replace(/\s+/g, ' ').trim();
}

/**
 * Recursively scrubs balances, secrets, and host URLs from alert payloads prior to persistence/dispatch.
 */
export function scrubAlertPayload(
  value: unknown,
  extraSecrets: readonly string[] = [],
  seen = new WeakSet<object>(),
): unknown {
  if (typeof value === 'string') {
    return scrubAlertText(value, extraSecrets);
  }
  if (
    value === null ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'undefined'
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubAlertPayload(item, extraSecrets, seen));
  }
  if (typeof value === 'object') {
    if (seen.has(value)) {
      return '[CIRCULAR]';
    }
    seen.add(value);
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      if (SCRUBBED_PAYLOAD_KEYS.test(key)) {
        out[key] = '[SCRUBBED]';
      } else {
        const prop = (value as Record<string, unknown>)[key];
        if (prop !== undefined) {
          out[key] = scrubAlertPayload(prop, extraSecrets, seen);
        }
      }
    }
    return out;
  }
  return String(value);
}

export interface TelegramFormattedMessageInput {
  readonly eventType: string;
  readonly severity: string;
  readonly symbol: string | null;
  readonly tf: string | null;
  readonly grade?: string | null;
  readonly direction?: string | null;
  readonly title: string;
  readonly message: string;
  readonly screenRef: string | null;
}

/**
 * Formats a concise, strictly scrubbed outbound Telegram alert message (`INTEGRATIONS.md §8`).
 * Includes only symbol, timeframe, grade/direction, event summary, and relative screen reference.
 */
export function formatScrubbedTelegramMessage(
  input: TelegramFormattedMessageInput,
  extraSecrets: readonly string[] = [],
): string {
  const headerParts = [`[LIQORA ${scrubAlertText(input.severity, extraSecrets)}]`, input.eventType];
  if (input.symbol) {
    headerParts.push(scrubAlertText(input.symbol, extraSecrets));
  }
  if (input.tf) {
    headerParts.push(input.tf);
  }
  if (input.direction) {
    headerParts.push(input.direction);
  }
  if (input.grade) {
    headerParts.push(`Grade ${input.grade}`);
  }

  const lines: string[] = [
    headerParts.join(' | '),
    scrubAlertText(input.title, extraSecrets),
    scrubAlertText(input.message, extraSecrets),
  ];

  if (input.screenRef) {
    const safeRef = input.screenRef.startsWith('/') ? input.screenRef : `/${input.screenRef}`;
    lines.push(`Screen: ${scrubAlertText(safeRef, extraSecrets)}`);
  }

  return lines.join('\n');
}

export interface TelegramOutboundClientOptions {
  readonly botToken?: string | undefined;
  readonly chatId?: string | undefined;
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
  readonly maxAttempts?: number;
  readonly retryDelayMs?: number;
  readonly clock: Clock;
  readonly fetchFn?: TelegramFetchFn;
  readonly delayFn?: TelegramDelayFn;
}

export type TelegramSendOutcome =
  | {
      readonly ok: true;
      readonly messageId: string;
      readonly attemptCount: number;
      readonly dispatchedUtcMs: number;
    }
  | {
      readonly ok: false;
      readonly attemptCount: number;
      readonly errorMessage: string;
      readonly dispatchedUtcMs: number;
    };

function defaultDelay(ms: number): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Strictly one-way outbound Telegram Bot API client (`INTEGRATIONS.md §8`).
 * Calls ONLY `POST /bot<TOKEN>/sendMessage` with `AbortController` timeouts and bounded retries.
 * Zero inbound webhooks, zero `getUpdates` polling, and zero remote command execution.
 */
export class TelegramOutboundClient {
  readonly #botToken: string;
  readonly #chatId: string;
  readonly #baseUrl: string;
  readonly #timeoutMs: number;
  readonly #maxAttempts: number;
  readonly #retryDelayMs: number;
  readonly #clock: Clock;
  readonly #fetchFn: TelegramFetchFn;
  readonly #delayFn: TelegramDelayFn;

  constructor(options: TelegramOutboundClientOptions) {
    this.#botToken = (options.botToken ?? '').trim();
    this.#chatId = (options.chatId ?? '').trim();
    const rawBase = (options.baseUrl ?? DEFAULT_TELEGRAM_API_BASE_URL).trim();
    this.#baseUrl = (rawBase || DEFAULT_TELEGRAM_API_BASE_URL).replace(/\/+$/, '');
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TELEGRAM_TIMEOUT_MS;
    this.#maxAttempts = options.maxAttempts ?? DEFAULT_TELEGRAM_MAX_ATTEMPTS;
    this.#retryDelayMs = options.retryDelayMs ?? DEFAULT_TELEGRAM_RETRY_DELAY_MS;
    this.#clock = options.clock;
    this.#fetchFn = options.fetchFn ?? fetch;
    this.#delayFn = options.delayFn ?? defaultDelay;

    if (this.#timeoutMs <= 0) {
      throw new Error('TelegramOutboundClient timeoutMs must be positive.');
    }
    if (!Number.isInteger(this.#maxAttempts) || this.#maxAttempts < 1 || this.#maxAttempts > 5) {
      throw new Error('TelegramOutboundClient maxAttempts must be an integer between 1 and 5.');
    }
  }

  isConfigured(): boolean {
    return this.#botToken.length > 0 && this.#chatId.length > 0;
  }

  getConfiguredSecrets(): readonly string[] {
    const secrets: string[] = [];
    if (this.#botToken.length > 0) {
      secrets.push(this.#botToken);
    }
    if (this.#chatId.length > 0) {
      secrets.push(this.#chatId);
    }
    return secrets;
  }

  async sendMessage(text: string): Promise<TelegramSendOutcome> {
    if (!this.isConfigured()) {
      return {
        ok: false,
        attemptCount: 0,
        errorMessage: 'Telegram bot token or chat ID is not configured',
        dispatchedUtcMs: this.#clock.nowUtcMs(),
      };
    }

    const secrets = this.getConfiguredSecrets();
    const safeText = scrubAlertText(text, secrets);
    const endpoint = `${this.#baseUrl}/bot${this.#botToken}/sendMessage`;

    let lastError = 'Telegram delivery failed';

    for (let attempt = 1; attempt <= this.#maxAttempts; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => {
        controller.abort(new Error(`Telegram sendMessage timed out after ${this.#timeoutMs}ms`));
      }, this.#timeoutMs);

      let retryAfterMs = this.#retryDelayMs * attempt;
      let shouldRetry: boolean;

      try {
        const response = await this.#fetchFn(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            chat_id: this.#chatId,
            text: safeText,
            disable_web_page_preview: true,
          }),
          signal: controller.signal,
        });

        if (response.status === 429 || response.status >= 500) {
          const rawBody = await response.text().catch(() => '');
          lastError = sanitizeTelegramErrorMessage(
            `Telegram HTTP ${response.status}${rawBody ? `: ${rawBody}` : ''}`,
            secrets,
          );
          const retryHeader = response.headers.get('retry-after');
          if (retryHeader) {
            const parsedSec = Number(retryHeader);
            if (Number.isFinite(parsedSec) && parsedSec > 0) {
              retryAfterMs = Math.min(Math.round(parsedSec * 1000), 5_000);
            }
          }
          shouldRetry = attempt < this.#maxAttempts;
        } else if (!response.ok) {
          const rawBody = await response.text().catch(() => '');
          return {
            ok: false,
            attemptCount: attempt,
            errorMessage: sanitizeTelegramErrorMessage(
              `Telegram HTTP ${response.status}${rawBody ? `: ${rawBody}` : ''}`,
              secrets,
            ),
            dispatchedUtcMs: this.#clock.nowUtcMs(),
          };
        } else {
          const jsonPayload: unknown = await response.json();
          const parsed = TELEGRAM_SEND_RESPONSE_SCHEMA.safeParse(jsonPayload);
          if (!parsed.success || !parsed.data.ok) {
            const desc = parsed.success
              ? (parsed.data.description ?? 'Telegram API returned ok=false')
              : 'Telegram response failed schema validation';
            const errorCode = parsed.success ? parsed.data.error_code : undefined;
            const retryable = errorCode === 429 || (errorCode !== undefined && errorCode >= 500);
            lastError = sanitizeTelegramErrorMessage(desc, secrets);
            if (retryable && attempt < this.#maxAttempts) {
              shouldRetry = true;
            } else {
              return {
                ok: false,
                attemptCount: attempt,
                errorMessage: lastError,
                dispatchedUtcMs: this.#clock.nowUtcMs(),
              };
            }
          } else {
            const messageId =
              parsed.data.result?.message_id !== undefined
                ? String(parsed.data.result.message_id)
                : `tg-${this.#clock.nowUtcMs()}`;
            return {
              ok: true,
              messageId,
              attemptCount: attempt,
              dispatchedUtcMs: this.#clock.nowUtcMs(),
            };
          }
        }
      } catch (error) {
        lastError = sanitizeTelegramErrorMessage(error, secrets);
        shouldRetry = attempt < this.#maxAttempts;
      } finally {
        clearTimeout(timer);
      }

      if (shouldRetry) {
        await this.#delayFn(retryAfterMs);
      } else {
        return {
          ok: false,
          attemptCount: attempt,
          errorMessage: lastError,
          dispatchedUtcMs: this.#clock.nowUtcMs(),
        };
      }
    }

    return {
      ok: false,
      attemptCount: this.#maxAttempts,
      errorMessage: lastError,
      dispatchedUtcMs: this.#clock.nowUtcMs(),
    };
  }
}
