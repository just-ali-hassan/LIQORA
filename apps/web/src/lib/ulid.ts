import type { ClientOrderId, Ulid } from '@liqora/contracts';

const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function encodeTime(nowMs: number, length: number): string {
  let value = Math.max(0, Math.floor(nowMs));
  let out = '';
  for (let i = 0; i < length; i += 1) {
    const mod = value % 32;
    out = CROCKFORD_ALPHABET.charAt(mod) + out;
    value = Math.floor(value / 32);
  }
  return out;
}

function encodeRandom(length: number): string {
  const bytes = new Uint8Array(length);
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.getRandomValues === 'function'
  ) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i += 1) {
      bytes[i] = (i * 73 + 19) & 0xff;
    }
  }
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += CROCKFORD_ALPHABET.charAt((bytes[i] ?? 0) % 32);
  }
  return out;
}

/**
 * Generates a 26-character Crockford Base32 ULID matching `@liqora/contracts` `UlidSchema`.
 */
export function createUlid(nowUtcMs = Date.now()): Ulid {
  return `${encodeTime(nowUtcMs, 10)}${encodeRandom(16)}` as Ulid;
}

/**
 * Generates an idempotent `lq-<ULID>` key for `Idempotency-Key` headers (`API.md §3.3`).
 */
export function createClientOrderId(nowUtcMs = Date.now()): ClientOrderId {
  return `lq-${createUlid(nowUtcMs)}` as ClientOrderId;
}
