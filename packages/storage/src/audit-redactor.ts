const SENSITIVE_KEY_PATTERN =
  /^(api[-_]?key|api[-_]?secret|secret|token|pin|pin[-_]?hash|passphrase|password|authorization|cookie|x-mbx-apikey|private[-_]?key)$/i;

const SECRET_VALUE_PATTERNS: ReadonlyArray<RegExp> = [
  /\bAIza[0-9A-Za-z_-]{35,}\b/g,
  /\b\d{8,10}:[A-Za-z0-9_-]{35,}\b/g,
  /\bBearer\s+[A-Za-z0-9._-]{16,}\b/gi,
  /\bsk-[A-Za-z0-9]{20,}\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

export const REDACTED_MARKER = '[REDACTED]';

function scrubString(input: string): string {
  let scrubbed = input;
  for (const pattern of SECRET_VALUE_PATTERNS) {
    scrubbed = scrubbed.replace(pattern, REDACTED_MARKER);
  }
  return scrubbed;
}

/**
 * Recursively scrubs secret key names and token patterns prior to audit hashing & SQLite persistence
 * (`AUTHENTICATION_AND_SECURITY.md §8`).
 */
export function redactAuditValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') {
    return scrubString(value);
  }
  if (
    value === null ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'undefined'
  ) {
    return value;
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactAuditValue(item, seen));
  }
  if (typeof value === 'object') {
    if (seen.has(value)) {
      return '[CIRCULAR]';
    }
    seen.add(value);
    const out: Record<string, unknown> = {};
    const keys = Object.keys(value).sort();
    for (const key of keys) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        out[key] = REDACTED_MARKER;
      } else {
        const propVal = (value as Record<string, unknown>)[key];
        if (propVal !== undefined) {
          out[key] = redactAuditValue(propVal, seen);
        }
      }
    }
    return out;
  }
  return String(value);
}

/**
 * Produces deterministic sorted-key canonical JSON after secret scrubbing.
 */
export function canonicalJsonStringify(value: unknown): string {
  const redacted = redactAuditValue(value);
  return JSON.stringify(redacted ?? {});
}
