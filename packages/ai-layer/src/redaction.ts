export const AI_REDACTED_MARKER = '[REDACTED]' as const;

const SECRET_PATTERNS: ReadonlyArray<RegExp> = [
  /\bAIza[0-9A-Za-z_-]{35,}\b/g,
  /\b\d{8,10}:[A-Za-z0-9_-]{35,}\b/g,
  /\bBearer\s+[A-Za-z0-9._-]{8,}\b/gi,
  /\bsk-[A-Za-z0-9]{16,}\b/g,
  /([?&](?:key|api_key|token|secret)=)[^&\s]+/gi,
  /("?(?:x-goog-api-key|apiKey|api_key|authorization|token|secret)"?\s*[:=]\s*"?)[^"\s,}]+/gi,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Scrubs API keys, auth headers, and query tokens from any AI log, telemetry, or error string.
 */
export function redactAiSecrets(input: string, extraSecrets: readonly string[] = []): string {
  let scrubbed = input;

  for (const secret of extraSecrets) {
    const trimmed = secret.trim();
    if (trimmed.length >= 4) {
      scrubbed = scrubbed.replace(new RegExp(escapeRegExp(trimmed), 'g'), AI_REDACTED_MARKER);
    }
  }

  for (const pattern of SECRET_PATTERNS) {
    if (pattern.source.startsWith('([?&]') || pattern.source.startsWith('("?(?:x-goog-api-key')) {
      scrubbed = scrubbed.replace(pattern, `$1${AI_REDACTED_MARKER}`);
    } else {
      scrubbed = scrubbed.replace(pattern, AI_REDACTED_MARKER);
    }
  }

  return scrubbed;
}

/**
 * Extracts a bounded, secret-redacted error message safe for telemetry and degraded responses.
 */
export function sanitizeAiErrorMessage(
  error: unknown,
  extraSecrets: readonly string[] = [],
): string {
  const raw =
    error instanceof Error
      ? error.message || error.name
      : typeof error === 'string'
        ? error
        : 'Unknown AI provider error';
  const redacted = redactAiSecrets(raw, extraSecrets).replace(/\s+/g, ' ').trim();
  if (redacted.length === 0) {
    return 'Unknown AI provider error';
  }
  return redacted.length > 240 ? `${redacted.slice(0, 237)}...` : redacted;
}
