const SECRET_PATTERNS: ReadonlyArray<RegExp> = [
  /\/bot\d{6,12}:[A-Za-z0-9_-]{12,}/gi,
  /\bbot\d{6,12}:[A-Za-z0-9_-]{12,}/gi,
  /\b\d{6,12}:[A-Za-z0-9_-]{20,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35,}\b/g,
  /\bsk-[A-Za-z0-9]{16,}\b/g,
  /\bBearer\s+[A-Za-z0-9._-]{8,}\b/gi,
];

const HOST_PATH_PATTERNS: ReadonlyArray<RegExp> = [
  /\b[A-Za-z]:\\[^\s"']+/g,
  /\/(?:Users|home|var|etc|tmp)\/[^\s"']+/g,
];

const SCRUBBED_FIELD_NAMES =
  /^(api[-_]?key|api[-_]?secret|secret|token|bot[-_]?token|telegram[-_]?bot[-_]?token|telegram[-_]?token|telegram[-_]?chat[-_]?id|chat[-_]?id|pin|pin[-_]?hash|passphrase|password|authorization|cookie|rel[-_]?path|db[-_]?path|data[-_]?dir)$/i;

export function scrubMcpText(value: string): string {
  let out = value;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, '[REDACTED]');
  }
  for (const pattern of HOST_PATH_PATTERNS) {
    out = out.replace(pattern, '[REDACTED_PATH]');
  }
  return out;
}

/**
 * Recursively strips host OS paths, attachment disk relative paths, Telegram tokens/chat IDs,
 * and API secrets from any MCP tool response (`MCP_CONNECTION.md §5.3`).
 */
export function scrubMcpOutput(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') {
    return scrubMcpText(value);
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
    return value.map((item) => scrubMcpOutput(item, seen));
  }
  if (typeof value === 'object') {
    if (seen.has(value)) {
      return '[CIRCULAR]';
    }
    seen.add(value);
    const out: Record<string, unknown> = {};
    for (const [key, prop] of Object.entries(value)) {
      if (SCRUBBED_FIELD_NAMES.test(key)) {
        continue;
      }
      if (prop !== undefined) {
        out[key] = scrubMcpOutput(prop, seen);
      }
    }
    return out;
  }
  return String(value);
}
